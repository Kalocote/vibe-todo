const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const pages = ["home.html", "intro.html", "report.html"];

function readHtml(file) {
  const full = path.join(ROOT, file);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "";
}

// ---------- 25. 其他页面也要深色首屏不闪白 ----------
// 静态检查：主题脚本必须在 <head> 里，并且排在样式表前面。
// 浏览器按文档顺序解析，脚本在样式前执行，深色类才会先于浅色样式生效。
for (const file of pages) {
  const html = readHtml(file);
  const headEnd = html.indexOf("</head>");
  const head = html.slice(0, headEnd);
  const scriptIndex = head.indexOf('src="theme.js"');
  const cssIndex = head.indexOf('rel="stylesheet"');

  check(`${file}：theme.js 在 <head> 里`, scriptIndex !== -1,
    head.replace(/\s+/g, " ").slice(0, 200));
  check(`${file}：theme.js 排在样式之前`,
    scriptIndex !== -1 && cssIndex !== -1 && scriptIndex < cssIndex,
    `script=${scriptIndex} css=${cssIndex}`);
}

const indexHtml = readHtml("index.html");
const redirectsHome = /http-equiv=["']refresh["'][^>]*url=home\.html/i.test(indexHtml) ||
  /location\.(?:replace|href)\s*=\s*["']home\.html["']/.test(indexHtml);
check("index.html 跳回导航首页 home.html", redirectsHome,
  indexHtml.replace(/\s+/g, " ").slice(0, 200));

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split("?")[0]);
  // 真实 Pages 根路径读的是 index.html，不能再映射成 home.html 掩盖差异
  const file = path.join(ROOT, urlPath === "/" ? "index.html" : urlPath);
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

  for (const file of pages) {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));

    await page.goto(`http://127.0.0.1:${port}/${file}`, { waitUntil: "load" });
    await page.evaluate(() => localStorage.setItem("vibe-theme", "dark"));
    // 用 load 等样式表真正到位；domcontentloaded 下偶发拿不到 color-scheme，造成全量测试抖动
    await page.reload({ waitUntil: "load" });

    const firstPaint = await page.evaluate(() => ({
      htmlDark: document.documentElement.classList.contains("dark"),
      bodyDark: document.body.classList.contains("dark"),
      button: document.querySelector("#themeBtn") ? document.querySelector("#themeBtn").textContent : "",
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      stored: localStorage.getItem("vibe-theme"),
    }));
    check(`${file}：深色首屏同时挂到 <html> 和 <body>`,
      firstPaint.htmlDark === true && firstPaint.bodyDark === true, JSON.stringify(firstPaint));
    check(`${file}：深色首屏按钮文案是浅色`, firstPaint.button === "浅色", firstPaint.button);
    check(`${file}：深色首屏原生控件也是深色`, firstPaint.colorScheme === "dark", firstPaint.colorScheme);

    const themeBtn = await page.$("#themeBtn");
    if (themeBtn) await themeBtn.click();
    const toggled = await page.evaluate(() => ({
      htmlDark: document.documentElement.classList.contains("dark"),
      bodyDark: document.body.classList.contains("dark"),
      button: document.querySelector("#themeBtn") ? document.querySelector("#themeBtn").textContent : "",
      stored: localStorage.getItem("vibe-theme"),
    }));
    check(`${file}：按钮能切回浅色并保存`,
      !toggled.htmlDark && !toggled.bodyDark && toggled.button === "深色" && toggled.stored === "light",
      JSON.stringify(toggled));

    if (file === "intro.html") {
      const bgBtn = await page.$("#bgBtn");
      if (bgBtn) await bgBtn.click();
      const synced = await page.evaluate(() => ({
        htmlDark: document.documentElement.classList.contains("dark"),
        stored: localStorage.getItem("vibe-theme"),
        button: document.querySelector("#themeBtn") ? document.querySelector("#themeBtn").textContent : "",
      }));
      check("intro.html：切换背景按钮仍和顶栏主题同步",
        synced.htmlDark === true && synced.stored === "dark" && synced.button === "浅色",
        JSON.stringify(synced));
    }

    check(`${file}：切换主题没有未捕获 JS 错误`, pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // 三个页面共用同一份本地设置：换页面后主题仍然生效
  const nextPage = await browser.newPage();
  await nextPage.goto(`http://127.0.0.1:${port}/report.html`, { waitUntil: "load" });
  await nextPage.evaluate(() => localStorage.setItem("vibe-theme", "dark"));
  await nextPage.reload({ waitUntil: "load" });
  const shared = await nextPage.evaluate(() => ({
    htmlDark: document.documentElement.classList.contains("dark"),
    saved: localStorage.getItem("vibe-theme"),
  }));
  check("主题设置跨页面生效", shared.htmlDark === true && shared.saved === "dark", JSON.stringify(shared));
  await nextPage.close();

  // 站点根路径：真实 Pages 会读 index.html，最终应落到导航首页
  const rootPage = await browser.newPage();
  await rootPage.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  try {
    await rootPage.waitForFunction(() => location.pathname.endsWith("/home.html"), { timeout: 5000 });
  } catch (error) {
    // 让下面的断言输出实际落点
  }
  const rootState = await rootPage.evaluate(() => ({
    path: location.pathname,
    title: document.title,
    hasTodoLink: [...document.querySelectorAll("a")].some(a => a.getAttribute("href") === "todo.html"),
    hasIntroLink: [...document.querySelectorAll("a")].some(a => a.getAttribute("href") === "intro.html"),
  }));
  check("根路径跳到 home.html 并展示作品导航",
    rootState.path === "/home.html" && rootState.title === "我的小作品" &&
    rootState.hasTodoLink && rootState.hasIntroLink,
    JSON.stringify(rootState));
  await rootPage.close();

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
