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

  const taskState = id => page.evaluate(taskId => {
    const task = JSON.parse(localStorage.getItem("vibe-todo-tasks")).find(t => t.id === taskId);
    return task ? { folderId: task.folderId, order: task.order } : null;
  }, id);
  const rows = () => page.evaluate(() =>
    [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id));

  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", JSON.stringify([
      { id: "f1", name: "工作" },
      { id: "f2", name: "生活" },
    ]));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "t1", text: "要移到未分类", done: false, priority: "medium", due: "", repeat: "none", seriesId: "t1", folderId: "f1", order: 0 },
      { id: "t2", text: "留在工作", done: false, priority: "medium", due: "", repeat: "none", seriesId: "t2", folderId: "f1", order: 1 },
      { id: "t3", text: "本来就未分类", done: false, priority: "medium", due: "", repeat: "none", seriesId: "t3", folderId: "", order: 2 },
    ]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  // 先切到 f1 视角，验证移动后任务从当前视角消失
  await page.click('.folder-item[data-folder="f1"]');
  check("拖动前：f1 视角里有 t1、t2", (await rows()).join(",") === "t1,t2", JSON.stringify(await rows()));

  const moved = await page.evaluate(() => {
    const row = document.querySelector('#taskList li[data-id="t1"]');
    row.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
    const chip = document.querySelector('.folder-item[data-folder=""]');
    const folderRow = chip.closest(".folder-row");
    chip.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
    const highlighted = folderRow.classList.contains("drop-target");
    chip.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
    // 真实浏览器在 drop 后还会派发 dragend，这里补上才能验到收尾状态
    row.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: new DataTransfer() }));
    const currentRow = document.querySelector('#taskList li[data-id="t1"]');
    return {
      highlighted,
      toast: document.querySelector("#toastText").textContent,
      marked: folderRow.classList.contains("drop-target"),
      dragging: currentRow ? currentRow.classList.contains("dragging") : false,
    };
  });

  check("拖到「未分类」行会高亮目标", moved.highlighted === true, JSON.stringify(moved));
  check("拖到「未分类」后提示移动结果并清掉高亮与拖拽标记",
    moved.toast.includes("已移动到「未分类」") && moved.marked === false && moved.dragging === false,
    JSON.stringify(moved));

  const afterMove = await taskState("t1");
  check("拖到「未分类」后任务归属为空字符串",
    afterMove && afterMove.folderId === "", JSON.stringify(afterMove));
  check("移动后 order 仍是整数且紧凑",
    Number.isInteger(afterMove.order) && afterMove.order >= 0, JSON.stringify(afterMove));
  check("当前 f1 视角不再显示已移走的任务",
    (await rows()).join(",") === "t2", JSON.stringify(await rows()));

  await page.click('.folder-item[data-folder=""]');
  // 移动后放到目标列表末尾，所以原来的 t3 在前
  check("切到「未分类」视角能看到刚移入的任务",
    (await rows()).join(",") === "t3,t1", JSON.stringify(await rows()));

  // 「全部任务」是内置视图，不是文件夹落点
  const beforeAllDrop = await taskState("t3");
  const allDrop = await page.evaluate(() => {
    const row = document.querySelector('#taskList li[data-id="t3"]');
    row.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
    const chip = document.querySelector('.folder-item[data-folder="all"]');
    const folderRow = chip.closest(".folder-row");
    chip.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
    chip.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
    return { highlighted: folderRow.classList.contains("drop-target") };
  });
  const afterAllDrop = await taskState("t3");
  check("「全部任务」不是拖放落点，不会误改归属",
    allDrop.highlighted === false &&
    JSON.stringify(beforeAllDrop) === JSON.stringify(afterAllDrop),
    JSON.stringify({ allDrop, beforeAllDrop, afterAllDrop }));

  check("drag-unclassified：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
