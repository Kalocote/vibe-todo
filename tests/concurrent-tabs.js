const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

function makeTask(id, text, order, done) {
  return {
    id, text, done: Boolean(done), priority: "medium", due: "",
    repeat: "none", seriesId: id, folderId: "", order: order || 0,
    createdAt: null, completedAt: null,
  };
}

function makeSnap(tasks, folders) {
  return {
    schemaVersion: 2,
    tasks: JSON.stringify(tasks),
    folders: JSON.stringify(folders || []),
    sort: "manual",
    theme: "light",
  };
}

function sortTexts(arr) {
  return arr.slice().sort();
}

function sameTexts(actual, expected) {
  return JSON.stringify(sortTexts(actual)) === JSON.stringify(sortTexts(expected));
}

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const pageErrors = [];
  const url = `http://127.0.0.1:${port}/todo.html`;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  // 必须在页面任何脚本执行前注册：真实浏览器派发的 StorageEvent 为 bubbles=false，
  // 在 window 上按注册顺序触发（不区分 capture 先后），只有最先注册才能拦住 app.js 的监听。
  async function installStorageHold(page) {
    await page.evaluateOnNewDocument(() => {
      if (!window.__storageHoldState) {
        const state = { holding: false, events: [] };
        state.release = function () {
          state.holding = false;
          const batch = state.events.splice(0);
          // 浏览器已派发过的原生 Event 实例再次 dispatchEvent 不会触发后续监听，
          // 因此按记录的 key/oldValue/newValue 重新构造新的 StorageEvent 补发
          for (const item of batch) {
            window.dispatchEvent(new StorageEvent("storage", {
              key: item.key,
              oldValue: item.oldValue,
              newValue: item.newValue,
              storageArea: window.localStorage,
            }));
          }
        };
        window.__storageHoldState = state;
        window.addEventListener("storage", function (event) {
          if (!state.holding) return;
          event.stopImmediatePropagation();
          state.events.push({ key: event.key, oldValue: event.oldValue, newValue: event.newValue });
        }, true);
      }
    });
  }

  async function openPair(seedSnap) {
    const pageA = await browser.newPage();
    const pageB = await browser.newPage();
    await installStorageHold(pageA);
    await installStorageHold(pageB);
    pageA.on("pageerror", e => pageErrors.push("A: " + e.message));
    pageB.on("pageerror", e => pageErrors.push("B: " + e.message));
    await pageA.goto(url, { waitUntil: "load" });
    await pageA.evaluate(snap => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-state", JSON.stringify(snap));
      localStorage.setItem("vibe-theme", snap.theme || "light");
    }, seedSnap);
    await pageA.reload({ waitUntil: "load" });
    await pageB.goto(url, { waitUntil: "load" });
    await sleep(60);
    return [pageA, pageB];
  }

  // 暂扣 window 上的 storage 事件并保存事件实例本身，模拟「对方已写盘、本页 storage 任务尚未派发」的时间窗
  async function holdStorage(page) {
    await page.evaluate(() => {
      window.__storageHoldState.holding = true;
    });
  }

  async function releaseStorage(page) {
    await page.evaluate(() => {
      if (window.__storageHoldState) window.__storageHoldState.release();
    });
  }

  async function addTaskUI(page, text) {
    await page.evaluate(value => {
      const input = document.querySelector("#taskInput");
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter", bubbles: true, cancelable: true,
      }));
    }, text);
  }

  async function createFolderUI(page, name) {
    await page.evaluate(() => document.querySelector("#folderChips .folder-new").click());
    await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 3000 });
    await page.evaluate(value => {
      const input = document.querySelector("#modalInput");
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#modalOk").click();
    }, name);
    await page.waitForFunction(() => document.querySelector("#modal").hidden, { timeout: 3000 });
  }

  async function editTaskTextUI(page, id, text) {
    await page.evaluate(taskId => {
      const row = document.querySelector(`li[data-id="${taskId}"]`);
      row.querySelector("button.task-action:not(.delete):not(.task-more)").click();
    }, id);
    await page.waitForFunction(taskId => {
      const row = document.querySelector(`li[data-id="${taskId}"]`);
      return Boolean(row && row.classList.contains("editing"));
    }, { timeout: 3000 }, id);
    await page.evaluate(({ taskId, value }) => {
      const row = document.querySelector(`li[data-id="${taskId}"]`);
      const input = row.querySelector(".edit-text");
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      row.querySelector('button[data-edit-field="save"]').click();
    }, { taskId: id, value: text });
  }

  async function showAllTasks(page) {
    await page.evaluate(() => {
      const chip = document.querySelector('#folderChips button.folder-item[data-folder="all"]');
      if (chip) chip.click();
    });
  }

  async function snapshot(page) {
    return page.evaluate(() => {
      const raw = localStorage.getItem("vibe-todo-state");
      const obj = raw ? JSON.parse(raw) : {};
      const parseArr = s => {
        try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; }
      };
      return {
        tasks: parseArr(obj.tasks),
        folders: parseArr(obj.folders),
        sort: obj.sort,
        legacyTasksKey: localStorage.getItem("vibe-todo-tasks"),
        legacyFoldersKey: localStorage.getItem("vibe-todo-folders"),
        domTaskTexts: [...document.querySelectorAll("#taskList li[data-id] .text")]
          .map(el => el.textContent),
        domFolderNames: [...document.querySelectorAll(
          '#folderChips button.folder-item[data-folder]:not([data-folder="all"]):not([data-folder=""]) .folder-name',
        )].map(el => el.textContent),
        folderTitle: document.querySelector("#folderTitle").textContent,
        toastText: document.querySelector("#toastText").textContent,
        undoVisible: !document.querySelector("#toastAction").hidden,
        hasUndoState: typeof undoState !== "undefined" && undoState !== null,
      };
    });
  }

  async function waitDomTexts(page, expected) {
    try {
      await page.waitForFunction(expectedList => {
        const texts = [...document.querySelectorAll("#taskList li[data-id] .text")]
          .map(el => el.textContent).sort();
        return JSON.stringify(texts) === JSON.stringify(expectedList);
      }, { timeout: 3000 }, sortTexts(expected));
    } catch (error) {
      // 交给后面的断言输出实际状态
    }
  }

  async function closePair(pageA, pageB) {
    await pageA.close();
    await pageB.close();
  }

  try {
    // ---------- 场景 1：双标签并发新增任务（A 页事件未到）→ 双方都不丢、不重复 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([makeTask("t0", "原有任务", 0)], []));
      try {
        await holdStorage(pageA);
        await addTaskUI(pageB, "B页新增");
        await addTaskUI(pageA, "A页新增");
        await showAllTasks(pageA);
        const midA = await snapshot(pageA);

        check("并发新增：A 页在 storage 事件到达前保存，磁盘同时保留 A、B 两页新增的任务",
          sameTexts(midA.tasks.map(t => t.text), ["原有任务", "B页新增", "A页新增"]),
          JSON.stringify(midA.tasks.map(t => t.text)));
        check("并发新增：A 页界面无需等待事件派发就立即呈现合并后的完整列表",
          sameTexts(midA.domTaskTexts, ["原有任务", "B页新增", "A页新增"]),
          JSON.stringify(midA.domTaskTexts));

        await releaseStorage(pageA);
        await showAllTasks(pageB);
        await waitDomTexts(pageA, ["原有任务", "B页新增", "A页新增"]);
        await waitDomTexts(pageB, ["原有任务", "B页新增", "A页新增"]);
        const endA = await snapshot(pageA);
        const endB = await snapshot(pageB);

        check("并发新增事件放行后：A 页稳定为 3 条且不重复、不丢任务",
          sameTexts(endA.domTaskTexts, ["原有任务", "B页新增", "A页新增"]) && endA.domTaskTexts.length === 3,
          JSON.stringify(endA.domTaskTexts));
        check("并发新增事件放行后：B 页也收敛为同样 3 条（不会出现自己刚加的任务凭空消失）",
          sameTexts(endB.domTaskTexts, ["原有任务", "B页新增", "A页新增"]) && endB.domTaskTexts.length === 3,
          JSON.stringify(endB.domTaskTexts));
      } catch (error) {
        check("场景 1 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 2：双向并发（A 删任务、B 同时勾选另一项并新增）→ 删除不复活、勾选与新增都保留 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([
        makeTask("tx", "要被删除", 0),
        makeTask("ty", "要被勾选", 1),
        makeTask("tz", "两边不动", 2),
      ], []));
      try {
        await holdStorage(pageA);
        await holdStorage(pageB);
        await pageA.evaluate(() => {
          document.querySelector('li[data-id="tx"] button.task-action.delete').click();
        });
        await pageB.evaluate(() => {
          document.querySelector('li[data-id="ty"] .check-wrap input').click();
        });
        await addTaskUI(pageB, "并发新增C");

        const midB = await snapshot(pageB);
        check("双向并发中途：B 页写入后磁盘不复活 A 刚删掉的任务，也不丢原有未动任务",
          !midB.tasks.some(t => t.id === "tx" || t.text === "要被删除") &&
          midB.tasks.some(t => t.id === "tz" && t.text === "两边不动"),
          JSON.stringify(midB.tasks.map(t => [t.id, t.done])));

        await releaseStorage(pageA);
        await releaseStorage(pageB);
        await showAllTasks(pageA);
        await showAllTasks(pageB);
        await sleep(120);
        await showAllTasks(pageA);
        await showAllTasks(pageB);
        const endA = await snapshot(pageA);
        const endB = await snapshot(pageB);
        const byId = {};
        for (const t of endA.tasks) byId[t.id] = t;

        check("双向并发收敛后：磁盘上删除保持删除、对方勾选为已完成、B 新增任务保留",
          endA.tasks.length === 3 && !byId.tx &&
          Boolean(byId.ty && byId.ty.done === true) &&
          Boolean(byId.tz && byId.tz.done === false) &&
          endA.tasks.some(t => t.text === "并发新增C" && !t.done),
          JSON.stringify(endA.tasks.map(t => [t.id, t.text, t.done])));
        check("双向并发收敛后：A、B 两页界面显示一致且不出现已删除任务",
          sameTexts(endA.domTaskTexts, endB.domTaskTexts) &&
          sameTexts(endB.domTaskTexts, ["要被勾选", "两边不动", "并发新增C"]),
          JSON.stringify({ a: endA.domTaskTexts, b: endB.domTaskTexts }));
      } catch (error) {
        check("场景 2 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 3：并发新建两个任务列表 → folders 都保留，本页仍停留在自己新建的列表 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([], []));
      try {
        await holdStorage(pageA);
        await createFolderUI(pageB, "工作");
        await createFolderUI(pageA, "生活");

        const midA = await snapshot(pageA);
        check("并发建列表：A 页在收到 B 列表事件前建列表，磁盘同时保留「工作」「生活」两个列表",
          sameTexts(midA.folders.map(f => f.name), ["工作", "生活"]),
          JSON.stringify(midA.folders));

        await releaseStorage(pageA);
        try {
          await pageB.waitForFunction(() => {
            const names = [...document.querySelectorAll(
              '#folderChips button.folder-item[data-folder]:not([data-folder="all"]):not([data-folder=""]) .folder-name',
            )].map(el => el.textContent).sort();
            return JSON.stringify(names) === JSON.stringify(["工作", "生活"]);
          }, { timeout: 3000 });
        } catch (error) {
          // 断言里输出真实结果
        }
        await sleep(80);
        const endA = await snapshot(pageA);
        const endB = await snapshot(pageB);
        check("并发建列表：事件放行后 A、B 两页侧栏都只显示一份「工作」「生活」（无重复无丢失）",
          sameTexts(endA.domFolderNames, ["工作", "生活"]) && endA.domFolderNames.length === 2 &&
          sameTexts(endB.domFolderNames, ["工作", "生活"]) && endB.domFolderNames.length === 2,
          JSON.stringify({ a: endA.domFolderNames, b: endB.domFolderNames }));
        check("并发建列表：A 页合并了对方列表后仍停留在自己刚建的「生活」视图",
          endA.folderTitle.includes("生活"), endA.folderTitle);
      } catch (error) {
        check("场景 3 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 4：双页同时行内编辑不同任务 → 两处修改都保留 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([
        makeTask("m1", "甲的原标题", 0),
        makeTask("m2", "乙的原标题", 1),
      ], []));
      try {
        await holdStorage(pageA);
        await holdStorage(pageB);
        await editTaskTextUI(pageB, "m1", "甲被B改了");
        await editTaskTextUI(pageA, "m2", "乙被A改了");
        await releaseStorage(pageA);
        await releaseStorage(pageB);
        await showAllTasks(pageA);
        await showAllTasks(pageB);
        await sleep(120);
        await showAllTasks(pageA);
        await showAllTasks(pageB);
        const endA = await snapshot(pageA);
        const endB = await snapshot(pageB);
        check("并发编辑不同任务：磁盘同时保留「甲被B改了」与「乙被A改了」",
          sameTexts(endA.tasks.map(t => t.text), ["甲被B改了", "乙被A改了"]),
          JSON.stringify(endA.tasks.map(t => t.text)));
        check("并发编辑不同任务：事件放行后 A、B 两页 DOM 均显示两处新标题",
          sameTexts(endA.domTaskTexts, ["甲被B改了", "乙被A改了"]) &&
          sameTexts(endB.domTaskTexts, ["甲被B改了", "乙被A改了"]),
          JSON.stringify({ a: endA.domTaskTexts, b: endB.domTaskTexts }));
      } catch (error) {
        check("场景 4 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 5：删除动作顺带合并了对方并发新增时，不能留着会洗掉对方数据的旧撤销快照 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([
        makeTask("d1", "甲要删的任务", 0),
        makeTask("d2", "乙保留的任务", 1),
      ], []));
      try {
        await holdStorage(pageA);
        await addTaskUI(pageB, "B并发新增保留");
        await pageA.evaluate(() => {
          document.querySelector('li[data-id="d1"] button.task-action.delete').click();
        });
        const mid = await snapshot(pageA);
        check("删除合并并发新增后：对方新任务不被洗掉，也不弹出会把对方新任务回滚掉的「撤销」",
          mid.tasks.some(t => t.text === "B并发新增保留") &&
          !mid.tasks.some(t => t.text === "甲要删的任务") &&
          mid.undoVisible === false && mid.hasUndoState === false && mid.toastText.includes("已删除"),
          JSON.stringify({
            tasks: mid.tasks.map(t => t.text), undoVisible: mid.undoVisible,
            hasUndoState: mid.hasUndoState, toast: mid.toastText,
          }));

        await releaseStorage(pageA);
        await showAllTasks(pageB);
        await waitDomTexts(pageB, ["乙保留的任务", "B并发新增保留"]);
        const endB = await snapshot(pageB);
        check("并发合并后两页均未复活旧业务键，B 页最终保留 2 条有效任务",
          endB.legacyTasksKey === null && endB.legacyFoldersKey === null &&
          sameTexts(endB.domTaskTexts, ["乙保留的任务", "B并发新增保留"]),
          JSON.stringify({ legacy: endB.legacyTasksKey, dom: endB.domTaskTexts }));
      } catch (error) {
        check("场景 5 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 6：A 切手动排序触发整表保存时，不冲掉 B 并发新增的任务 ----------
    {
      const seed = makeSnap([
        makeTask("s1", "排序甲", 0),
        makeTask("s2", "排序乙", 1),
      ], []);
      seed.sort = "auto";
      const [pageA, pageB] = await openPair(seed);
      try {
        await holdStorage(pageA);
        await addTaskUI(pageB, "B在切排序时新增");
        await pageA.select("#sortMode", "manual");
        await showAllTasks(pageA);
        const midA = await snapshot(pageA);
        check("并发切手动排序：A 固定排序保存整表后，磁盘仍保留 B 刚新增的任务且 sort 为 manual",
          midA.sort === "manual" &&
          sameTexts(midA.tasks.map(t => t.text), ["排序甲", "排序乙", "B在切排序时新增"]),
          JSON.stringify({ sort: midA.sort, texts: midA.tasks.map(t => t.text) }));
        check("并发切手动排序：A 页界面立即显示完整任务且排序下拉框停在 manual",
          sameTexts(midA.domTaskTexts, ["排序甲", "排序乙", "B在切排序时新增"]) &&
          await pageA.evaluate(() => document.querySelector("#sortMode").value) === "manual",
          JSON.stringify(midA.domTaskTexts));

        await releaseStorage(pageA);
        await showAllTasks(pageB);
        await waitDomTexts(pageB, ["排序甲", "排序乙", "B在切排序时新增"]);
        const endB = await snapshot(pageB);
        check("并发切手动排序：放行后 B 页同样收敛为 3 条任务",
          sameTexts(endB.domTaskTexts, ["排序甲", "排序乙", "B在切排序时新增"]),
          JSON.stringify(endB.domTaskTexts));
      } catch (error) {
        check("场景 6 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 7：A 删 X、B 同时改 X 标题 → 按既有合并契约保留 B 的修改版本，两页一致 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([
        makeTask("cx", "冲突原题", 0),
        makeTask("cy", "旁边任务", 1),
      ], []));
      try {
        await holdStorage(pageA);
        await holdStorage(pageB);
        await editTaskTextUI(pageB, "cx", "B改过的冲突题");
        await pageA.evaluate(() => {
          document.querySelector('li[data-id="cx"] button.task-action.delete').click();
        });
        await releaseStorage(pageA);
        await releaseStorage(pageB);
        await showAllTasks(pageA);
        await showAllTasks(pageB);
        await sleep(120);
        await showAllTasks(pageA);
        await showAllTasks(pageB);
        const endA = await snapshot(pageA);
        const endB = await snapshot(pageB);
        check("删除与修改同项冲突：合并结果保留对方对 X 的修改版本，旁边未动任务也保留",
          sameTexts(endA.tasks.map(t => t.text), ["B改过的冲突题", "旁边任务"]),
          JSON.stringify(endA.tasks.map(t => t.text)));
        check("删除与修改同项冲突：事件放行后 A、B 两页 DOM 收敛一致且不重复",
          endA.domTaskTexts.length === 2 && endB.domTaskTexts.length === 2 &&
          sameTexts(endA.domTaskTexts, ["B改过的冲突题", "旁边任务"]) &&
          sameTexts(endB.domTaskTexts, ["B改过的冲突题", "旁边任务"]),
          JSON.stringify({ a: endA.domTaskTexts, b: endB.domTaskTexts }));
      } catch (error) {
        check("场景 7 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    check("concurrent-tabs：所有标签页均没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
  } finally {
    await helpers.closeBrowser(browser);
    server.close();
  }

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
