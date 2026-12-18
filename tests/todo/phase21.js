const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const appCode = fs.readFileSync(path.join(ROOT, "todo/app.js"), "utf8");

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

  // 1) 计数范围：状态计数应跟随当前文件夹/搜索/优先级范围
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", JSON.stringify([
      { id: "f1", name: "工作" },
      { id: "f2", name: "生活" },
    ]));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "a", text: "工作任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "a", folderId: "f1", order: 0 },
      { id: "b", text: "生活完成", done: true, priority: "medium", due: "", repeat: "none", seriesId: "b", folderId: "f2", order: 1 },
      { id: "c", text: "生活未完", done: false, priority: "medium", due: "", repeat: "none", seriesId: "c", folderId: "f2", order: 2 },
    ]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  await page.click('.folder-item[data-folder="f1"]');
  const scopedCounts = await page.evaluate(() => ({
    all: document.querySelector('[data-count="all"]').textContent,
    active: document.querySelector('[data-count="active"]').textContent,
    done: document.querySelector('[data-count="done"]').textContent,
    list: document.querySelector("#listCount").textContent,
  }));
  check("计数：切到文件夹后状态计数只算该文件夹",
    scopedCounts.all === "1" && scopedCounts.active === "1" && scopedCounts.done === "0",
    JSON.stringify(scopedCounts));
  check("计数：列表总数与范围一致", scopedCounts.list === "共 1 项", scopedCounts.list);

  await page.click('.folder-item[data-folder="all"]');
  const allCounts = await page.evaluate(() => ({
    all: document.querySelector('[data-count="all"]').textContent,
    active: document.querySelector('[data-count="active"]').textContent,
    done: document.querySelector('[data-count="done"]').textContent,
  }));
  check("计数：回到全部后恢复全局计数",
    allCounts.all === "3" && allCounts.active === "2" && allCounts.done === "1",
    JSON.stringify(allCounts));

  // 2) toast 悬停时撤销倒计时也应暂停
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "d1", text: "要删除的任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "d1", folderId: "", order: 0 },
      { id: "d2", text: "保留任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "d2", folderId: "", order: 1 },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => {
    const row = document.querySelector('#taskList li[data-id="d1"]');
    row.classList.add("menu-open");
    row.querySelector(".task-menu-item.delete").click();
  });
  await page.waitForFunction(() => !document.querySelector("#toast").hidden, { timeout: 3000 });
  await page.hover("#toast");
  await new Promise(r => setTimeout(r, 5600)); // 超过默认 5s 撤销时长
  const toastDuringHover = await page.evaluate(() => ({
    hidden: document.querySelector("#toast").hidden,
    action: document.querySelector("#toastAction").hidden,
    text: document.querySelector("#toastText").textContent,
  }));
  check("撤销提示：悬停时不会在 5 秒后自动失效",
    !toastDuringHover.hidden && !toastDuringHover.action,
    JSON.stringify(toastDuringHover));

  await page.evaluate(() => document.querySelector("#toastAction").click());
  const restored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("vibe-todo-tasks")).some(t => t.id === "d1"));
  check("撤销提示：悬停后仍可点击撤销恢复任务", restored, String(restored));

  // 3) 跨标签同步后清掉旧撤销状态
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "s1", text: "同步测试任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "s1", folderId: "", order: 0 },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => {
    const row = document.querySelector('#taskList li[data-id="s1"]');
    row.classList.add("menu-open");
    row.querySelector(".task-menu-item.delete").click();
  });
  await page.waitForFunction(() => !document.querySelector("#toastAction").hidden, { timeout: 3000 });

  // 模拟另一个标签页改了数据
  await page.evaluate(() => {
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "other", text: "别的标签页任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "other", folderId: "", order: 0 },
    ]));
    window.dispatchEvent(new StorageEvent("storage", { key: "vibe-todo-tasks" }));
  });
  await page.waitForFunction(() =>
    document.querySelector("#toastText").textContent.includes("已同步其他标签页的改动"), { timeout: 3000 });

  const afterSync = await page.evaluate(() => ({
    actionHidden: document.querySelector("#toastAction").hidden,
    text: document.querySelector("#toastText").textContent,
    ids: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id),
  }));
  check("同步后：旧撤销按钮被清掉", afterSync.actionHidden, JSON.stringify(afterSync));
  check("同步后：显示的是同步后的数据", afterSync.ids.join(",") === "other", JSON.stringify(afterSync.ids));

  // 旧的 5 秒撤销定时器不应把同步提示提前关掉
  await new Promise(r => setTimeout(r, 5600));
  const syncToastLater = await page.evaluate(() => ({
    hidden: document.querySelector("#toast").hidden,
    text: document.querySelector("#toastText").textContent,
  }));
  check("同步后：旧撤销定时器不会提前隐藏同步提示",
    !syncToastLater.hidden && syncToastLater.text.includes("已同步其他标签页的改动"),
    JSON.stringify(syncToastLater));

  // 4) 常量去重：日期/优先级/重复常量应以 logic.js 为唯一来源
  check("常量去重：app.js 不再重复定义 PRIORITY_LABEL 字面量",
    !appCode.includes("const PRIORITY_LABEL = { high:"), "应引用 TodoLogic 常量");
  check("常量去重：app.js 不再重复定义 DATE_PATTERN 字面量",
    !appCode.includes("const DATE_PATTERN = /^\\d{4}-\\d{2}-\\d{2}$/"), "应引用 TodoLogic 常量");
  check("常量去重：app.js 引用 TodoLogic 常量",
    appCode.includes("window.TodoLogic.PRIORITY_LABEL") &&
    appCode.includes("window.TodoLogic.DATE_PATTERN"),
    "应通过 window.TodoLogic 使用常量");

  check("phase21：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
