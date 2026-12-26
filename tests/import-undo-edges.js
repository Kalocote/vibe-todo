const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const HIGH_VERSION_TASKS = JSON.stringify([{
    id: "v99", text: "更新版本里的任务", done: false, priority: "medium", due: "",
    repeat: "none", seriesId: "v99", folderId: "", order: 0,
    createdAt: null, completedAt: null,
}]);

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

  const seed = async () => {
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-tasks", JSON.stringify([
        { id: "e1", text: "原有任务甲", done: false, priority: "medium", due: "",
          repeat: "none", seriesId: "e1", folderId: "f1", order: 0,
          createdAt: null, completedAt: null },
      ]));
      localStorage.setItem("vibe-todo-folders", JSON.stringify([{ id: "f1", name: "旧文件夹" }]));
      localStorage.setItem("vibe-todo-sort", "manual");
      localStorage.setItem("vibe-theme", "light");
    });
    await page.reload({ waitUntil: "load" });
  };
  await seed();

  const startImport = () => page.evaluate(() => {
    const payload = {
      format: "vibe-portfolio", version: 2,
      folders: [{ id: "f2", name: "新文件夹" }],
      tasks: [{ text: "导入任务", done: false, priority: "medium", folderId: "f2" }],
    };
    window.importTasks(new File([JSON.stringify(payload)], "import.json", { type: "application/json" }));
  });

  // 替换导入后撤销：任务与文件夹一起恢复
  await startImport();
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  await page.click('#modalChoices input[value="replace"]');
  await page.click("#modalOk");
  await page.waitForFunction(() =>
    document.querySelector("#toastText").textContent.includes("已导入"), { timeout: 5000 });
  const replaced = await page.evaluate(() => ({
    tasks: window.VibeTestState.tasks().map(t => t.text),
    folders: window.VibeTestState.folders().map(f => f.name),
  }));
  check("替换导入同时更新任务和文件夹",
    replaced.tasks.join(",") === "导入任务" && replaced.folders.join(",") === "新文件夹",
    JSON.stringify(replaced));

  await page.evaluate(() => {
    const action = document.querySelector("#toastAction");
    if (!action.hidden) action.click();
  });
  const restored = await page.evaluate(() => ({
    tasks: window.VibeTestState.tasks().map(t => t.text),
    folders: window.VibeTestState.folders().map(f => f.name),
    undoHidden: document.querySelector("#toastAction").hidden,
  }));
  check("撤销导入把任务和文件夹一起还原",
    restored.tasks.join(",") === "原有任务甲" &&
    restored.folders.join(",") === "旧文件夹" && restored.undoHidden,
    JSON.stringify(restored));

  // 导入弹窗打开期间，另一个标签页改了数据；取消导入不该回退对方改动
  await startImport();
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  const syncedBeforeCancel = await page.evaluate(() => {
    const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
    const list = JSON.parse(snap.tasks);
    list.push({
      id: "other1", text: "别的标签页新增", done: false, priority: "medium", due: "",
      repeat: "none", seriesId: "other1", folderId: "f1", order: 1,
      createdAt: null, completedAt: null,
    });
    snap.tasks = JSON.stringify(list);
    const next = JSON.stringify(snap);
    localStorage.setItem("vibe-todo-state", next);
    window.dispatchEvent(new StorageEvent("storage", {
      key: "vibe-todo-state", newValue: next, storageArea: localStorage,
    }));
    return new Promise(resolve => setTimeout(() => resolve({
      modalOpen: !document.querySelector("#modal").hidden,
      texts: window.VibeTestState.tasks().map(t => t.text),
    }), 60));
  });
  await page.click("#modalCancel");
  await page.waitForFunction(() => document.querySelector("#modal").hidden, { timeout: 5000 });
  const afterCancel = await page.evaluate(() => ({
    texts: window.VibeTestState.tasks().map(t => t.text),
    rows: [...document.querySelectorAll("#taskList .text")].map(el => el.textContent),
  }));
  check("导入弹窗期间后台同步，取消后不回退对方改动",
    syncedBeforeCancel.modalOpen &&
    afterCancel.texts.includes("别的标签页新增") &&
    !afterCancel.texts.includes("导入任务") &&
    afterCancel.rows.includes("别的标签页新增"),
    JSON.stringify({ syncedBeforeCancel, afterCancel }));

  // 已有撤销待处理时，本地快照升到高版本：点撤销必须拒绝并提示只读
  await page.evaluate(() => {
    document.querySelector('#taskList li[data-id="e1"] .task-action.delete').click();
  });
  await page.waitForFunction(() => !document.querySelector("#toastAction").hidden, { timeout: 5000 });
  const guardedUndo = await page.evaluate(tasks => {
    localStorage.setItem("vibe-todo-state", JSON.stringify({
      schemaVersion: 99, tasks, folders: "[]", sort: "manual", theme: "light",
    }));
    // 存储层读到高版本快照，但同步事件尚未处理，撤销按钮还在倒计时
    window.VibeStore.reloadState();
    document.querySelector("#toastAction").click();
    return {
      toast: document.querySelector("#toastText").textContent,
      undoHidden: document.querySelector("#toastAction").hidden,
      snapshot: localStorage.getItem("vibe-todo-state"),
      rows: document.querySelectorAll("#taskList li[data-id]").length,
    };
  }, HIGH_VERSION_TASKS);
  check("高版本快照下点撤销：拒绝覆写、清掉撤销并提示只读",
    guardedUndo.undoHidden && guardedUndo.toast.includes("更新版本") &&
    guardedUndo.rows === 0 && JSON.parse(guardedUndo.snapshot).schemaVersion === 99 &&
    JSON.parse(guardedUndo.snapshot).tasks === HIGH_VERSION_TASKS,
    JSON.stringify(guardedUndo));

  // 高版本快照下直接点导入：明确告知只读，不弹导入方式选择框
  await page.evaluate(tasks => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-state", JSON.stringify({
      schemaVersion: 99, tasks, folders: "[]", sort: "manual", theme: "light",
    }));
  }, HIGH_VERSION_TASKS);
  await page.reload({ waitUntil: "load" });
  await startImport();
  const readOnlyImport = await page.evaluate(() => new Promise(resolve => setTimeout(() => resolve({
    title: document.querySelector("#modalTitle").textContent,
    message: document.querySelector("#modalMessage").textContent,
    choicesHidden: document.querySelector("#modalChoices").hidden,
    snapshot: localStorage.getItem("vibe-todo-state"),
  }), 80)));
  check("高版本快照下导入：直接提示只读、不打开导入方式选择",
    readOnlyImport.title.includes("只读") &&
    readOnlyImport.message.includes("更新版本") &&
    readOnlyImport.choicesHidden &&
    JSON.parse(readOnlyImport.snapshot).schemaVersion === 99 &&
    JSON.parse(readOnlyImport.snapshot).tasks === HIGH_VERSION_TASKS,
    JSON.stringify(readOnlyImport));

  check("import-undo-edges：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
