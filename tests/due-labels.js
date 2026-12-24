const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

function dateString(offset) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const short = value => value.slice(5).replace("-", "/");

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });

  const chips = () => page.evaluate(() =>
    [...document.querySelectorAll("#taskList li[data-id]")].map(li => {
      const chip = li.querySelector(".due-chip");
      return {
        id: li.dataset.id,
        text: chip ? chip.textContent : "",
        cls: chip ? chip.className : "",
        done: li.classList.contains("done"),
      };
    }));

  const yesterday = dateString(-1);
  const today = dateString(0);
  const tomorrow = dateString(1);

  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate((yesterday, today, tomorrow) => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "over", text: "逾期未完成", done: false, priority: "medium", due: yesterday, repeat: "none", seriesId: "over", folderId: "", order: 0 },
      { id: "now", text: "今天到期", done: false, priority: "medium", due: today, repeat: "none", seriesId: "now", folderId: "", order: 1 },
      { id: "later", text: "以后到期", done: false, priority: "medium", due: tomorrow, repeat: "none", seriesId: "later", folderId: "", order: 2 },
      { id: "done", text: "已完成逾期", done: true, priority: "medium", due: yesterday, repeat: "none", seriesId: "done", folderId: "", order: 3 },
    ]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  }, yesterday, today, tomorrow);
  await page.reload({ waitUntil: "load" });

  const initial = await chips();
  const byId = Object.fromEntries(initial.map(item => [item.id, item]));
  check("逾期未完成显示逾期文案和 overdue 标记",
    byId.over.text === `逾期 ${short(yesterday)}` && byId.over.cls.includes("overdue"),
    JSON.stringify(byId.over));
  check("今天到期显示固定文案和 today 标记",
    byId.now.text === "今天到期" && byId.now.cls.includes("today"), JSON.stringify(byId.now));
  check("以后到期显示截止日期且无特殊标记",
    byId.later.text === `截止 ${short(tomorrow)}` && !byId.later.cls.includes("today") && !byId.later.cls.includes("overdue"),
    JSON.stringify(byId.later));
  check("已完成的过期任务只显示截止日期，不再提示逾期",
    byId.done.text === `截止 ${short(yesterday)}` && !byId.done.cls.includes("overdue"),
    JSON.stringify(byId.done));

  await page.evaluate(() => {
    document.querySelector('#taskList li[data-id="now"] input[type="checkbox"]').click();
  });
  const afterDone = Object.fromEntries((await chips()).map(item => [item.id, item]));
  check("勾选完成后到期标签立即从今天到期改为截止日期",
    afterDone.now.text === `截止 ${short(today)}` &&
    !afterDone.now.cls.includes("today") && afterDone.now.done === true,
    JSON.stringify(afterDone.now));

  check("due-labels：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
