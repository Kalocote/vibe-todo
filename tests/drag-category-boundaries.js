const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", JSON.stringify([
      { id: "f1", name: "工作" }, { id: "f2", name: "生活" },
    ]));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "a", text: "任务甲", done: false, priority: "medium", due: "", repeat: "none", seriesId: "a", folderId: "f1", order: 0, createdAt: null, completedAt: null },
      { id: "b", text: "任务乙", done: false, priority: "high", due: "", repeat: "none", seriesId: "b", folderId: "f1", order: 1, createdAt: null, completedAt: null },
      { id: "c", text: "已完成丙", done: true, priority: "high", due: "", repeat: "none", seriesId: "c", folderId: "f1", order: 2, createdAt: null, completedAt: null },
    ]));
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  // 1. 正在查看「未完成」时，被拖的是已完成（不在可见列表里）的任务，不能误切手动排序
  await page.click('.filter[data-filter="active"]');
  const hiddenDrag = await page.evaluate(() => {
    window.reorderTask("c", "a", true);
    const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
    return {
      rawSort: window.VibeStore.getState().sort,
      selectValue: document.querySelector("#sortMode").value,
      orders: Object.fromEntries(JSON.parse(snap.tasks).map(t => [t.id, t.order])),
      toast: document.querySelector("#toastText").textContent,
    };
  });
  check("被拖动任务不在当前筛选视图时不切换手动排序、不改 order",
    hiddenDrag.rawSort === "auto" && hiddenDrag.selectValue === "auto" &&
    hiddenDrag.orders.a === 0 && hiddenDrag.orders.b === 1 && hiddenDrag.orders.c === 2 &&
    !hiddenDrag.toast.includes("已切换为手动排序"),
    JSON.stringify(hiddenDrag));

  const missingTarget = await page.evaluate(() => {
    window.reorderTask("a", "does-not-exist", true);
    return {
      rawSort: window.VibeStore.getState().sort,
      selectValue: document.querySelector("#sortMode").value,
    };
  });
  check("目标落点不存在时不切换手动排序",
    missingTarget.rawSort === "auto" && missingTarget.selectValue === "auto",
    JSON.stringify(missingTarget));

  // 2. 文件夹在拖拽过程中被其他标签页删掉：不能留下孤儿 folderId
  const orphanFolder = await page.evaluate(() => {
    window.moveTaskToFolder("a", "deleted-folder");
    const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
    return {
      folderId: JSON.parse(snap.tasks).find(t => t.id === "a").folderId,
      toast: document.querySelector("#toastText").textContent,
    };
  });
  check("移到已不存在的列表时回退到未分类，不留下孤儿归属",
    orphanFolder.folderId === "" && orphanFolder.toast.includes("已移动到「未分类」"),
    JSON.stringify(orphanFolder));

  // 3. 拖到任务本来所在的列表：不动顺序、不弹重复提示
  const sameFolder = await page.evaluate(() => {
    const before = JSON.parse(localStorage.getItem("vibe-todo-state")).tasks;
    document.querySelector("#toastText").textContent = "";
    window.moveTaskToFolder("b", "f1");
    const after = JSON.parse(localStorage.getItem("vibe-todo-state")).tasks;
    return { unchanged: before === after, toast: document.querySelector("#toastText").textContent };
  });
  check("移到当前所在列表时保持顺序且不弹移动提示",
    sameFolder.unchanged && sameFolder.toast === "",
    JSON.stringify(sameFolder));

  // 4. 跨标签页在页面打开期间把数据升级为更高版本：本页进入只读后所有拖拽/归类/添加都不留幽灵改动
  await page.evaluate(() => {
    const futureTasks = JSON.stringify([{
      id: "v99", text: "新版本任务", done: false, priority: "medium", due: "",
      repeat: "none", seriesId: "v99", folderId: "", order: 0,
      createdAt: null, completedAt: null,
    }]);
    const snap = JSON.stringify({
      schemaVersion: 99, tasks: futureTasks, folders: "[]", sort: "manual", theme: "light",
    });
    localStorage.setItem("vibe-todo-state", snap);
    window.dispatchEvent(new StorageEvent("storage", {
      key: "vibe-todo-state", newValue: snap, storageArea: localStorage,
    }));
    return { hint: document.querySelector("#hint").textContent, toast: document.querySelector("#toastText").textContent };
  });
  await page.evaluate(() => new Promise(r => setTimeout(r, 100)));

  const readOnlyActions = await page.evaluate(async () => {
    // 模拟残留 UI 里还挂着一行旧数据（例如同步尚未完成的瞬间）
    const initialSnap = localStorage.getItem("vibe-todo-state");
    window.reorderTask("a", "b", true);
    const afterReorderToast = document.querySelector("#toastText").textContent;

    const input = document.querySelector("#taskInput");
    input.value = "只读期间尝试添加";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const rowsAfterAdd = document.querySelectorAll("#taskList li[data-id]").length;
    const toastAfterAdd = document.querySelector("#toastText").textContent;

    document.querySelector("#sortMode").value = "manual";
    document.querySelector("#sortMode").dispatchEvent(new Event("change", { bubbles: true }));
    const selectValue = document.querySelector("#sortMode").value;

    return {
      afterReorderToast,
      rowsAfterAdd,
      toastAfterAdd,
      selectValue,
      snapshotUnchanged: localStorage.getItem("vibe-todo-state") === initialSnap,
      schemaVersion: JSON.parse(localStorage.getItem("vibe-todo-state")).schemaVersion,
      hint: document.querySelector("#hint").textContent,
    };
  });
  check("跨标签页同步高版本快照后：添加不留幽灵任务且提示只读",
    readOnlyActions.rowsAfterAdd === 0 && readOnlyActions.toastAfterAdd.includes("只读") &&
    readOnlyActions.snapshotUnchanged && readOnlyActions.schemaVersion === 99,
    JSON.stringify(readOnlyActions));
  check("跨标签页同步高版本快照后：排序不被切成手动、统计区提示只读",
    readOnlyActions.selectValue !== "manual" && readOnlyActions.hint.includes("只读"),
    JSON.stringify(readOnlyActions));

  check("drag-category-boundaries：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
