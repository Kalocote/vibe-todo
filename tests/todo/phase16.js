const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const css = fs.readFileSync(path.join(ROOT, "style.css"), "utf8");

function readBlock(selector) {
  const start = css.indexOf(selector + " {");
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  return "";
}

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

  async function stylesFor(theme) {
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await page.evaluate(value => localStorage.setItem("vibe-theme", value), theme);
    await page.reload({ waitUntil: "load" });
    return page.evaluate(() => {
      const q = s => document.querySelector(s);
      const style = el => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, fg: s.color, padding: s.padding, font: s.fontSize };
      };
      return {
        primary: style(q("#modalOk")),
        secondary: style(q("#modalCancel")),
        active: style(q(".filter.active")),
        idle: style([...document.querySelectorAll(".filter[data-filter]")]
          .find(btn => !btn.classList.contains("active"))),
        toastAction: style(q("#toastAction")),
      };
    });
  }

  const light = await stylesFor("light");
  const dark = await stylesFor("dark");

  check("浅色：撤销按钮跟随当前主题蓝色",
    light.toastAction.fg === light.primary.bg && light.toastAction.fg === "rgb(0, 113, 227)",
    JSON.stringify(light.toastAction));
  check("深色：撤销按钮跟随当前主题蓝色",
    dark.toastAction.fg === dark.primary.bg && dark.toastAction.fg === "rgb(10, 132, 255)",
    JSON.stringify(dark.toastAction));

  check("浅色：激活筛选和主按钮同色",
    light.active.bg === light.primary.bg && light.active.fg === light.primary.fg,
    JSON.stringify(light.active));
  check("深色：激活筛选和主按钮同色",
    dark.active.bg === dark.primary.bg && dark.active.fg === dark.primary.fg,
    JSON.stringify(dark.active));
  check("浅色：未激活筛选和次要按钮同色",
    light.idle.bg === light.secondary.bg && light.idle.fg === light.secondary.fg,
    JSON.stringify(light.idle));
  check("深色：未激活筛选和次要按钮同色",
    dark.idle.bg === dark.secondary.bg && dark.idle.fg === dark.secondary.fg,
    JSON.stringify(dark.idle));

  check("小按钮尺寸在重构后保持不变",
    light.primary.padding === "8px 15px" &&
    light.secondary.padding === "8px 15px" &&
    light.primary.font === "13px",
    JSON.stringify({ primary: light.primary, secondary: light.secondary }));

  // 结构检查：按钮颜色走变量，不再靠重复覆盖补深色模式
  check("按钮基础样式使用颜色变量",
    css.includes("--btn-bg:") && css.includes("--btn-fg:") && css.includes("background: var(--btn-bg)"),
    "基础按钮应有可覆盖的背景/文字变量");
  check("次要按钮使用变量定义浅色和深色", /\.btn-secondary\s*\{[^}]*--btn-bg:/.test(css) &&
    /html\.dark\s+\.btn-secondary\s*\{[^}]*--btn-bg:/.test(css),
    "变体只改变量，不改一堆具体选择器");
  check("激活筛选通过变量保持蓝色", /\.btn-secondary\.filter\.active\s*\{[^}]*--btn-bg:\s*var\(--blue\)/.test(css),
    "用更高特异性覆盖变量，避免深色下被次要按钮盖掉");
  check("不再重复写深色激活筛选覆盖", !css.includes("html.dark .filter.active"),
    "重复覆盖是旧结构留下的补丁");
  check("toast 按钮颜色跟随主题变量",
    readBlock(".toast button").includes("var(--blue)") &&
    !readBlock(".toast button").includes("#0a84ff"),
    "不再写死深色专用蓝色");

  check("按钮重构：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
