const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const logic = require(path.join(ROOT, "todo/logic.js"));
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

function shiftDate(days) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + days);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

// 纯逻辑部分：不依赖浏览器
const match = logic.smartViewMatch;
const doneTask = { done: true, due: shiftDate(-1) };
const overdueTask = { done: false, due: shiftDate(-1) };
const todayTask = { done: false, due: shiftDate(0) };
const weekTask = { done: false, due: shiftDate(3) };
const farTask = { done: false, due: shiftDate(10) };
const noDateTask = { done: false, due: "" };
check("纯逻辑：逾期排除已完成和无日期任务",
  typeof match === "function" && match(overdueTask, "overdue") && !match(doneTask, "overdue") && !match(noDateTask, "overdue"));
check("纯逻辑：今天只包含今天到期且未完成",
  typeof match === "function" && match(todayTask, "today") && !match(overdueTask, "today") && !match(weekTask, "today"));
check("纯逻辑：本周是今天之后 7 天内，不含今天和更远日期",
  typeof match === "function" && match(weekTask, "week") && !match(todayTask, "week") && !match(farTask, "week"));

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
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

  const due = { overdue: shiftDate(-1), today: shiftDate(0), week: shiftDate(3), far: shiftDate(10) };
  await page.evaluate(d => {
    localStorage.clear();
    const make = (id, text, dueDate, done) => ({
      id, text, done, priority: "medium", due: dueDate, repeat: "none",
      seriesId: id, folderId: "", order: 0,
    });
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      make("overdue", "逾期任务", d.overdue, false),
      make("today", "今天任务", d.today, false),
      make("week", "本周任务", d.week, false),
      make("far", "远期任务", d.far, false),
      make("nodate", "无日期任务", "", false),
      make("done", "已完成逾期任务", d.overdue, true),
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  }, due);
  await page.reload({ waitUntil: "load" });

  async function clickSmart(view) {
    const found = await page.$(`.filter[data-smart="${view}"]`);
    if (!found) return { rows: [], activeSmart: [], activeStatus: [], counts: {} };
    await found.click();
    return page.evaluate(() => ({
      rows: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id),
      activeSmart: [...document.querySelectorAll(".filter[data-smart]")]
        .filter(b => b.classList.contains("active")).map(b => b.dataset.smart),
      activeStatus: [...document.querySelectorAll(".filter[data-filter]")]
        .filter(b => b.classList.contains("active")).map(b => b.dataset.filter),
      counts: Object.fromEntries([...document.querySelectorAll("[data-smart-count]")]
        .map(el => [el.dataset.smartCount, el.textContent])),
    }));
  }

  const overdue = await clickSmart("overdue");
  check("逾期视图只显示逾期且未完成的任务",
    overdue.rows.join(",") === "overdue", JSON.stringify(overdue.rows));
  check("逾期视图与状态筛选互斥",
    overdue.activeSmart.join(",") === "overdue" && overdue.activeStatus.length === 0,
    JSON.stringify({ smart: overdue.activeSmart, status: overdue.activeStatus }));
  check("逾期视图计数为 1", overdue.counts.overdue === "1", JSON.stringify(overdue.counts));

  const today = await clickSmart("today");
  check("今天视图只显示今天到期任务",
    today.rows.join(",") === "today", JSON.stringify(today.rows));

  const week = await clickSmart("week");
  check("本周视图只显示 7 天内任务，不含今天和更远日期",
    week.rows.join(",") === "week", JSON.stringify(week.rows));
  check("智能视图计数互不影响",
    week.counts.today === "1" && week.counts.week === "1" && week.counts.overdue === "1",
    JSON.stringify(week.counts));

  const toggledButton = await page.$('.filter[data-smart="week"]');
  if (toggledButton) await toggledButton.click();
  const toggled = await page.evaluate(() => ({
    rows: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id).length,
    activeSmart: document.querySelectorAll(".filter[data-smart].active").length,
  }));
  check("再次点击当前智能视图可返回全部", toggled.rows === 6 && toggled.activeSmart === 0,
    JSON.stringify(toggled));

  await page.click('.filter[data-filter="active"]');
  const fromStatus = await clickSmart("overdue");
  check("从状态筛选切到智能视图时状态高亮被清掉",
    fromStatus.activeStatus.length === 0 && fromStatus.rows.join(",") === "overdue",
    JSON.stringify(fromStatus));

  check("智能视图：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
