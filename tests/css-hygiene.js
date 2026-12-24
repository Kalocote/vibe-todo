const fs = require("fs");
const path = require("path");
const helpers = require("./helpers.js");

const ROOT = path.resolve(__dirname, "..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const css = fs.readFileSync(path.join(ROOT, "style.css"), "utf8");
const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
// 只取选择器部分，避免把声明值里的 #ffffff 当成 id
const selectors = noComments.split("{").map(part => part.slice(part.lastIndexOf("}") + 1)).join("\n");
const tokens = [...new Set([...selectors.matchAll(/[.#]([A-Za-z][\w-]*)/g)].map(m => m[1]))];
const sources = ["index.html", "todo.html", "storage.js", "theme.js",
  "todo/logic.js", "todo/ui.js", "todo/app.js", "pwa.js"]
  .map(f => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n");
const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const unused = tokens.filter(t => !new RegExp(`(?<![\\w-])${escapeRegExp(t)}(?![\\w-])`).test(sources));

check("style.css 没有未被页面或脚本使用的 class/id 选择器",
  unused.length === 0, unused.join(", "));
check("style.css 不含其他页面专属区块",
  !/\.hero\b/.test(css) && !/\.feature\b/.test(css) &&
  !/\.intro-item\b/.test(css) && !/\.data-table\b/.test(css));
check("style.css 保留待办关键样式与移动端 tab 规则",
  /body\.todo-page \.todo-head/.test(css) && /\.app-layout/.test(css) &&
  /\.task-list/.test(css) && /\.add-panel/.test(css) &&
  /body\[data-tab="tasks"\] \.page-head/.test(css) &&
  /body\[data-tab="tasks"\] \.sidebar/.test(css) &&
  /body\[data-tab="folders"\] \.todo-main/.test(css));

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  const styles = await page.evaluate(() => {
    const btn = document.querySelector("#themeBtn");
    const head = document.querySelector(".todo-head");
    const card = document.querySelector(".card");
    const bs = getComputedStyle(btn), hs = getComputedStyle(head), cs = getComputedStyle(card);
    return {
      btnSize: bs.fontSize, btnBorder: bs.borderTopWidth, btnColor: bs.color,
      headDisplay: hs.display, cardBg: cs.backgroundColor,
      blue: getComputedStyle(document.documentElement).getPropertyValue("--blue").trim(),
    };
  });
  check("删除死样式后：标题行 flex 与主题按钮样式仍生效",
    styles.headDisplay === "flex" && styles.btnSize === "14px" && styles.btnBorder === "0px",
    JSON.stringify(styles));
  check("删除死样式后：卡片底色与强调色变量仍正常",
    styles.cardBg !== "rgba(0, 0, 0, 0)" && styles.blue.startsWith("#"),
    JSON.stringify(styles));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
