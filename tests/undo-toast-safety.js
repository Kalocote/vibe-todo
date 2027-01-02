const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

function makeTask(id, text, order) {
  return {
    id, text, done: false, priority: "medium", due: "",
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

  async function installStorageHold(page) {
    await page.evaluateOnNewDocument(() => {
      if (!window.__storageHoldState) {
        const state = { holding: false, events: [] };
        state.release = function () {
          state.holding = false;
          const batch = state.events.splice(0);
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

  async function closePair(pageA, pageB) {
    await pageA.close();
    await pageB.close();
  }

  async function holdStorage(page) {
    await page.evaluate(() => { window.__storageHoldState.holding = true; });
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

  async function deleteById(page, id) {
    await page.evaluate(taskId => {
      const btn = document.querySelector(`li[data-id="${taskId}"] button.task-action.delete`);
      if (btn) btn.click();
    }, id);
  }

  const toastInfo = page => page.evaluate(() => ({
    hidden: document.querySelector("#toast").hidden,
    text: document.querySelector("#toastText").textContent,
    actionHidden: document.querySelector("#toastAction").hidden,
    actionText: document.querySelector("#toastAction").textContent,
    hasUndo: typeof undoState !== "undefined" && undoState !== null,
    undoTimerPending: typeof undoState !== "undefined" && undoState !== null && Boolean(undoState.timer),
    toastTimerPending: typeof toastTimer !== "undefined" && toastTimer !== null,
  }));

  const diskTexts = page => page.evaluate(() => {
    const raw = localStorage.getItem("vibe-todo-state");
    const obj = raw ? JSON.parse(raw) : {};
    const list = typeof obj.tasks === "string" ? JSON.parse(obj.tasks) : [];
    return list.map(t => t.text);
  });

  const domTexts = page => page.evaluate(() =>
    [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent));

  try {
    // ---------- 场景 1：新增任务字面量与规范化读档对象的差异，不能被当成「数据变化」误清撤销 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([makeTask("k1", "原有任务", 0)], []));
      try {
        await addTaskUI(pageA, "本页新加任务");
        await deleteById(pageA, "k1");
        const pre = await toastInfo(pageA);
        check("场景1前置：新增任务后再删除另一任务，撤销提示正常展示",
          pre.hasUndo && !pre.actionHidden && pre.text.includes("已删除"), JSON.stringify(pre));

        // B 页只切换主题：写回的 tasks 字符串逐字节未变，A 页不应误报「已同步」或清掉撤销
        await pageB.evaluate(() => document.querySelector("#themeBtn").click());
        await sleep(90);
        const after = await pageA.evaluate(() => ({
          dark: document.documentElement.classList.contains("dark"),
          text: document.querySelector("#toastText").textContent,
          actionHidden: document.querySelector("#toastAction").hidden,
          hasUndo: undoState !== null,
          domTexts: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent),
        }));
        check("对端只切主题时 A 页主题同步为深色且列表内容不变",
          after.dark === true && sameTexts(after.domTexts, ["本页新加任务"]),
          JSON.stringify(after));
        check("对端只切主题（任务字符串未变）时，本页正在展示的撤销提示不被误清",
          after.hasUndo === true && after.actionHidden === false && after.text.includes("已删除"),
          JSON.stringify(after));
        check("对端只切主题（任务字符串未变）时，不误弹「已同步其他标签页的改动」",
          !after.text.includes("已同步其他标签页的改动"), after.text);
      } catch (error) {
        check("场景 1 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 2：并发静默合并作废撤销（本页新增触发）→ 不留死按钮、提示可自动消失 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([
        makeTask("d1", "待删甲任务", 0),
        makeTask("d2", "保留乙任务", 1),
      ], []));
      try {
        await deleteById(pageA, "d1");
        await holdStorage(pageA);
        await addTaskUI(pageB, "B并发新增");
        await addTaskUI(pageA, "A随后新增");

        const diskMid = await diskTexts(pageA);
        const mid = await toastInfo(pageA);
        check("并发合并后磁盘保留 A 新增与 B 并发新增、被删任务不复活",
          sameTexts(diskMid, ["保留乙任务", "B并发新增", "A随后新增"]), JSON.stringify(diskMid));
        check("并发合并作废旧撤销后，内部撤销状态清空",
          mid.hasUndo === false, JSON.stringify(mid));
        check("并发合并作废撤销后，界面不残留点了没反应的「撤销」按钮",
          mid.actionHidden === true, JSON.stringify(mid));
        check("并发合并作废撤销后，提示明确告知已同步其他标签页的改动",
          mid.text.includes("已同步其他标签页的改动"), JSON.stringify(mid));
        check("并发合并作废撤销后，普通隐藏定时器已挂上（提示会自己消失，不永久滞留）",
          mid.toastTimerPending === true && mid.undoTimerPending === false, JSON.stringify(mid));

        await pageA.evaluate(() => {
          if (document.activeElement) document.activeElement.blur();
          document.body.dispatchEvent(new KeyboardEvent("keydown", {
            key: "z", ctrlKey: true, bubbles: true, cancelable: true,
          }));
        });
        const diskAfterKey = await diskTexts(pageA);
        check("撤销作废后按 Ctrl+Z 不会复活已删任务或误删合并进来的任务",
          sameTexts(diskAfterKey, ["保留乙任务", "B并发新增", "A随后新增"]), JSON.stringify(diskAfterKey));

        await releaseStorage(pageA);
        await sleep(90);
        const endDomA = await domTexts(pageA);
        const endDomB = await domTexts(pageB);
        check("放行跨页事件后 A、B 两页界面均收敛为同一份 3 条有效任务",
          sameTexts(endDomA, ["保留乙任务", "B并发新增", "A随后新增"]) &&
          sameTexts(endDomB, ["保留乙任务", "B并发新增", "A随后新增"]),
          JSON.stringify({ a: endDomA, b: endDomB }));
      } catch (error) {
        check("场景 2 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 3：悬停暂停撤销倒计时期间并发合并（勾选触发）→ 重新挂上自动隐藏定时器 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([
        makeTask("h1", "悬停时删的任务", 0),
        makeTask("h2", "待勾选的任务", 1),
      ], []));
      try {
        await deleteById(pageA, "h1");
        await pageA.evaluate(() => {
          document.querySelector("#toast").dispatchEvent(new MouseEvent("mouseenter"));
        });
        const paused = await toastInfo(pageA);
        check("场景3前置：鼠标移入提示条后撤销倒计时暂停（undo 定时器卸下）",
          paused.hasUndo && !paused.undoTimerPending && !paused.toastTimerPending, JSON.stringify(paused));

        await holdStorage(pageA);
        await addTaskUI(pageB, "B悬停期新增");
        await pageA.evaluate(() => {
          document.querySelector('li[data-id="h2"] input[type="checkbox"]').click();
        });

        const after = await toastInfo(pageA);
        check("悬停暂停期间发生并发合并并作废撤销后，不留下撤销按钮且提示说明已同步",
          after.hasUndo === false && after.actionHidden === true &&
          after.text.includes("已同步其他标签页的改动"),
          JSON.stringify(after));
        check("悬停暂停期间被作废的提示仍重新挂上自动隐藏定时器，不会永远停在屏幕上",
          after.toastTimerPending === true, JSON.stringify(after));
        const diskAfter = await pageA.evaluate(() => {
          const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
          const list = JSON.parse(snap.tasks);
          return { texts: list.map(t => t.text), h2Done: Boolean((list.find(t => t.id === "h2") || {}).done) };
        });
        check("勾选任务与 B 页并发新增均落盘，被删任务未复活",
          diskAfter.h2Done === true && sameTexts(diskAfter.texts, ["待勾选的任务", "B悬停期新增"]),
          JSON.stringify(diskAfter));
      } catch (error) {
        check("场景 3 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 4：静默合并作废撤销后，排在后面的 PWA 更新提示能按序补上、不被卡死 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([makeTask("p1", "删除后排队更新", 0)], []));
      try {
        await deleteById(pageA, "p1");
        await pageA.evaluate(() => {
          navigator.serviceWorker.dispatchEvent(new MessageEvent("message", {
            data: { type: "VIBE_UPDATE_READY" },
          }));
        });
        await sleep(30);
        const pre = await toastInfo(pageA);
        check("场景4前置：撤销倒计时中收到 PWA 更新提示先排队、不抢撤销按钮",
          pre.hasUndo && !pre.actionHidden && pre.text.includes("已删除"), JSON.stringify(pre));

        await holdStorage(pageA);
        await addTaskUI(pageB, "B排队期新增");
        await addTaskUI(pageA, "A排队期新增");
        const mid = await toastInfo(pageA);
        check("并发静默合并作废撤销后，先显示普通同步提示且撤销按钮已收起",
          mid.hasUndo === false && mid.actionHidden === true &&
          mid.text.includes("已同步其他标签页的改动") && mid.toastTimerPending === true,
          JSON.stringify(mid));

        // 模拟这条同步提示的隐藏定时器到点触发 hideToast，排队的 PWA 提示应立即补上
        await pageA.evaluate(() => window.TodoUI.hideToast());
        await sleep(20);
        const afterHide = await toastInfo(pageA);
        check("同步提示收起后，排队的 PWA 更新提示自动补上（不滞留在队列里）",
          !afterHide.hidden && afterHide.text === "已更新到新版本" &&
          afterHide.actionText === "刷新页面" && afterHide.actionHidden === false,
          JSON.stringify(afterHide));
      } catch (error) {
        check("场景 4 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 5：TodoUI.hideToast() 主动收起撤销提示 → 同步清理撤销状态，不阻塞排队提示 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([
        makeTask("v1", "将被手动收起", 0),
        makeTask("v2", "第二个删除", 1),
      ], []));
      try {
        await deleteById(pageA, "v1");
        await pageA.evaluate(() => window.TodoUI.hideToast());
        const afterHide1 = await toastInfo(pageA);
        check("手动 hideToast 收起撤销提示后，提示隐藏且内部撤销状态一并清空",
          afterHide1.hidden === true && afterHide1.hasUndo === false, JSON.stringify(afterHide1));

        await deleteById(pageA, "v2");
        await pageA.evaluate(() => {
          navigator.serviceWorker.dispatchEvent(new MessageEvent("message", {
            data: { type: "VIBE_UPDATE_READY" },
          }));
        });
        await sleep(20);
        await pageA.evaluate(() => window.TodoUI.hideToast());
        await sleep(20);
        const afterHide2 = await toastInfo(pageA);
        check("撤销提示被 hideToast 收起时，不再用不可见撤销阻塞排队的 PWA 提示，立即补上",
          afterHide2.hasUndo === false && !afterHide2.hidden &&
          afterHide2.text === "已更新到新版本" && afterHide2.actionText === "刷新页面",
          JSON.stringify(afterHide2));
        const textsNow = await domTexts(pageA);
        check("手动收起提示不会触发回滚，被删任务保持删除",
          !textsNow.includes("第二个删除") && !textsNow.includes("将被手动收起"), JSON.stringify(textsNow));
      } catch (error) {
        check("场景 5 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 6：降级后仅本地改动落盘（无外部改动并入）→ 不抢撤销，撤销后补恢复提示 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([
        makeTask("r1", "降级删除甲", 0),
        makeTask("r2", "降级保留乙", 1),
      ], []));
      try {
        await pageA.evaluate(() => {
          window.__rawSet = Storage.prototype.setItem;
          window.__quotaOn = true;
          Storage.prototype.setItem = function (key, value) {
            if (window.__quotaOn && key === "vibe-todo-state") {
              throw new DOMException("storage quota exceeded", "QuotaExceededError");
            }
            return window.__rawSet.call(this, key, value);
          };
        });
        await addTaskUI(pageA, "降级新增丙");
        await deleteById(pageA, "r1");
        const pre = await toastInfo(pageA);
        const availPre = await pageA.evaluate(() => window.VibeStore.available);
        check("降级期删除任务：快照未写盘（available=false），撤销提示正常展示",
          availPre === false && pre.hasUndo && !pre.actionHidden && pre.text.includes("已删除"),
          JSON.stringify({ availPre, pre }));

        await pageA.evaluate(() => {
          window.__quotaOn = false;
          window.dispatchEvent(new Event("focus"));
        });
        await sleep(90);
        const rec = await pageA.evaluate(() => ({
          available: window.VibeStore.available,
          unsaved: window.VibeStore.hasUnsavedChanges,
          hasUndo: undoState !== null,
          actionHidden: document.querySelector("#toastAction").hidden,
          text: document.querySelector("#toastText").textContent,
        }));
        check("腾出配额 focus 重连成功且未落盘数据清空",
          rec.available === true && rec.unsaved === false, JSON.stringify(rec));
        check("重连只是落盘本地已有改动（列表内容未变）时，不抢正在展示的有效撤销、恢复提示先排队",
          rec.hasUndo === true && rec.actionHidden === false &&
          rec.text.includes("已删除") && !rec.text.includes("已恢复自动保存"),
          JSON.stringify(rec));

        await pageA.evaluate(() => document.querySelector("#toastAction").click());
        await sleep(60);
        const diskAfter = await diskTexts(pageA);
        const domAfter = await domTexts(pageA);
        check("恢复后点击撤销：被删任务连同降级期新增任务一起恢复并真实写入磁盘",
          sameTexts(diskAfter, ["降级删除甲", "降级保留乙", "降级新增丙"]) &&
          sameTexts(domAfter, ["降级删除甲", "降级保留乙", "降级新增丙"]),
          JSON.stringify({ disk: diskAfter, dom: domAfter }));
        const afterClick = await toastInfo(pageA);
        check("撤销完成后，排队的「已恢复自动保存」提示自动补上",
          !afterClick.hasUndo && !afterClick.hidden && afterClick.text.includes("已恢复自动保存"),
          JSON.stringify(afterClick));
      } catch (error) {
        check("场景 6 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    // ---------- 场景 7：降级期收到外部写盘不误清本地撤销；恢复并入外部改动后安全退役旧撤销 ----------
    {
      const [pageA, pageB] = await openPair(makeSnap([
        makeTask("q1", "外部冲突待删", 0),
        makeTask("q2", "外部冲突保留", 1),
      ], []));
      try {
        await pageA.evaluate(() => {
          window.__rawSet = Storage.prototype.setItem;
          window.__quotaOn = true;
          Storage.prototype.setItem = function (key, value) {
            if (window.__quotaOn && key === "vibe-todo-state") {
              throw new DOMException("storage quota exceeded", "QuotaExceededError");
            }
            return window.__rawSet.call(this, key, value);
          };
        });
        await addTaskUI(pageA, "A降级新增");
        await deleteById(pageA, "q1");
        const pre = await toastInfo(pageA);
        check("场景7前置：A 页降级删除任务后撤销提示在展示",
          pre.hasUndo && !pre.actionHidden && pre.text.includes("已删除"), JSON.stringify(pre));

        // B 页正常写入磁盘（B 不降级）；A 页收到真实 storage 事件但配额仍满、重连失败
        await addTaskUI(pageB, "B外部新增");
        await sleep(100);
        const during = await pageA.evaluate(() => ({
          available: window.VibeStore.available,
          hasUndo: undoState !== null,
          actionHidden: document.querySelector("#toastAction").hidden,
          text: document.querySelector("#toastText").textContent,
          domTexts: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent),
        }));
        check("降级期收到 B 写盘事件且重连失败：A 界面保持本地内存视图（尚未混入 B 新增）",
          during.available === false &&
          sameTexts(during.domTexts, ["外部冲突保留", "A降级新增"]),
          JSON.stringify(during.domTexts));
        check("降级期内存视图未变时，不因此误清本地有效撤销，也不谎报「已同步其他标签页的改动」",
          during.hasUndo === true && during.actionHidden === false &&
          during.text.includes("已删除") && !during.text.includes("已同步其他标签页的改动"),
          JSON.stringify(during));

        // 腾出空间重连：远端 B 的新增被并入列表，旧整表撤销快照已不安全，应安全退役并展示恢复提示
        await pageA.evaluate(() => {
          window.__quotaOn = false;
          window.dispatchEvent(new Event("focus"));
        });
        await sleep(100);
        const rec = await pageA.evaluate(() => ({
          available: window.VibeStore.available,
          unsaved: window.VibeStore.hasUnsavedChanges,
          hasUndo: undoState !== null,
          actionHidden: document.querySelector("#toastAction").hidden,
          toastTimerPending: toastTimer !== null,
          text: document.querySelector("#toastText").textContent,
        }));
        const diskEnd = await diskTexts(pageA);
        const domEnd = await domTexts(pageA);
        const expected = ["外部冲突保留", "A降级新增", "B外部新增"];
        check("恢复重连后 A 的降级改动与 B 的外部新增全部落盘合并、A 删掉的任务保持删除，界面同步",
          rec.available === true && rec.unsaved === false &&
          sameTexts(diskEnd, expected) && sameTexts(domEnd, expected),
          JSON.stringify({ rec, disk: diskEnd, dom: domEnd }));
        check("并入外部改动使旧撤销失效后：撤销状态与按钮都干净收掉，提示为可自动隐藏的恢复提示",
          rec.hasUndo === false && rec.actionHidden === true &&
          rec.toastTimerPending === true && rec.text.includes("已恢复"),
          JSON.stringify(rec));
      } catch (error) {
        check("场景 7 执行异常", false, error.message);
      } finally {
        await closePair(pageA, pageB);
      }
    }

    check("undo-toast-safety：所有标签页均没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
  } finally {
    await helpers.closeBrowser(browser);
    server.close();
  }

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length ? 1 : 0);
})().catch(error => {
  console.error(error);
  process.exit(2);
});
