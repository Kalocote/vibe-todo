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
    const make = (id, text, priority, order) => ({
      id, text, done: false, priority, due: "", repeat: "none",
      seriesId: id, folderId: "", order,
    });
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      make("a", "任务甲", "low", 0),
      make("b", "任务乙", "high", 1),
      make("c", "任务丙", "medium", 2),
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const uiIds = () => page.evaluate(() =>
    [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id));
  const storedOrders = () => page.evaluate(() =>
    Object.fromEntries(JSON.parse(localStorage.getItem("vibe-todo-tasks")).map(t => [t.id, t.order])));

  // 手动把 a 拖到最后，数组存放顺序仍是 a,b,c，只有 order 变成 b,c,a
  await page.evaluate(() => window.reorderTask("a", "c", true));
  const before = await uiIds();
  const beforeOrders = await storedOrders();
  check("前置：手动拖到末尾后界面顺序为 b,c,a",
    before.join(",") === "b,c,a", JSON.stringify(before));

  await page.evaluate(() => {
    const payload = {
      format: "vibe-portfolio", version: 2, folders: [],
      tasks: [{ text: "新导入任务", done: false, priority: "medium" }],
    };
    window.importTasks(new File([JSON.stringify(payload)], "import.json", { type: "application/json" }));
  });
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  const defaultMode = await page.$eval('#modalChoices input[value="merge"]', el => el.checked);
  check("前置：导入默认仍是合并", defaultMode, String(defaultMode));
  await page.click("#modalOk");
  await page.waitForFunction(() =>
    document.querySelector("#toastText").textContent.includes("已合并导入"), { timeout: 5000 });

  const after = await uiIds();
  const afterOrders = await storedOrders();
  const importedId = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("vibe-todo-tasks")).find(t => t.text === "新导入任务").id);
  check("合并导入后保留原有手动顺序，新任务追加在末尾",
    after.join(",") === `b,c,a,${importedId}`, JSON.stringify(after));
  check("合并导入不重写原有任务的 order",
    afterOrders.a === beforeOrders.a && afterOrders.b === beforeOrders.b && afterOrders.c === beforeOrders.c,
    JSON.stringify({ before: beforeOrders, after: afterOrders }));
  check("合并导入的新任务 order 大于原有最大 order",
    Number.isFinite(afterOrders[importedId]) && afterOrders[importedId] > afterOrders.a,
    JSON.stringify(afterOrders));

  const undoButton = await page.$("#toastAction:not([hidden])");
  if (undoButton) await undoButton.click();
  const undone = await uiIds();
  const undoneOrders = await storedOrders();
  check("撤销合并导入后顺序与 order 完整恢复",
    undone.join(",") === "b,c,a" &&
    undoneOrders.a === beforeOrders.a && undoneOrders.b === beforeOrders.b && undoneOrders.c === beforeOrders.c,
    JSON.stringify({ undone, orders: undoneOrders }));

  check("phase25：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
