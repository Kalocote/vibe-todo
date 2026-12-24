const fs = require("fs");
const path = require("path");
const helpers = require("./helpers.js");

const ROOT = path.resolve(__dirname, "..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const pageHtml = fs.readFileSync(path.join(ROOT, "todo.html"), "utf8");
const appPath = path.join(ROOT, "todo/app.js");
const uiPath = path.join(ROOT, "todo/ui.js");
const appCode = fs.existsSync(appPath) ? fs.readFileSync(appPath, "utf8") : "";
const uiCode = fs.existsSync(uiPath) ? fs.readFileSync(uiPath, "utf8") : "";

const scripts = [...pageHtml.matchAll(/<script(?:\s+src="([^"]+)")?[^>]*>/g)]
  .map(m => m[1] || "inline");
const expectedOrder = ["storage.js", "theme.js", "todo/logic.js", "todo/ui.js", "todo/app.js", "pwa.js"];
check("todo.html 加载顺序正确", scripts.join(",") === expectedOrder.join(","),
  scripts.join(","));
check("页面内不再保留大段内联脚本",
  scripts.filter(s => s === "inline").length === 0, scripts.join(","));
check("弹窗与 toast 已抽到 todo/ui.js",
  uiCode.includes("function showToast(") && uiCode.includes("function openModal(") &&
  uiCode.includes("function askChoice(") &&
  !appCode.includes("function showToast(") && !appCode.includes("function openModal("),
  `ui=${uiCode.length} app=${appCode.length}`);
check("app.js 已抽出关键入口",
  appCode.includes("function render()") &&
  appCode.includes("function importTasks(file)") &&
  appCode.includes("function visibleTasks(mode)"),
  `${appCode.length} chars`);


(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "a", text: "拆分后任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "a", folderId: "", order: 0 },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const wiring = await page.evaluate(() => ({
    rows: document.querySelectorAll("#taskList li[data-id]").length,
    hasImport: typeof window.importTasks === "function",
    hasLogic: typeof window.TodoLogic.smartViewMatch === "function",
    smartButtons: document.querySelectorAll(".filter[data-smart]").length,
  }));
  check("拆分后页面仍能读取任务", wiring.rows === 1, JSON.stringify(wiring));
  check("拆分后测试入口仍可用", wiring.hasImport, JSON.stringify(wiring));
  check("拆分后逻辑模块仍挂载", wiring.hasLogic && wiring.smartButtons === 3,
    JSON.stringify(wiring));

  await page.click('.filter[data-smart="overdue"]');
  const smartWorks = await page.evaluate(() =>
    document.querySelectorAll("#taskList li[data-id]").length === 0);
  check("拆分后智能视图仍可用", smartWorks, String(smartWorks));

  check("拆分 app.js：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
