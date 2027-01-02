const fs = require("fs");
const path = require("path");

// 截图默认走软件光栅，规避 Skia GPU 异步光栅导致的抗锯齿色阶抖动；外部环境变量可覆盖
if (!process.env.PUPPETEER_ARGS) process.env.PUPPETEER_ARGS = "--disable-gpu";

const helpers = require("./helpers.js");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "测试下载", "待办预览");
fs.mkdirSync(OUT, { recursive: true });


const date = offset => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// 等字体加载、合成器帧与光栅缓存稳定：连续两帧字节一致才落盘，避免首帧预热导致哈希漂移
async function stableShot(page, filePath, options) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(() => document.fonts ? document.fonts.ready.then(() => {}) : Promise.resolve());
  let prev = Buffer.from(await page.screenshot(Object.assign({ path: filePath, animations: "disabled" }, options)));
  for (let attempt = 0; attempt < 8; attempt++) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await new Promise(r => setTimeout(r, 120));
    const current = Buffer.from(await page.screenshot(Object.assign({ path: filePath, animations: "disabled" }, options)));
    if (current.length === prev.length && current.equals(prev)) return;
    prev = current;
  }
  throw new Error(`截图帧未稳定：${path.basename(filePath)}`);
}

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  try {
    const page = await browser.newPage();
    // 关掉 Chrome 的滚动位置自动恢复：避免 reload 时按尚未排完的页面高度钳制 scrollY，导致跨次截图偏移不一致
    await page.evaluateOnNewDocument(() => {
      if ("scrollRestoration" in window.history) window.history.scrollRestoration = "manual";
    });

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
    await stableShot(page, path.join(OUT, "todo-mobile.png"));

    // 390：打开「⋯」菜单
    await page.evaluate(() => {
      document.querySelector('#taskList li[data-id="3"] .task-more').click();
    });
    await stableShot(page, path.join(OUT, "todo-mobile-menu.png"));

    // 320：窄屏正文
    await page.setViewport({ width: 320, height: 800, deviceScaleFactor: 2, isMobile: true });
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => { document.body.dataset.tab = "tasks"; });
    await stableShot(page, path.join(OUT, "todo-mobile-320.png"));

    // 1200x300：极矮视口，整页可滚动
    await page.setViewport({ width: 1200, height: 300, deviceScaleFactor: 2 });
    await page.reload({ waitUntil: "load" });
    await stableShot(page, path.join(OUT, "todo-short.png"), { fullPage: true });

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
    await stableShot(page, path.join(OUT, "todo-import-modal.png"));

    // 深色首屏：确认主题脚本提前后没有改变页面外观
    await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 2 });
    await page.evaluate(() => localStorage.setItem("vibe-theme", "dark"));
    await page.reload({ waitUntil: "load" });
    await stableShot(page, path.join(OUT, "todo-dark.png"));

    console.log("预览截图完成");
  } finally {
    await helpers.closeBrowser(browser);
    server.close();
  }
})().catch(err => { console.error(err); process.exit(1); });
