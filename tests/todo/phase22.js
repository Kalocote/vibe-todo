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
      { id: "a", text: "任务甲", done: false, priority: "high", due: "", repeat: "none", seriesId: "a", folderId: "", order: 10 },
      { id: "b", text: "任务乙", done: false, priority: "low", due: "", repeat: "none", seriesId: "b", folderId: "", order: 5 },
      { id: "c", text: "已完成丙", done: true, priority: "high", due: "", repeat: "none", seriesId: "c", folderId: "", order: 0 },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  // 只看未完成任务，已完成的任务 c 是无效落点
  await page.click('.filter[data-filter="active"]');
  const before = await page.evaluate(() => ({
    select: document.querySelector("#sortMode").value,
    stored: localStorage.getItem("vibe-todo-sort"),
  }));
  check("前置：排序模式为自动", before.select === "auto" && before.stored === "auto",
    JSON.stringify(before));

  await page.evaluate(() => window.reorderTask("a", "c", false));

  const afterInvalid = await page.evaluate(() => {
    // 用页面自己的保存函数暴露内存状态，检查内存和界面/存储是否一致
    window.saveSortMode();
    return {
      select: document.querySelector("#sortMode").value,
      stored: localStorage.getItem("vibe-todo-sort"),
    };
  });
  check("无效拖拽后：排序模式仍为自动，界面/存储与内存一致",
    afterInvalid.select === "auto" && afterInvalid.stored === "auto",
    JSON.stringify(afterInvalid));

  // 无效拖拽不应提前把当前可见顺序冻结进任务 order
  await page.type("#taskInput", "新任务");
  await page.keyboard.press("Enter");
  const orders = await page.evaluate(() => {
    const map = Object.fromEntries(
      JSON.parse(localStorage.getItem("vibe-todo-tasks")).map(t => [t.id, t.order]));
    return { a: map.a, b: map.b, c: map.c };
  });
  check("无效拖拽后：原有任务 order 未被冻结修改",
    orders.a === 10 && orders.b === 5 && orders.c === 0, JSON.stringify(orders));

  check("phase22：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
