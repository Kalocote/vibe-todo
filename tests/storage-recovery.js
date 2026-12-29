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

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const pageErrors = [];
  const url = `http://127.0.0.1:${port}/todo.html`;

  async function seedAndOpen(seed) {
    const page = await browser.newPage();
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: "load" });
    await page.evaluate(data => {
      localStorage.clear();
      const snap = {
        schemaVersion: 2,
        tasks: JSON.stringify(data.tasks || []),
        folders: JSON.stringify(data.folders || []),
        sort: data.sort || "manual",
        theme: data.theme || "light",
      };
      localStorage.setItem("vibe-todo-state", JSON.stringify(snap));
      localStorage.setItem("vibe-theme", snap.theme);
    }, seed);
    await page.reload({ waitUntil: "load" });
    return page;
  }

  try {
    // ---------- 场景 A：配额满降级 → 小主题键仍能镜像 → 腾出空间后合并恢复 ----------
    {
      const page = await seedAndOpen({
        tasks: [makeTask("t1", "原有任务一", 0), makeTask("t2", "原有任务二", 1)],
      });
      try {
        const down = await page.evaluate(() => {
          window.__rawGet = Storage.prototype.getItem;
          window.__rawSet = Storage.prototype.setItem;
          window.__quotaOn = true;
          Storage.prototype.setItem = function (key, value) {
            if (window.__quotaOn && key === "vibe-todo-state") {
              throw new DOMException("storage quota exceeded", "QuotaExceededError");
            }
            return window.__rawSet.call(this, key, value);
          };

          const input = document.querySelector("#taskInput");
          input.value = "降级期新任务";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          document.querySelector("#themeBtn").click();
          return {
            available: window.VibeStore.available,
            hint: document.querySelector("#hint").textContent,
            dom: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent).sort(),
            diskTheme: localStorage.getItem("vibe-theme"),
          };
        });
        check("配额满：快照写不进时页面提示不会保存，但任务仍在内存可见",
          down.available === false && down.hint.includes("不会保存") &&
          JSON.stringify(down.dom) === JSON.stringify(["原有任务一", "原有任务二", "降级期新任务"].sort()),
          JSON.stringify(down));
        check("配额满：大快照写失败不应挡住很小的共享主题键 vibe-theme",
          down.diskTheme === "dark", `diskTheme=${down.diskTheme}`);

        // 降级期间另一个标签页删掉 t2、新增 t3 并发出 storage 事件（此时配额仍未恢复）
        const duringRemote = await page.evaluate(() => {
          const oldRaw = localStorage.getItem("vibe-todo-state");
          const snap = JSON.parse(oldRaw);
          snap.tasks = JSON.stringify([
            { id: "t1", text: "原有任务一", done: false, priority: "medium", due: "",
              repeat: "none", seriesId: "t1", folderId: "", order: 0, createdAt: null, completedAt: null },
            { id: "t3", text: "另一页新增任务", done: false, priority: "medium", due: "",
              repeat: "none", seriesId: "t3", folderId: "", order: 2, createdAt: null, completedAt: null },
          ]);
          snap.theme = "dark";
          const nextRaw = JSON.stringify(snap);
          window.__rawSet.call(localStorage, "vibe-todo-state", nextRaw);
          window.dispatchEvent(new StorageEvent("storage", {
            key: "vibe-todo-state", oldValue: oldRaw, newValue: nextRaw, storageArea: localStorage,
          }));
          return {
            available: window.VibeStore.available,
            dom: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent).sort(),
            diskRawUnchanged: localStorage.getItem("vibe-todo-state") === nextRaw,
          };
        });
        check("降级期收到远端 storage 事件且重连仍失败：本地未保存改动不被冲掉、磁盘不被盲写",
          duringRemote.available === false && duringRemote.diskRawUnchanged === true &&
          ["原有任务一", "原有任务二", "降级期新任务"].every(t => duringRemote.dom.includes(t)),
          JSON.stringify(duringRemote));

        // 腾出空间，用户回到窗口触发 focus（不手动调用 reconnect）
        const recovered = await page.evaluate(() => {
          window.__quotaOn = false;
          window.dispatchEvent(new Event("focus"));
          const raw = window.__rawGet.call(localStorage, "vibe-todo-state");
          const snap = JSON.parse(raw || "{}");
          return {
            available: window.VibeStore.available,
            diskTexts: JSON.parse(snap.tasks || "[]").map(t => t.text).sort(),
            domTexts: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent).sort(),
            hint: document.querySelector("#hint").textContent,
            toast: document.querySelector("#toastText").textContent,
            dark: document.documentElement.classList.contains("dark"),
            snapTheme: snap.theme,
            themeMirror: window.__rawGet.call(localStorage, "vibe-theme"),
          };
        });
        const expectedMerged = ["原有任务一", "另一页新增任务", "降级期新任务"].sort();
        check("腾出空间后 focus 自动重连：VibeStore 恢复可写且界面警告消失、提示已恢复",
          recovered.available === true && !recovered.hint.includes("不会保存") &&
          recovered.toast.includes("已恢复"), JSON.stringify(recovered));
        check("重连三方合并：本地新增保留、远端删除生效、远端新增保留，界面与磁盘一致",
          JSON.stringify(recovered.diskTexts) === JSON.stringify(expectedMerged) &&
          JSON.stringify(recovered.domTexts) === JSON.stringify(expectedMerged),
          JSON.stringify(recovered));
        check("重连后主题保持降级期修改的深色，快照、镜像键与页面三者一致",
          recovered.dark === true && recovered.snapTheme === "dark" && recovered.themeMirror === "dark",
          JSON.stringify(recovered));
      } catch (error) {
        check("场景 A 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 B：下次编辑即自动重连；同一条任务两边都改时本地优先 ----------
    {
      const page = await seedAndOpen({
        tasks: [makeTask("b1", "冲突任务", 0), makeTask("b2", "保留任务", 1)],
      });
      try {
        const res = await page.evaluate(() => {
          window.__rawGet = Storage.prototype.getItem;
          window.__rawSet = Storage.prototype.setItem;
          window.__quotaOn = true;
          Storage.prototype.setItem = function (key, value) {
            if (window.__quotaOn && key === "vibe-todo-state") {
              throw new DOMException("quota exceeded", "QuotaExceededError");
            }
            return window.__rawSet.call(this, key, value);
          };

          // 本地把 b1 勾选为完成（触发降级）
          document.querySelector('#taskList li[data-id="b1"] input[type="checkbox"]').click();

          // 远端同时改了 b1 的标题（未改 done）
          const snap = JSON.parse(window.__rawGet.call(localStorage, "vibe-todo-state"));
          const list = JSON.parse(snap.tasks);
          list.find(t => t.id === "b1").text = "远端改的标题";
          snap.tasks = JSON.stringify(list);
          const nextRaw = JSON.stringify(snap);
          window.__rawSet.call(localStorage, "vibe-todo-state", nextRaw);
          window.dispatchEvent(new StorageEvent("storage", {
            key: "vibe-todo-state", newValue: nextRaw, storageArea: localStorage,
          }));
          const midConflictKeptLocal =
            document.querySelector('#taskList li[data-id="b1"] .text').textContent === "冲突任务" &&
            document.querySelector('#taskList li[data-id="b1"] input[type="checkbox"]').checked === true;

          // 腾出空间后，不做任何手动恢复，直接再添加一条任务
          window.__quotaOn = false;
          const input = document.querySelector("#taskInput");
          input.value = "恢复后再加的任务";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

          const diskSnap = JSON.parse(window.__rawGet.call(localStorage, "vibe-todo-state"));
          const diskB1 = JSON.parse(diskSnap.tasks).find(t => t.id === "b1");
          return {
            midConflictKeptLocal,
            available: window.VibeStore.available,
            diskTexts: JSON.parse(diskSnap.tasks).map(t => t.text).sort(),
            diskB1Done: diskB1 && diskB1.done,
            hint: document.querySelector("#hint").textContent,
          };
        });
        check("同任务并发修改且重连失败后：当前页面仍保留本地未落盘修改",
          res.midConflictKeptLocal === true, JSON.stringify(res));
        check("空间恢复后下一次编辑自动重连落盘：本地完成状态优先、新任务写入磁盘",
          res.available === true && res.diskB1Done === true &&
          JSON.stringify(res.diskTexts) === JSON.stringify(["冲突任务", "保留任务", "恢复后再加的任务"].sort()),
          JSON.stringify(res));
        check("下次编辑重连后提示区不再显示不会保存",
          !res.hint.includes("不会保存"), res.hint);
      } catch (error) {
        check("场景 B 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 C：运行中读权限被收回（getItem 抛错）不得把任务读丢 ----------
    {
      const page = await seedAndOpen({
        tasks: [makeTask("c1", "读保护任务", 0), makeTask("c2", "第二条保护", 1)],
      });
      try {
        const res = await page.evaluate(() => {
          window.__rawGet = Storage.prototype.getItem;
          window.__rawSet = Storage.prototype.setItem;
          window.__denyOn = true;
          Storage.prototype.getItem = function (key) {
            if (window.__denyOn) throw new DOMException("denied", "SecurityError");
            return window.__rawGet.call(this, key);
          };
          Storage.prototype.setItem = function (key, value) {
            if (window.__denyOn) throw new DOMException("denied", "SecurityError");
            return window.__rawSet.call(this, key, value);
          };

          window.VibeStore.reloadState();
          window.dispatchEvent(new StorageEvent("storage", {
            key: "vibe-todo-state", newValue: null, storageArea: localStorage,
          }));
          const afterSync = [...document.querySelectorAll("#taskList li[data-id] .text")]
            .map(el => el.textContent).sort();

          const input = document.querySelector("#taskInput");
          input.value = "断权限期新增";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          const afterAddCount = document.querySelectorAll("#taskList li[data-id]").length;

          // 恢复权限并模拟回到标签页自动重连
          window.__denyOn = false;
          window.dispatchEvent(new Event("focus"));
          const diskRaw = window.__rawGet.call(localStorage, "vibe-todo-state");
          const diskSnap = JSON.parse(diskRaw || "{}");
          return {
            afterSync,
            afterAddCount,
            available: window.VibeStore.available,
            diskTexts: JSON.parse(diskSnap.tasks || "[]").map(t => t.text).sort(),
            hint: document.querySelector("#hint").textContent,
          };
        });
        check("读权限收回后触发同步/重读：已加载任务不被读成空列表或误报损坏",
          JSON.stringify(res.afterSync) === JSON.stringify(["第二条保护", "读保护任务"]),
          JSON.stringify(res));
        check("读权限收回期间仍可继续编辑（内存里有完整状态）", res.afterAddCount === 3, String(res.afterAddCount));
        check("权限恢复后自动重连：全部 3 条任务落盘且界面警告消除",
          res.available === true && !res.hint.includes("不会保存") &&
          JSON.stringify(res.diskTexts) === JSON.stringify(["读保护任务", "第二条保护", "断权限期新增"].sort()),
          JSON.stringify(res));
      } catch (error) {
        check("场景 C 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 D：启动探测即失败 → 存储恢复时收到 storage 事件自动重连 ----------
    {
      const page = await browser.newPage();
      page.on("pageerror", e => pageErrors.push(e.message));
      try {
        await page.evaluateOnNewDocument(() => {
          window.__rawSet = Storage.prototype.setItem;
          window.__rawGet = Storage.prototype.getItem;
          Storage.prototype.setItem = function (key, value) {
            if (location.search.includes("startup-deny")) {
              throw new DOMException("blocked at startup", "SecurityError");
            }
            return window.__rawSet.call(this, key, value);
          };
          Storage.prototype.getItem = function (key) {
            if (location.search.includes("startup-deny")) {
              throw new DOMException("blocked at startup", "SecurityError");
            }
            return window.__rawGet.call(this, key);
          };
        });
        await page.goto(url, { waitUntil: "load" });
        await page.evaluate(task => {
          localStorage.clear();
          localStorage.setItem("vibe-todo-state", JSON.stringify({
            schemaVersion: 2, tasks: JSON.stringify([task]), folders: "[]", sort: "auto", theme: "light",
          }));
          localStorage.setItem("vibe-theme", "light");
        }, makeTask("seed-disk", "磁盘原有任务", 0));

        await page.goto(`${url}?startup-deny=1`, { waitUntil: "load" });
        const boot = await page.evaluate(() => ({
          available: window.VibeStore.available,
          hint: document.querySelector("#hint").textContent,
        }));
        check("启动即禁止存储：页面降级运行并给出提示",
          boot.available === false && boot.hint.includes("不会保存"), JSON.stringify(boot));

        const rec = await page.evaluate(() => {
          const input = document.querySelector("#taskInput");
          input.value = "启动降级新任务";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

          // 模拟另一标签页在存储恢复后写入了磁盘原有任务 + 外部任务（用未打桩的原生方法写）
          const t1 = { id: "seed-disk", text: "磁盘原有任务", done: false, priority: "medium", due: "",
            repeat: "none", seriesId: "seed-disk", folderId: "", order: 0, createdAt: null, completedAt: null };
          const t2 = { id: "ext-1", text: "外部恢复时写入的任务", done: false, priority: "medium", due: "",
            repeat: "none", seriesId: "ext-1", folderId: "", order: 1, createdAt: null, completedAt: null };
          const nextRaw = JSON.stringify({
            schemaVersion: 2, tasks: JSON.stringify([t1, t2]), folders: "[]", sort: "auto", theme: "light",
          });
          window.__rawSet.call(localStorage, "vibe-todo-state", nextRaw);

          // 关闭拦截（模拟权限恢复），只发 storage 事件，不手动调用 reconnect
          window.history.replaceState(null, "", "/todo.html");
          window.dispatchEvent(new StorageEvent("storage", {
            key: "vibe-todo-state", newValue: nextRaw, storageArea: localStorage,
          }));
          const diskSnap = JSON.parse(window.__rawGet.call(localStorage, "vibe-todo-state"));
          return {
            available: window.VibeStore.available,
            diskTexts: JSON.parse(diskSnap.tasks || "[]").map(t => t.text).sort(),
            domTexts: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent).sort(),
          };
        });
        const unionTexts = ["磁盘原有任务", "外部恢复时写入的任务", "启动降级新任务"].sort();
        check("启动降级后收到 storage 事件自动恢复写盘（无需手动调接口）",
          rec.available === true, JSON.stringify(rec));
        check("启动降级恢复合并：磁盘原有、外部新增与本页降级新增三方都不丢",
          JSON.stringify(rec.diskTexts) === JSON.stringify(unionTexts) &&
          JSON.stringify(rec.domTexts) === JSON.stringify(unionTexts),
          JSON.stringify(rec));
      } catch (error) {
        check("场景 D 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 E：重连遇到高版本快照绝不覆写 ----------
    {
      const page = await seedAndOpen({
        tasks: [makeTask("e1", "旧版页面临时任务", 0)],
      });
      try {
        const res = await page.evaluate(() => {
          const rawGet = Storage.prototype.getItem;
          const rawSet = Storage.prototype.setItem;
          let block = true;
          Storage.prototype.setItem = function (key, value) {
            if (block && key === "vibe-todo-state") {
              throw new DOMException("quota", "QuotaExceededError");
            }
            return rawSet.call(this, key, value);
          };
          const input = document.querySelector("#taskInput");
          input.value = "降级期想保存的任务";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

          const futureTasks = JSON.stringify([{
            id: "future-1", text: "高版本专属任务", done: false, priority: "medium", due: "",
            repeat: "none", seriesId: "future-1", folderId: "", order: 0, createdAt: null, completedAt: null,
          }]);
          const futureRaw = JSON.stringify({
            schemaVersion: 99, tasks: futureTasks, folders: "[]", sort: "auto", theme: "light",
          });
          rawSet.call(localStorage, "vibe-todo-state", futureRaw);
          block = false;
          const reconnectResult = typeof window.VibeStore.reconnect === "function"
            ? window.VibeStore.reconnect() : "missing";
          window.dispatchEvent(new StorageEvent("storage", {
            key: "vibe-todo-state", newValue: futureRaw, storageArea: localStorage,
          }));
          return {
            reconnectResult,
            afterSnapshot: rawGet.call(localStorage, "vibe-todo-state"),
            futureRaw,
            available: window.VibeStore.available,
            hint: document.querySelector("#hint").textContent,
          };
        });
        check("重连遇到更高 schemaVersion：绝不覆写磁盘高版本数据",
          res.afterSnapshot === res.futureRaw, `reconnect=${res.reconnectResult} after=${res.afterSnapshot}`);
        check("重连遇到更高 schemaVersion：不假报恢复成功，仍提示不会保存",
          res.available === false && res.hint.includes("不会保存"), JSON.stringify(res));
      } catch (error) {
        check("场景 E 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 F：降级期删除产生撤销按钮时，恢复提示不抢撤销，撤销后正常落盘 ----------
    {
      const page = await seedAndOpen({
        tasks: [makeTask("u1", "撤销保护任务", 0)],
      });
      try {
        const res = await page.evaluate(() => {
          window.__rawGet = Storage.prototype.getItem;
          window.__rawSet = Storage.prototype.setItem;
          window.__quotaOn = true;
          Storage.prototype.setItem = function (key, value) {
            if (window.__quotaOn && key === "vibe-todo-state") {
              throw new DOMException("quota", "QuotaExceededError");
            }
            return window.__rawSet.call(this, key, value);
          };

          document.querySelector('#taskList li[data-id="u1"] .task-action.delete').click();
          const undoBeforeRecover = !document.querySelector("#toastAction").hidden;

          window.__quotaOn = false;
          window.dispatchEvent(new Event("focus"));
          const undoStillThere = !document.querySelector("#toastAction").hidden;
          const toastDuringRecover = document.querySelector("#toastText").textContent;

          // 点撤销：任务恢复且因为已重连，直接写进磁盘
          document.querySelector("#toastAction").click();
          const diskSnap = JSON.parse(window.__rawGet.call(localStorage, "vibe-todo-state"));
          return {
            undoBeforeRecover,
            undoStillThere,
            toastDuringRecover,
            available: window.VibeStore.available,
            domIds: [...document.querySelectorAll("#taskList li[data-id]")].map(el => el.dataset.id),
            diskIds: JSON.parse(diskSnap.tasks).map(t => t.id),
          };
        });
        check("降级期删除后腾出空间重连：撤销按钮与撤销提示不被恢复提示抢掉",
          res.undoBeforeRecover === true && res.undoStillThere === true &&
          res.toastDuringRecover.includes("已删除"), JSON.stringify(res));
        check("重连后点撤销：任务恢复回界面并立即写入磁盘快照",
          res.available === true && JSON.stringify(res.domIds) === JSON.stringify(["u1"]) &&
          JSON.stringify(res.diskIds) === JSON.stringify(["u1"]), JSON.stringify(res));
      } catch (error) {
        check("场景 F 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 G：降级恢复与旧业务键事件同帧时，不二次覆盖三方合并结果 ----------
    {
      const page = await seedAndOpen({
        tasks: [makeTask("g1", "旧键原有任务", 0)],
      });
      try {
        const res = await page.evaluate(() => {
          window.__rawGet = Storage.prototype.getItem;
          window.__rawSet = Storage.prototype.setItem;
          window.__quotaOn = true;
          Storage.prototype.setItem = function (key, value) {
            if (window.__quotaOn && key === "vibe-todo-state") {
              throw new DOMException("quota", "QuotaExceededError");
            }
            return window.__rawSet.call(this, key, value);
          };

          const input = document.querySelector("#taskInput");
          input.value = "本地未落盘任务";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          const degradedOk = window.VibeStore.available === false;

          // 空间已腾出；远端旧版页写入旧业务键 vibe-todo-tasks 并触发 storage 事件
          window.__quotaOn = false;
          const legacyTasks = [
            { id: "g1", text: "旧键原有任务", done: false, priority: "medium", due: "",
              repeat: "none", seriesId: "g1", folderId: "", order: 0, createdAt: null, completedAt: null },
            { id: "g2", text: "远端旧键任务", done: false, priority: "medium", due: "",
              repeat: "none", seriesId: "g2", folderId: "", order: 1, createdAt: null, completedAt: null },
          ];
          const legacyRaw = JSON.stringify(legacyTasks);
          window.__rawSet.call(localStorage, "vibe-todo-tasks", legacyRaw);
          window.dispatchEvent(new StorageEvent("storage", {
            key: "vibe-todo-tasks", oldValue: null, newValue: legacyRaw, storageArea: localStorage,
          }));

          const diskSnap = JSON.parse(window.__rawGet.call(localStorage, "vibe-todo-state"));
          return {
            degradedOk,
            available: window.VibeStore.available,
            legacyLeft: window.__rawGet.call(localStorage, "vibe-todo-tasks"),
            diskTexts: JSON.parse(diskSnap.tasks || "[]").map(t => t.text).sort(),
            domTexts: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent).sort(),
          };
        });
        const expectedThree = ["旧键原有任务", "远端旧键任务", "本地未落盘任务"].sort();
        check("降级期同帧旧业务键事件：远端旧键字段与本地未落盘新增都被合并保留",
          res.degradedOk && res.available === true &&
          JSON.stringify(res.diskTexts) === JSON.stringify(expectedThree) &&
          JSON.stringify(res.domTexts) === JSON.stringify(expectedThree), JSON.stringify(res));
        check("合并入 v2 快照后旧业务键保持清理，不被二次写回或覆盖快照",
          res.legacyLeft === null, `legacyLeft=${res.legacyLeft}`);
      } catch (error) {
        check("场景 G 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    check("storage-recovery：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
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
