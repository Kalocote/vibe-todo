const fs = require("fs");
const path = require("path");
const helpers = require("./helpers.js");

const ROOT = path.resolve(__dirname, "../..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

function readHtml(file) {
  const full = path.join(ROOT, file);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "";
}
function headOf(file) {
  const html = readHtml(file);
  const end = html.indexOf("</head>");
  return end === -1 ? html : html.slice(0, end);
}

// ---------- 独立站入口：index.html 与 todo.html 都要深色首屏不闪白 ----------
for (const file of ["index.html", "todo.html"]) {
  const head = headOf(file);
  const scriptIndex = head.indexOf('src="theme.js"');
  const cssIndex = head.indexOf('rel="stylesheet"');
  check(`${file}：theme.js 在 <head> 里`, scriptIndex !== -1,
    head.replace(/\s+/g, " ").slice(0, 200));
  check(`${file}：theme.js 排在样式之前`,
    scriptIndex !== -1 && cssIndex !== -1 && scriptIndex < cssIndex,
    `script=${scriptIndex} css=${cssIndex}`);
}

const indexHtml = readHtml("index.html");
const redirectsTodo = /http-equiv=["']refresh["'][^>]*url=todo\.html/i.test(indexHtml) ||
  /location\.(?:replace|href)\s*=\s*["']todo\.html["']/.test(indexHtml);
check("index.html 跳到待办清单 todo.html", redirectsTodo,
  indexHtml.replace(/\s+/g, " ").slice(0, 200));
const todoHtml = readHtml("todo.html");
check("todo.html 不含回作品站或 home.html 的链接",
  !/href=["'](?:https:\/\/kalocote\.github\.io\/vibe-portfolio[^"']*|home\.html)/i.test(todoHtml));

(async () => {
  const { server, port } = await helpers.startServer({ rootFile: "index.html" });
  const browser = await helpers.launchBrowser();

  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => localStorage.setItem("vibe-theme", "dark"));
  await page.reload({ waitUntil: "load" });

  const firstPaint = await page.evaluate(() => ({
    htmlDark: document.documentElement.classList.contains("dark"),
    bodyDark: document.body.classList.contains("dark"),
    button: document.querySelector("#themeBtn") ? document.querySelector("#themeBtn").textContent : "",
    colorScheme: getComputedStyle(document.documentElement).colorScheme,
    stored: localStorage.getItem("vibe-theme"),
  }));
  check("todo.html：深色首屏同时挂到 <html> 和 <body>",
    firstPaint.htmlDark === true && firstPaint.bodyDark === true, JSON.stringify(firstPaint));
  check("todo.html：深色首屏按钮文案是浅色", firstPaint.button === "浅色", firstPaint.button);
  check("todo.html：深色首屏原生控件也是深色", firstPaint.colorScheme === "dark", firstPaint.colorScheme);

  await page.click("#themeBtn");
  const toggled = await page.evaluate(() => ({
    htmlDark: document.documentElement.classList.contains("dark"),
    bodyDark: document.body.classList.contains("dark"),
    button: document.querySelector("#themeBtn") ? document.querySelector("#themeBtn").textContent : "",
    stored: localStorage.getItem("vibe-theme"),
  }));
  check("todo.html：按钮能切回浅色并保存",
    !toggled.htmlDark && !toggled.bodyDark && toggled.button === "深色" && toggled.stored === "light",
    JSON.stringify(toggled));
  check("todo.html：切换主题没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  const topbar = await page.evaluate(() => {
    const inner = document.querySelector(".topbar-inner");
    const btn = document.querySelector("#themeBtn");
    return {
      linkCount: inner.querySelectorAll("a").length,
      btnRight: btn.getBoundingClientRect().right,
      innerRight: inner.getBoundingClientRect().right,
    };
  });
  check("todo.html：顶栏没有外链，主题按钮单独靠右",
    topbar.linkCount === 0 && Math.abs((topbar.innerRight - 22) - topbar.btnRight) <= 2,
    JSON.stringify(topbar));
  await page.close();

  // 站点根路径：真实 Pages 会读 index.html，最终应落到 todo.html
  const rootPage = await browser.newPage();
  await rootPage.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  try {
    await rootPage.waitForFunction(() => location.pathname.endsWith("/todo.html"), { timeout: 5000 });
  } catch (error) {
    // 让下面的断言输出实际落点
  }
  const rootState = await rootPage.evaluate(() => ({
    path: location.pathname,
    title: document.title,
    hasTaskInput: Boolean(document.querySelector("#taskInput")),
  }));
  check("根路径跳到 todo.html 并显示待办清单",
    rootState.path === "/todo.html" && rootState.title === "待办清单" && rootState.hasTaskInput,
    JSON.stringify(rootState));
  await rootPage.close();

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
