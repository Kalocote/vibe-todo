const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const OUT = path.join(ROOT, "测试下载", "待办预览");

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

const date = offset => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: process.env.PUPPETEER_ARGS ? process.env.PUPPETEER_ARGS.split(/\s+/).filter(Boolean) : [],
  });
  const page = await browser.newPage();

  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(payload => {
    localStorage.setItem("vibe-todo-tasks", JSON.stringify(payload.tasks));
    localStorage.setItem("vibe-todo-folders", JSON.stringify(payload.folders));
    localStorage.setItem("vibe-theme", "light");
    localStorage.setItem("vibe-todo-sort", "manual");
  }, {
    folders: [
      { id: "f-work", name: "工作" },
      { id: "f-life", name: "生活" },
    ],
    tasks: [
      { id: "1", text: "交季度报告", done: false, priority: "high", due: date(-1), folderId: "f-work", repeat: "none", seriesId: "1", order: 0 },
      { id: "2", text: "给妈妈打电话", done: false, priority: "medium", due: date(0), folderId: "f-life", repeat: "weekly", seriesId: "2", order: 1 },
      { id: "3", text: "整理下载文件夹", done: false, priority: "low", due: "", folderId: "", repeat: "none", seriesId: "3", order: 2 },
      { id: "4", text: "看完设计系统文档", done: false, priority: "high", due: date(3), folderId: "f-work", repeat: "none", seriesId: "4", order: 3 },
      { id: "5", text: "买牛奶", done: true, priority: "medium", due: "", folderId: "f-life", repeat: "none", seriesId: "5", order: 4 },
    ],
  });

  // 390：普通任务页
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => { document.body.dataset.tab = "tasks"; });
  await page.screenshot({ path: path.join(OUT, "todo-mobile.png") });

  // 390：打开「⋯」菜单
  await page.evaluate(() => {
    document.querySelector('#taskList li[data-id="3"] .task-more').click();
  });
  await new Promise(r => setTimeout(r, 100));
  await page.screenshot({ path: path.join(OUT, "todo-mobile-menu.png") });

  // 320：窄屏正文
  await page.setViewport({ width: 320, height: 800, deviceScaleFactor: 2, isMobile: true });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => { document.body.dataset.tab = "tasks"; });
  await page.screenshot({ path: path.join(OUT, "todo-mobile-320.png") });

  // 1200x300：极矮视口，整页可滚动
  await page.setViewport({ width: 1200, height: 300, deviceScaleFactor: 2 });
  await page.reload({ waitUntil: "load" });
  await page.screenshot({ path: path.join(OUT, "todo-short.png"), fullPage: true });

  // 导入弹窗：默认合并 + 替换警示的视觉基准
  await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 2 });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => {
    const payload = {
      format: "vibe-portfolio", version: 2, folders: [],
      tasks: [{ text: "示例导入任务", done: false, priority: "medium" }],
    };
    window.importTasks(new File([JSON.stringify(payload)], "example.json", { type: "application/json" }));
  });
  await page.waitForFunction(() => !document.querySelector("#modal").hidden);
  await page.screenshot({ path: path.join(OUT, "todo-import-modal.png") });

  // 其他页面的深色首屏：确认主题脚本提前后没有改变页面外观
  await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 2 });
  for (const name of ["home", "intro", "report"]) {
    await page.goto(`http://127.0.0.1:${port}/${name}.html`, { waitUntil: "load" });
    await page.evaluate(() => localStorage.setItem("vibe-theme", "dark"));
    await page.reload({ waitUntil: "load" });
    await page.screenshot({ path: path.join(OUT, `${name}-dark.png`) });
  }

  console.log("phase3 截图完成");
  await browser.close();
  server.close();
})();
