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
check("todo.html 已取消独立顶栏",
  !/class=["']topbar(?:-inner)?["']/.test(todoHtml));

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

  const headLayout = await page.evaluate(() => {
    const head = document.querySelector(".todo-head");
    const btn = document.querySelector("#themeBtn");
    const layout = document.querySelector(".app-layout");
    const h1 = head.querySelector("h1");
    return {
      inHead: Boolean(btn && head.contains(btn)),
      linkCount: head.querySelectorAll("a").length,
      btnRight: btn.getBoundingClientRect().right,
      btnLeft: btn.getBoundingClientRect().left,
      btnTop: btn.getBoundingClientRect().top,
      layoutRight: layout.getBoundingClientRect().right,
      h1Right: h1.getBoundingClientRect().right,
      h1Top: h1.getBoundingClientRect().top,
    };
  });
  check("todo.html：主题按钮位于主区标题行且无外链",
    headLayout.inHead && headLayout.linkCount === 0, JSON.stringify(headLayout));
  check("todo.html：主题按钮与内容右缘对齐，不与标题重叠",
    Math.abs(headLayout.layoutRight - headLayout.btnRight) <= 2 &&
      headLayout.btnLeft >= headLayout.h1Right && headLayout.btnTop >= headLayout.h1Top,
    JSON.stringify(headLayout));

  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true });
  await page.reload({ waitUntil: "load" });
  const mobileHead = await page.evaluate(() => {
    const btn = document.querySelector("#themeBtn");
    const rect = btn.getBoundingClientRect();
    return {
      visible: getComputedStyle(btn).display !== "none" && rect.width > 0 && rect.height > 0,
      right: rect.right, vw: window.innerWidth,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  check("todo.html：窄屏主题按钮仍可见且不溢出",
    mobileHead.visible && mobileHead.right <= mobileHead.vw && mobileHead.overflowX <= 0,
    JSON.stringify(mobileHead));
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
