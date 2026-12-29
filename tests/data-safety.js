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

function sortTexts(arr) {
  return arr.slice().sort();
}

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const pageErrors = [];
  const url = `http://127.0.0.1:${port}/todo.html`;

  async function openSeeded(tasks) {
    const page = await browser.newPage();
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: "load" });
    await page.evaluate(list => {
      localStorage.clear();
      const snap = {
        schemaVersion: 2,
        tasks: JSON.stringify(list),
        folders: "[]",
        sort: "manual",
        theme: "light",
      };
      localStorage.setItem("vibe-todo-state", JSON.stringify(snap));
      localStorage.setItem("vibe-theme", "light");
    }, tasks);
    await page.reload({ waitUntil: "load" });
    return page;
  }

  try {
    // ---------- 场景 1：全新空存储 / "{}" 快照绝不误报损坏、不写 "undefined" 备份 ----------
    {
      const page = await browser.newPage();
      page.on("pageerror", e => pageErrors.push(e.message));
      try {
        await page.goto(url, { waitUntil: "load" });
        await page.evaluate(() => localStorage.clear());
        await page.reload({ waitUntil: "load" });
        const fresh = await page.evaluate(() => ({
          toastText: document.querySelector("#toastText").textContent,
          brokenTasks: localStorage.getItem("vibe-todo-tasks-broken"),
          brokenFolders: localStorage.getItem("vibe-todo-folders-broken"),
          brokenSnap: localStorage.getItem("vibe-todo-state-broken"),
          rows: document.querySelectorAll("#taskList li[data-id]").length,
          snapVersion: (() => {
            try { return JSON.parse(localStorage.getItem("vibe-todo-state")).schemaVersion; } catch { return 0; }
          })(),
        }));
        check("全新首次打开：不报数据损坏、不写 \"undefined\" 备份键，正常初始化空快照",
          !fresh.toastText.includes("损坏") && fresh.brokenTasks === null &&
          fresh.brokenFolders === null && fresh.brokenSnap === null &&
          fresh.rows === 0 && fresh.snapVersion === 2, JSON.stringify(fresh));

        await page.evaluate(() => {
          localStorage.setItem("vibe-todo-state", "{}");
        });
        await page.reload({ waitUntil: "load" });
        const emptyObj = await page.evaluate(() => ({
          toastText: document.querySelector("#toastText").textContent,
          brokenTasks: localStorage.getItem("vibe-todo-tasks-broken"),
          brokenFolders: localStorage.getItem("vibe-todo-folders-broken"),
          brokenSnap: localStorage.getItem("vibe-todo-state-broken"),
        }));
        check("缺少 tasks/folders 字段的合法空对象快照：不误判为字段损坏、不产生假备份",
          !emptyObj.toastText.includes("损坏") && emptyObj.brokenTasks === null &&
          emptyObj.brokenFolders === null && emptyObj.brokenSnap === null,
          JSON.stringify(emptyObj));
      } catch (error) {
        check("场景 1 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 2：启动时主快照损坏 → 先备份原文再自愈，且只提示一次 ----------
    {
      const page = await openSeeded([makeTask("s1", "快照原有任务一", 0), makeTask("s2", "快照原有任务二", 1)]);
      try {
        const badRaw = '{"schemaVersion":2,"tasks":"[{\\"id\\":\\"s1\\"';
        await page.evaluate(raw => localStorage.setItem("vibe-todo-state", raw), badRaw);
        await page.reload({ waitUntil: "load" });

        const r1 = await page.evaluate(() => {
          let diskParsed = null;
          try { diskParsed = JSON.parse(localStorage.getItem("vibe-todo-state")); } catch { diskParsed = null; }
          return {
            toastHidden: document.querySelector("#toast").hidden,
            toastText: document.querySelector("#toastText").textContent,
            backup: localStorage.getItem("vibe-todo-state-broken"),
            legacyBroken: localStorage.getItem("vibe-todo-tasks-broken"),
            diskRaw: localStorage.getItem("vibe-todo-state"),
            diskVersion: diskParsed && diskParsed.schemaVersion,
          };
        });
        check("主快照损坏：启动明确提示「损坏」且「已备份」，不错误生成任务字段备份",
          !r1.toastHidden && r1.toastText.includes("损坏") && r1.toastText.includes("已备份") &&
          r1.legacyBroken === null, JSON.stringify(r1));
        check("主快照损坏：原文逐字节保存在 vibe-todo-state-broken，主快照键已恢复为合法 v2 JSON",
          r1.backup === badRaw && r1.diskVersion === 2 && r1.diskRaw !== badRaw,
          `backupMatch=${r1.backup === badRaw} diskRaw=${r1.diskRaw}`);

        await page.reload({ waitUntil: "load" });
        const r2 = await page.evaluate(() => ({
          toastText: document.querySelector("#toastText").textContent,
          backup: localStorage.getItem("vibe-todo-state-broken"),
        }));
        check("主快照自愈后再次刷新：不重复弹出损坏提示，备份原文仍在",
          !r2.toastText.includes("损坏") && r2.backup === badRaw, JSON.stringify(r2));

        const afterAdd = await page.evaluate(() => {
          const input = document.querySelector("#taskInput");
          input.value = "恢复后的新任务";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
          return {
            texts: JSON.parse(snap.tasks).map(t => t.text),
            backup: localStorage.getItem("vibe-todo-state-broken"),
            available: window.VibeStore.available,
          };
        });
        check("自愈后正常编辑：新任务正常落盘、存储可用、原始损坏备份不丢",
          afterAdd.available === true && afterAdd.texts.includes("恢复后的新任务") &&
          afterAdd.backup === badRaw, JSON.stringify(afterAdd));
      } catch (error) {
        check("场景 2 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 3：快照损坏但旧业务键还有数据 → 先备份快照原文，再恢复旧键任务 ----------
    {
      const page = await browser.newPage();
      page.on("pageerror", e => pageErrors.push(e.message));
      try {
        const badRaw = "{坏快照";
        await page.goto(url, { waitUntil: "load" });
        await page.evaluate((raw, task) => {
          localStorage.clear();
          localStorage.setItem("vibe-todo-state", raw);
          localStorage.setItem("vibe-todo-tasks", JSON.stringify([task]));
          localStorage.setItem("vibe-todo-folders", "[]");
          localStorage.setItem("vibe-theme", "dark");
        }, badRaw, makeTask("lg1", "旧键救回的任务", 0));
        await page.reload({ waitUntil: "load" });
        const rec = await page.evaluate(() => ({
          backup: localStorage.getItem("vibe-todo-state-broken"),
          legacyTasks: localStorage.getItem("vibe-todo-tasks"),
          domTexts: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent),
          diskTexts: (() => {
            const s = JSON.parse(localStorage.getItem("vibe-todo-state"));
            return JSON.parse(s.tasks || "[]").map(t => t.text);
          })(),
          dark: document.documentElement.classList.contains("dark"),
          toast: document.querySelector("#toastText").textContent,
        }));
        check("快照损坏且旧业务键仍有数据：旧键任务完整救回落入新快照、坏快照原文已备份并清理旧键",
          rec.backup === badRaw && rec.legacyTasks === null &&
          JSON.stringify(rec.domTexts) === JSON.stringify(["旧键救回的任务"]) &&
          JSON.stringify(rec.diskTexts) === JSON.stringify(["旧键救回的任务"]) &&
          rec.dark === true && rec.toast.includes("损坏"), JSON.stringify(rec));

        const nonObject = await page.evaluate(() => {
          localStorage.setItem("vibe-todo-state", "[]");
          window.dispatchEvent(new StorageEvent("storage", {
            key: "vibe-todo-state", newValue: "[]", storageArea: localStorage,
          }));
          const s = JSON.parse(localStorage.getItem("vibe-todo-state"));
          return {
            backup: localStorage.getItem("vibe-todo-state-broken"),
            healedIsObject: Boolean(s) && typeof s === "object" && !Array.isArray(s) && s.schemaVersion === 2,
            toast: document.querySelector("#toastText").textContent,
          };
        });
        check("快照为合法 JSON 但不是对象（如 \"[]\"）：同样按损坏备份原文并恢复合法快照",
          nonObject.backup === "[]" && nonObject.healedIsObject && nonObject.toast.includes("损坏"),
          JSON.stringify(nonObject));
      } catch (error) {
        check("场景 3 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 4：跨标签同步收到损坏快照 → 明确报损坏并备份，不冒充普通同步 ----------
    {
      const page = await openSeeded([makeTask("a1", "同步前原有任务", 0)]);
      try {
        const badRaw = '{"schemaVersion":2,"tasks":';
        const res = await page.evaluate(raw => {
          localStorage.setItem("vibe-todo-state", raw);
          window.dispatchEvent(new StorageEvent("storage", {
            key: "vibe-todo-state", newValue: raw, storageArea: localStorage,
          }));
          return {
            toast: document.querySelector("#toastText").textContent,
            backup: localStorage.getItem("vibe-todo-state-broken"),
            diskRaw: localStorage.getItem("vibe-todo-state"),
            rows: document.querySelectorAll("#taskList li[data-id]").length,
          };
        }, badRaw);
        check("跨标签收到损坏快照：toast 报「损坏」且不冒充「已同步」，原文进备份键",
          res.toast.includes("损坏") && !res.toast.includes("已同步其他标签页的改动") &&
          res.backup === badRaw, JSON.stringify(res));
        check("跨标签损坏同步后：主快照键恢复为合法 JSON、页面不残留幽灵任务",
          res.diskRaw !== badRaw && (() => {
            try { return JSON.parse(res.diskRaw).schemaVersion === 2; } catch { return false; }
          })() && res.rows === 0, JSON.stringify(res));
      } catch (error) {
        check("场景 4 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 5：备份本身写失败时，绝不覆盖磁盘上的损坏原文；恢复后先备份再重连落盘 ----------
    {
      const page = await openSeeded([makeTask("q1", "原有任务", 0)]);
      try {
        const res = await page.evaluate(() => {
          const rawGet = Storage.prototype.getItem;
          const rawSet = Storage.prototype.setItem;
          window.__rawGet = rawGet;
          window.__rawSet = rawSet;
          window.__blockBackup = true;
          Storage.prototype.setItem = function (key, value) {
            // 只卡「备份键」写入，故意放行主快照键写入：验证代码主动保护而不是靠配额碰巧挡住
            if (window.__blockBackup && key === "vibe-todo-state-broken") {
              throw new DOMException("cannot write backup", "QuotaExceededError");
            }
            return rawSet.call(this, key, value);
          };

          const badRaw = '{"schemaVersion":2,"tasks":"BROKEN';
          rawSet.call(localStorage, "vibe-todo-state", badRaw);
          window.dispatchEvent(new StorageEvent("storage", {
            key: "vibe-todo-state", newValue: badRaw, storageArea: localStorage,
          }));
          const issue = typeof window.VibeStore.getSnapshotIssue === "function"
            ? window.VibeStore.getSnapshotIssue() : null;
          const afterSyncDisk = rawGet.call(localStorage, "vibe-todo-state");
          const afterSyncToast = document.querySelector("#toastText").textContent;

          const input = document.querySelector("#taskInput");
          input.value = "备份受阻期新任务";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          const afterAddDisk = rawGet.call(localStorage, "vibe-todo-state");
          const afterAddDom = [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent);
          const unsavedFlag = window.VibeStore.hasUnsavedChanges;

          // 解除备份键写入限制，模拟回到窗口自动重连
          window.__blockBackup = false;
          window.dispatchEvent(new Event("focus"));
          const healedRaw = rawGet.call(localStorage, "vibe-todo-state");
          let healedTasks = [];
          try { healedTasks = JSON.parse(JSON.parse(healedRaw).tasks || "[]").map(t => t.text); } catch { healedTasks = []; }

          return {
            afterSyncDiskUnchanged: afterSyncDisk === badRaw,
            issue,
            afterSyncToast,
            afterAddDiskUnchanged: afterAddDisk === badRaw,
            afterAddDom,
            unsavedFlag,
            available: window.VibeStore.available,
            backupNow: rawGet.call(localStorage, "vibe-todo-state-broken"),
            healedTasks,
            finalDom: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent),
            hasUnsavedAfter: window.VibeStore.hasUnsavedChanges,
          };
        });
        check("备份写失败时：收到损坏快照同步事件后磁盘原文一字不动，如实暴露未备份状态",
          res.afterSyncDiskUnchanged === true && res.issue && res.issue.backedUp === false &&
          res.afterSyncToast.includes("损坏"), JSON.stringify(res));
        check("备份写失败期间继续新增任务：内存界面可见新任务，但绝不无备份盖掉磁盘坏原文",
          res.afterAddDiskUnchanged === true && res.afterAddDom.includes("备份受阻期新任务") &&
          res.unsavedFlag === true, JSON.stringify(res));
        check("备份恢复后自动重连：先把坏原文备份进 -broken，再把界面任务落盘并清除未保存状态",
          res.available === true && res.backupNow !== null &&
          res.backupNow === '{"schemaVersion":2,"tasks":"BROKEN' &&
          JSON.stringify(sortTexts(res.healedTasks)) === JSON.stringify(sortTexts(["备份受阻期新任务"])) &&
          JSON.stringify(sortTexts(res.finalDom)) === JSON.stringify(sortTexts(res.healedTasks)) &&
          res.hasUnsavedAfter === false, JSON.stringify(res));
      } catch (error) {
        check("场景 5 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 6：高版本只读快照不算「损坏」，绝不备份或提示损坏 ----------
    {
      const page = await browser.newPage();
      page.on("pageerror", e => pageErrors.push(e.message));
      try {
        await page.goto(url, { waitUntil: "load" });
        await page.evaluate(() => {
          localStorage.clear();
          localStorage.setItem("vibe-todo-state", JSON.stringify({
            schemaVersion: 99,
            tasks: JSON.stringify([{
              id: "v99", text: "未来版本任务", done: false, priority: "medium", due: "",
              repeat: "none", seriesId: "v99", folderId: "", order: 0, createdAt: null, completedAt: null,
            }]),
            folders: "[]", sort: "auto", theme: "light", futureOnlyField: "keep",
          }));
        });
        await page.reload({ waitUntil: "load" });
        const res = await page.evaluate(() => ({
          broken: localStorage.getItem("vibe-todo-state-broken"),
          future: window.VibeStore.getState().futureSchema === true,
          toast: document.querySelector("#toastText").textContent,
          raw: localStorage.getItem("vibe-todo-state"),
        }));
        check("高版本快照：不生成损坏备份、保持只读提示且不覆写快照原文",
          res.broken === null && res.future === true && !res.toast.includes("损坏") &&
          res.toast.includes("只读") && JSON.parse(res.raw).schemaVersion === 99 &&
          JSON.parse(res.raw).futureOnlyField === "keep", JSON.stringify(res));
      } catch (error) {
        check("场景 6 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 7：降级期有未落盘改动时 beforeunload 原生离开确认；恢复落盘后自动取消 ----------
    {
      const page = await openSeeded([makeTask("u1", "防丢保护任务", 0)]);
      try {
        const res = await page.evaluate(() => {
          function fireBeforeUnload() {
            const ev = new Event("beforeunload", { cancelable: true });
            const ok = window.dispatchEvent(ev);
            return ev.defaultPrevented === true || ok === false;
          }

          const healthyBefore = window.VibeStore.hasUnsavedChanges;
          const healthyPrevented = fireBeforeUnload();

          window.__rawSet = Storage.prototype.setItem;
          window.__rawGet = Storage.prototype.getItem;
          window.__quotaOn = true;
          Storage.prototype.setItem = function (key, value) {
            if (window.__quotaOn && key === "vibe-todo-state") {
              throw new DOMException("quota full", "QuotaExceededError");
            }
            return window.__rawSet.call(this, key, value);
          };

          const input = document.querySelector("#taskInput");
          input.value = "降级期未落盘任务";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

          const degradedAvailable = window.VibeStore.available;
          const degradedUnsaved = window.VibeStore.hasUnsavedChanges;
          const degradedPrevented = fireBeforeUnload();

          window.__quotaOn = false;
          window.dispatchEvent(new Event("focus"));
          const afterAvailable = window.VibeStore.available;
          const afterUnsaved = window.VibeStore.hasUnsavedChanges;
          const afterPrevented = fireBeforeUnload();
          const diskSnap = JSON.parse(window.__rawGet.call(localStorage, "vibe-todo-state"));

          return {
            healthyBefore, healthyPrevented,
            degradedAvailable, degradedUnsaved, degradedPrevented,
            afterAvailable, afterUnsaved, afterPrevented,
            diskTexts: JSON.parse(diskSnap.tasks).map(t => t.text),
          };
        });
        check("存储健康时：hasUnsavedChanges 为 false，beforeunload 不拦截正常离开",
          res.healthyBefore === false && res.healthyPrevented === false, JSON.stringify(res));
        check("降级且有未落盘改动时：hasUnsavedChanges 为 true，beforeunload 阻止直接离开",
          res.degradedAvailable === false && res.degradedUnsaved === true && res.degradedPrevented === true,
          JSON.stringify(res));
        check("重连自动落盘后：hasUnsavedChanges 归 false、beforeunload 不再拦截，降级任务已存盘",
          res.afterAvailable === true && res.afterUnsaved === false && res.afterPrevented === false &&
          JSON.stringify(sortTexts(res.diskTexts)) === JSON.stringify(["防丢保护任务", "降级期未落盘任务"]),
          JSON.stringify(res));
      } catch (error) {
        check("场景 7 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    check("data-safety：所有页面均没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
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
