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

function safeParse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const pageErrors = [];
  const url = `http://127.0.0.1:${port}/todo.html`;

  async function openWithSnapshot(snapObj, extraSeed) {
    const page = await browser.newPage();
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: "load" });
    await page.evaluate((snap, extra) => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-state", JSON.stringify(snap));
      localStorage.setItem("vibe-theme", snap.theme || "light");
      for (const key of Object.keys(extra || {})) {
        localStorage.setItem(key, extra[key]);
      }
    }, snapObj, extraSeed || null);
    await page.reload({ waitUntil: "load" });
    return page;
  }

  try {
    // ---------- 场景 1：tasks 字段坏 JSON → 备份原文并自愈写回，再次刷新不再报警 ----------
    {
      const badField = '{"id":"x1","text":"没写完';
      const page = await openWithSnapshot({
        schemaVersion: 2, tasks: badField, folders: "[]", sort: "manual", theme: "light",
      });
      try {
        const first = await page.evaluate(() => {
          const disk = JSON.parse(localStorage.getItem("vibe-todo-state"));
          let parsedTasks = null;
          try { parsedTasks = JSON.parse(disk.tasks); } catch { parsedTasks = null; }
          return {
            toast: document.querySelector("#toastText").textContent,
            toastHidden: document.querySelector("#toast").hidden,
            backup: localStorage.getItem("vibe-todo-tasks-broken"),
            diskTasks: disk.tasks,
            isArray: Array.isArray(parsedTasks) && parsedTasks.length === 0,
          };
        });
        check("tasks 字段损坏：明确提示已备份，原文写入 vibe-todo-tasks-broken，磁盘快照字段自愈为合法数组",
          !first.toastHidden && first.toast.includes("损坏") && first.toast.includes("已备份") &&
          first.backup === badField && first.isArray, JSON.stringify(first));

        await page.reload({ waitUntil: "load" });
        const second = await page.evaluate(() => ({
          toast: document.querySelector("#toastText").textContent,
          backup: localStorage.getItem("vibe-todo-tasks-broken"),
          diskTasks: JSON.parse(localStorage.getItem("vibe-todo-state")).tasks,
        }));
        check("tasks 字段自愈后再次刷新：不再重复报损坏，备份原文保持不动",
          !second.toast.includes("损坏") && second.backup === badField &&
          second.diskTasks !== null && Array.isArray(safeParse(second.diskTasks)), JSON.stringify(second));

        const nonArray = await page.evaluate(() => {
          const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
          snap.tasks = "123";
          localStorage.setItem("vibe-todo-state", JSON.stringify(snap));
          return true;
        });
        await page.reload({ waitUntil: "load" });
        const nonArrAfter = await page.evaluate(() => {
          let diskTasks = null;
          try { diskTasks = JSON.parse(localStorage.getItem("vibe-todo-state")).tasks; } catch { diskTasks = null; }
          return {
            backup: localStorage.getItem("vibe-todo-tasks-broken"),
            diskTasks,
          };
        });
        check("tasks 字段是合法 JSON 但不是数组（如 \"123\"）：同样备份原文并恢复为数组",
          nonArray === true && nonArrAfter.backup === "123" &&
          nonArrAfter.diskTasks !== null && Array.isArray(safeParse(nonArrAfter.diskTasks)),
          JSON.stringify(nonArrAfter));
      } catch (error) {
        check("场景 1 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 2：folders 字段损坏只修 folders，绝不动正常的 tasks ----------
    {
      const badFolder = "[{坏文件夹";
      const goodTasks = [makeTask("k1", "保留的任务甲", 0), makeTask("k2", "保留的任务乙", 1)];
      const page = await openWithSnapshot({
        schemaVersion: 2, tasks: JSON.stringify(goodTasks), folders: badFolder,
        sort: "manual", theme: "light",
      });
      try {
        const res = await page.evaluate(() => {
          function parseSafe(text) {
            try { return JSON.parse(text); } catch { return null; }
          }
          const disk = parseSafe(localStorage.getItem("vibe-todo-state")) || {};
          const foldersVal = parseSafe(disk.folders);
          const tasksVal = parseSafe(disk.tasks);
          return {
            toast: document.querySelector("#toastText").textContent,
            folderBackup: localStorage.getItem("vibe-todo-folders-broken"),
            taskBackup: localStorage.getItem("vibe-todo-tasks-broken"),
            diskFolderArr: Array.isArray(foldersVal) ? foldersVal : null,
            diskTaskTexts: Array.isArray(tasksVal) ? tasksVal.map(t => t && t.text) : null,
            domTexts: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent),
          };
        });
        const expectedTexts = ["保留的任务甲", "保留的任务乙"];
        check("仅 folders 字段损坏时：备份坏字段、自愈 folders 为数组，不产生 tasks 假备份",
          res.folderBackup === badFolder && res.taskBackup === null &&
          Array.isArray(res.diskFolderArr) && res.toast.includes("损坏"), JSON.stringify(res));
        check("仅 folders 字段损坏时：界面与磁盘的正常 tasks 完整保留、不被连带清空或误写",
          res.diskTaskTexts !== null &&
          JSON.stringify(sortTexts(res.domTexts)) === JSON.stringify(sortTexts(expectedTexts)) &&
          JSON.stringify(sortTexts(res.diskTaskTexts)) === JSON.stringify(sortTexts(expectedTexts)),
          JSON.stringify(res));
      } catch (error) {
        check("场景 2 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 3：跨标签收到字段损坏快照 → 即使界面本来就是 0 个任务，也不吞损坏提示 ----------
    {
      const page = await openWithSnapshot({
        schemaVersion: 2, tasks: "[]", folders: "[]", sort: "manual", theme: "light",
      });
      try {
        const badRawField = "{跨标签坏字段";
        const res = await page.evaluate(raw => {
          const snap = { schemaVersion: 2, tasks: raw, folders: "[]", sort: "manual", theme: "light" };
          const rawJson = JSON.stringify(snap);
          localStorage.setItem("vibe-todo-state", rawJson);
          window.dispatchEvent(new StorageEvent("storage", {
            key: "vibe-todo-state", newValue: rawJson, storageArea: localStorage,
          }));
          let diskTasks = null;
          try { diskTasks = JSON.parse(localStorage.getItem("vibe-todo-state")).tasks; } catch { diskTasks = null; }
          let diskTasksIsArr = false;
          try { diskTasksIsArr = Array.isArray(JSON.parse(diskTasks)); } catch { diskTasksIsArr = false; }
          return {
            toast: document.querySelector("#toastText").textContent,
            backup: localStorage.getItem("vibe-todo-tasks-broken"),
            diskTasks,
            diskTasksIsArr,
          };
        }, badRawField);
        check("跨标签字段损坏且当前列表恰好为空：仍明确提示「同步失败」与「损坏」，不静默也不冒充普通同步",
          res.toast.includes("损坏") && res.toast.includes("同步失败") &&
          !res.toast.includes("已同步其他标签页的改动") && res.backup === badRawField &&
          res.diskTasksIsArr === true, JSON.stringify(res));
      } catch (error) {
        check("场景 3 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 4 & 5：字段备份写失败 → 磁盘坏原文不被加任务/改排序洗掉 → 恢复后先补备份再落盘 ----------
    {
      const page = await openWithSnapshot({
        schemaVersion: 2, tasks: JSON.stringify([makeTask("b0", "种子任务", 0)]),
        folders: "[]", sort: "manual", theme: "light",
      });
      try {
        const badFieldRaw = '[{"id":"broken-1","text":"残缺但珍贵的原文';
        const badSnapObj = {
          schemaVersion: 2, tasks: badFieldRaw, folders: "[]", sort: "manual", theme: "light",
        };
        const res = await page.evaluate((snap, badTasks) => {
          const rawGet = Storage.prototype.getItem;
          const rawSet = Storage.prototype.setItem;
          window.__rawGet = rawGet;
          window.__rawSet = rawSet;
          window.__blockFieldBackup = true;
          Storage.prototype.setItem = function (key, value) {
            // 只卡字段备份键，故意放行主快照：验证代码主动守顺序，而不是靠主快照写失败碰巧挡住
            if (window.__blockFieldBackup && key === "vibe-todo-tasks-broken") {
              throw new DOMException("cannot write field backup", "QuotaExceededError");
            }
            return rawSet.call(this, key, value);
          };

          const badDiskBefore = JSON.stringify(snap);
          rawSet.call(localStorage, "vibe-todo-state", badDiskBefore);
          window.dispatchEvent(new StorageEvent("storage", {
            key: "vibe-todo-state", newValue: badDiskBefore, storageArea: localStorage,
          }));
          const afterSyncDisk = rawGet.call(localStorage, "vibe-todo-state");
          const afterSyncToast = document.querySelector("#toastText").textContent;
          const availableAfterSync = window.VibeStore.available;

          // 用户在受损期间新增一个任务，并改一次排序方式（触发 setState 写主快照）
          const input = document.querySelector("#taskInput");
          input.value = "备份受阻期新增任务";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          window.VibeStore.setState({ sort: "auto" });
          const afterEditDisk = rawGet.call(localStorage, "vibe-todo-state");
          const afterEditDom = [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent);
          const unsavedDuring = window.VibeStore.hasUnsavedChanges;

          // 解除备份键拦截并触发窗口聚焦自动重连
          window.__blockFieldBackup = false;
          window.dispatchEvent(new Event("focus"));
          const finalRaw = rawGet.call(localStorage, "vibe-todo-state");
          let finalTasks = [];
          try { finalTasks = JSON.parse(JSON.parse(finalRaw).tasks).map(t => t.text); } catch { finalTasks = []; }
          return {
            badDiskBefore,
            afterSyncDiskUnchanged: afterSyncDisk === badDiskBefore,
            afterSyncToast,
            availableAfterSync,
            afterEditDiskUnchanged: afterEditDisk === badDiskBefore,
            afterEditDom,
            unsavedDuring,
            backupNow: rawGet.call(localStorage, "vibe-todo-tasks-broken"),
            finalAvailable: window.VibeStore.available,
            finalTasks,
            finalDom: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent),
            unsavedAfter: window.VibeStore.hasUnsavedChanges,
            badTasksField: badTasks,
          };
        }, badSnapObj, badFieldRaw);
        check("字段备份写失败时：收到损坏同步后磁盘坏快照原文一字不动，提示「损坏」且「备份失败」",
          res.afterSyncDiskUnchanged === true && res.afterSyncToast.includes("损坏") &&
          res.afterSyncToast.includes("备份失败"), JSON.stringify(res));
        check("字段备份失败期间新增任务或改排序：绝不无备份覆盖磁盘坏原文，界面与未保存标记正常工作",
          res.afterEditDiskUnchanged === true &&
          res.afterEditDom.includes("备份受阻期新增任务") && res.unsavedDuring === true,
          JSON.stringify(res));
        check("字段备份恢复自动重连后：先把坏字段原文补进 -broken，再把界面任务落盘并恢复健康状态",
          res.finalAvailable === true && res.backupNow === badFieldRaw &&
          JSON.stringify(sortTexts(res.finalTasks)) === JSON.stringify(["备份受阻期新增任务"]) &&
          JSON.stringify(sortTexts(res.finalDom)) === JSON.stringify(res.finalTasks) &&
          res.unsavedAfter === false, JSON.stringify(res));
      } catch (error) {
        check("场景 4/5 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 6：坏字段原文已在备份键里（重复出现同一坏内容）→ 幂等视为已备份并正常自愈 ----------
    {
      const badField = "{重复出现的坏字段";
      const page = await openWithSnapshot({
        schemaVersion: 2, tasks: "[]", folders: "[]", sort: "manual", theme: "light",
      }, {
        "vibe-todo-tasks-broken": badField,
      });
      try {
        await page.evaluate(raw => {
          const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
          snap.tasks = raw;
          localStorage.setItem("vibe-todo-state", JSON.stringify(snap));
        }, badField);
        await page.reload({ waitUntil: "load" });
        const res = await page.evaluate(() => {
          let diskTasksIsArr = false;
          try {
            diskTasksIsArr = Array.isArray(JSON.parse(JSON.parse(localStorage.getItem("vibe-todo-state")).tasks));
          } catch { diskTasksIsArr = false; }
          return {
            toast: document.querySelector("#toastText").textContent,
            backup: localStorage.getItem("vibe-todo-tasks-broken"),
            diskTasksIsArr,
          };
        });
        check("备份键已存有相同坏原文时：幂等认可备份成功、正常自愈主快照字段，备份不被改写",
          res.toast.includes("已备份") && res.backup === badField && res.diskTasksIsArr, JSON.stringify(res));
      } catch (error) {
        check("场景 6 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    // ---------- 场景 7：高版本只读快照里 tasks 字段即使像坏字符串也不按损坏备份或覆写 ----------
    {
      const page = await openWithSnapshot({
        schemaVersion: 99, tasks: "{未来版本特殊编码", folders: "[]", sort: "auto", theme: "light",
        extraFuture: "keep-me",
      });
      try {
        const res = await page.evaluate(() => ({
          toast: document.querySelector("#toastText").textContent,
          broken: localStorage.getItem("vibe-todo-tasks-broken"),
          future: window.VibeStore.getState().futureSchema === true,
          rawTasks: JSON.parse(localStorage.getItem("vibe-todo-state")).tasks,
          extra: JSON.parse(localStorage.getItem("vibe-todo-state")).extraFuture,
        }));
        check("高版本只读快照：字段内容不被当作损坏备份或改写，保持只读提示与原始字节",
          res.broken === null && res.future === true && res.toast.includes("只读") &&
          !res.toast.includes("损坏") && res.rawTasks === "{未来版本特殊编码" &&
          res.extra === "keep-me", JSON.stringify(res));
      } catch (error) {
        check("场景 7 执行异常", false, error.message);
      } finally {
        await page.close();
      }
    }

    check("field-recovery：所有页面均没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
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
