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
  const url = `http://127.0.0.1:${port}/todo.html`;
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.goto(url, { waitUntil: "load" });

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
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const uiIds = target => target.evaluate(() =>
    [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id));
  const storedOrders = target => target.evaluate(() =>
    Object.fromEntries(JSON.parse(localStorage.getItem("vibe-todo-tasks")).map(t => [t.id, t.order])));

  const autoRows = await uiIds(page);
  check("前置：自动排序按优先级显示 b,c,a",
    autoRows.join(",") === "b,c,a", JSON.stringify(autoRows));

  // 第二个标签页，用来验证跨页同步也拿到冻结后的顺序
  const other = await browser.newPage();
  await other.goto(url, { waitUntil: "load" });
  check("前置：另一标签页同样是自动排序",
    (await uiIds(other)).join(",") === "b,c,a" &&
    await other.$eval("#sortMode", el => el.value) === "auto",
    JSON.stringify(await uiIds(other)));

  await page.select("#sortMode", "manual");
  const manualRows = await uiIds(page);
  const frozenOrders = await storedOrders(page);
  check("切到手动时界面保持 b,c,a", manualRows.join(",") === "b,c,a", JSON.stringify(manualRows));
  check("切到手动时冻结后的 order 已落盘",
    frozenOrders.b === 0 && frozenOrders.c === 1 && frozenOrders.a === 2,
    JSON.stringify(frozenOrders));

  await page.reload({ waitUntil: "load" });
  const afterReload = await uiIds(page);
  check("刷新后手动顺序仍是 b,c,a",
    afterReload.join(",") === "b,c,a", JSON.stringify(afterReload));
  check("刷新后仍是手动模式",
    await page.$eval("#sortMode", el => el.value) === "manual" &&
    await page.evaluate(() => localStorage.getItem("vibe-todo-sort")) === "manual",
    String(await page.$eval("#sortMode", el => el.value)));

  try {
    await other.waitForFunction(() =>
      document.querySelector("#sortMode").value === "manual" &&
      [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id).join(",") === "b,c,a",
      { timeout: 5000 });
  } catch (error) {
    // 让下面的断言输出实际状态
  }
  const otherRows = await uiIds(other);
  check("另一标签页同步后顺序也是 b,c,a", otherRows.join(",") === "b,c,a", JSON.stringify(otherRows));

  check("phase26：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await other.close();
  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
