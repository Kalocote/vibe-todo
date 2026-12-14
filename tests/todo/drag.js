const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(ROOT, urlPath === "/" ? "todo.html" : urlPath);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end("not found"); return; }
    const type = file.endsWith(".html") ? "text/html; charset=utf-8"
      : file.endsWith(".css") ? "text/css; charset=utf-8"
      : "application/javascript; charset=utf-8";
    res.writeHead(200, { "Content-Type": type });
    res.end(data);
  });
});

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    defaultViewport: { width: 1200, height: 900, deviceScaleFactor: 1 },
    args: process.env.PUPPETEER_ARGS ? process.env.PUPPETEER_ARGS.split(/\s+/).filter(Boolean) : [],
  });

  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "t1", text: "第一项", done: false, priority: "medium", due: "2026-12-20", repeat: "none", seriesId: "t1", folderId: "", order: 0 },
      { id: "t2", text: "第二项", done: false, priority: "medium", due: "2026-12-21", repeat: "none", seriesId: "t2", folderId: "", order: 1 },
      { id: "t3", text: "第三项", done: false, priority: "medium", due: "2026-12-22", repeat: "none", seriesId: "t3", folderId: "", order: 2 },
    ]));
    localStorage.setItem("vibe-todo-folders", JSON.stringify([
      { id: "f1", name: "工作" },
    ]));
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const order = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem("vibe-todo-tasks"))
      .slice()
      .sort((a, b) => a.order - b.order)
      .map(t => t.id)
      .join(","));

  // 1. 行可拖动，且有可聚焦手柄
  const structure = await page.evaluate(() => {
    const row = document.querySelector('#taskList li[data-id="t1"]');
    const handle = row && row.querySelector(".drag-handle");
    return {
      draggable: row ? row.draggable : false,
      hasHandle: Boolean(handle),
      handleTag: handle ? handle.tagName : "",
      label: handle ? handle.getAttribute("aria-label") : "",
    };
  });
  check("任务行可拖动", structure.draggable === true, JSON.stringify(structure));
  check("拖拽手柄是带说明的按钮",
    structure.hasHandle && structure.handleTag === "BUTTON" && structure.label.includes("第一项"),
    JSON.stringify(structure));

  // 2. dragstart 记录状态并标记行
  const started = await page.evaluate(() => {
    const row = document.querySelector('#taskList li[data-id="t1"]');
    const dt = new DataTransfer();
    row.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
    return {
      draggedTaskId,
      dragging: row.classList.contains("dragging"),
      payload: dt.getData("text/plain"),
      effect: dt.effectAllowed,
    };
  });
  check("dragstart 记住任务并标记拖拽中",
    started.draggedTaskId === "t1" && started.dragging, JSON.stringify(started));
  check("dragstart 写入 text/plain 兼容 Firefox", started.payload === "t1", JSON.stringify(started));

  // 3. dragover 在目标下半区显示 drop-after
  const marked = await page.evaluate(() => {
    const target = document.querySelector('#taskList li[data-id="t3"]');
    const rect = target.getBoundingClientRect();
    const dt = new DataTransfer();
    target.dispatchEvent(new DragEvent("dragover", {
      bubbles: true, cancelable: true, dataTransfer: dt, clientY: rect.bottom - 2,
    }));
    return {
      after: target.classList.contains("drop-after"),
      before: target.classList.contains("drop-before"),
    };
  });
  check("拖到目标下半区显示放在后面", marked.after && !marked.before, JSON.stringify(marked));

  // 4. drop 到下半区：t1 移到最后
  await page.evaluate(() => {
    const target = document.querySelector('#taskList li[data-id="t3"]');
    const rect = target.getBoundingClientRect();
    const dt = new DataTransfer();
    target.dispatchEvent(new DragEvent("drop", {
      bubbles: true, cancelable: true, dataTransfer: dt, clientY: rect.bottom - 2,
    }));
  });
  check("拖到目标后面会重排任务", (await order()) === "t2,t3,t1", await order());
  check("第一次拖动自动切换为手动排序", await page.evaluate(() =>
    sortMode === "manual" && document.querySelector("#sortMode").value === "manual" &&
    localStorage.getItem("vibe-todo-sort") === "manual"));
  check("拖动后有切换提示", await page.evaluate(() =>
    !document.querySelector("#toast").hidden &&
    document.querySelector("#toastText").textContent.includes("手动排序")));
  check("drop 后拖拽标记清空", await page.evaluate(() =>
    draggedTaskId === null &&
    document.querySelectorAll("#taskList .drop-before, #taskList .drop-after").length === 0));

  // 5. 手动模式下拖到目标上半区：t1 回到最前
  const draggedAgain = await page.evaluate(() => {
    const row = document.querySelector('#taskList li[data-id="t1"]');
    row.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
    const target = document.querySelector('#taskList li[data-id="t2"]');
    const rect = target.getBoundingClientRect();
    target.dispatchEvent(new DragEvent("dragover", {
      bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientY: rect.top + 2,
    }));
    const before = target.classList.contains("drop-before");
    target.dispatchEvent(new DragEvent("drop", {
      bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientY: rect.top + 2,
    }));
    return before;
  });
  check("拖到目标上半区显示放在前面", draggedAgain === true, String(draggedAgain));
  check("手动模式下继续拖动仍能重排", (await order()) === "t1,t2,t3", await order());

  // 6. 手动模式顺序稳定且 order 是整数
  const manualState = await page.evaluate(() => {
    const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    return {
      orders: tasks.slice().sort((a, b) => a.order - b.order).map(t => t.id + ":" + t.order),
      allInteger: tasks.every(t => Number.isInteger(t.order)),
    };
  });
  check("手动排序后 order 重新编号", manualState.orders.join(",") === "t1:0,t2:1,t3:2",
    manualState.orders.join(","));
  check("手动排序后 order 仍是整数", manualState.allInteger, JSON.stringify(manualState));

  // 7. dragend 收尾
  const ended = await page.evaluate(() => {
    const row = document.querySelector('#taskList li[data-id="t1"]');
    row.classList.add("dragging");
    draggedTaskId = "t1";
    row.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
    return { id: draggedTaskId, dragging: row.classList.contains("dragging") };
  });
  check("dragend 清空拖拽状态和样式", ended.id === null && !ended.dragging, JSON.stringify(ended));

  // 8. 拖到左侧任务列表，任务归入该列表
  const moved = await page.evaluate(() => {
    const row = document.querySelector('#taskList li[data-id="t2"]');
    row.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
    const chip = document.querySelector('.folder-item[data-folder="f1"]');
    const folderRow = chip.closest(".folder-row");
    chip.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
    const highlighted = folderRow.classList.contains("drop-target");
    chip.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
    const task = JSON.parse(localStorage.getItem("vibe-todo-tasks")).find(t => t.id === "t2");
    return {
      highlighted,
      folderId: task ? task.folderId : null,
      toast: document.querySelector("#toastText").textContent,
      marked: folderRow.classList.contains("drop-target"),
    };
  });
  check("拖到任务列表上会高亮目标", moved.highlighted === true, JSON.stringify(moved));
  check("拖到任务列表后任务归类", moved.folderId === "f1", JSON.stringify(moved));
  check("归类后提示移动结果并清除高亮",
    moved.toast.includes("已移动到") && moved.marked === false, JSON.stringify(moved));

  // 9. 键盘上下移动
  await page.focus('#taskList li[data-id="t1"] .drag-handle');
  const beforeKeyboard = await order();
  const beforeIndex = beforeKeyboard.split(",").indexOf("t1");
  await page.keyboard.press("ArrowDown");
  const afterDown = await page.evaluate(() => ({
    order: JSON.parse(localStorage.getItem("vibe-todo-tasks"))
      .slice().sort((a, b) => a.order - b.order).map(t => t.id).join(","),
    active: document.activeElement && document.activeElement.className,
    id: document.activeElement && document.activeElement.closest("li")?.dataset.id,
  }));
  const downIds = afterDown.order.split(",");
  check("聚焦手柄按向下键会下移",
    downIds.indexOf("t1") === beforeIndex + 1,
    `${beforeKeyboard} → ${afterDown.order}`);
  check("键盘移动后焦点留在该任务手柄上",
    afterDown.active === "drag-handle" && afterDown.id === "t1", JSON.stringify(afterDown));

  await page.keyboard.press("ArrowUp");
  check("聚焦手柄按向上键会移回原位", (await order()) === beforeKeyboard, await order());

  check("拖拽：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
