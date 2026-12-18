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
    args: process.env.PUPPETEER_ARGS ? process.env.PUPPETEER_ARGS.split(/\s+/).filter(Boolean) : [],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "d1", text: "待删除任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "d1", folderId: "", order: 0 },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const toastState = () => page.evaluate(() => ({
    hidden: document.querySelector("#toast").hidden,
    actionHidden: document.querySelector("#toastAction").hidden,
    text: document.querySelector("#toastText").textContent,
    hasUndo: undoState !== null,
    timerPending: toastTimer !== null,
  }));

  // 普通提示 → 悬停暂停 → 移出后重新挂上 3 秒隐藏定时器
  await page.evaluate(() => {
    window.showToast("普通提示");
    const toast = document.querySelector("#toast");
    toast.dispatchEvent(new MouseEvent("mouseenter"));
    toast.dispatchEvent(new MouseEvent("mouseleave"));
  });
  const beforeDelete = await toastState();
  check("前置：普通提示移出后挂着隐藏定时器",
    !beforeDelete.hidden && beforeDelete.timerPending && !beforeDelete.hasUndo,
    JSON.stringify(beforeDelete));

  // 立刻触发带撤销的操作：旧的普通提示定时器不能留下来关掉新提示
  await page.evaluate(() => window.deleteTask(window.byId("d1")));
  const justAfter = await toastState();
  check("删除后撤销提示可见，且没有遗留普通提示定时器",
    !justAfter.hidden && !justAfter.actionHidden && justAfter.hasUndo && !justAfter.timerPending,
    JSON.stringify(justAfter));

  await new Promise(r => setTimeout(r, 3400));
  const later = await toastState();
  check("3.4 秒后撤销提示仍在，不会因为旧定时器提前消失",
    !later.hidden && !later.actionHidden && later.hasUndo &&
    later.text.includes("已删除"),
    JSON.stringify(later));

  const undoButton = await page.$("#toastAction:not([hidden])");
  if (undoButton) await undoButton.click();
  const restored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("vibe-todo-tasks")).map(t => t.text));
  check("撤销按钮仍可点击，任务完整恢复",
    Boolean(undoButton) && restored.join(",") === "待删除任务", JSON.stringify(restored));

  check("phase27：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
