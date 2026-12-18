const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const logic = require(path.join(ROOT, "todo/logic.js"));
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

function formatDate(d) {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function shiftDate(days) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return formatDate(d);
}

// 自然周：周一到周日，不随今天几号漂移
function weekDates() {
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  const daysFromMonday = (now.getDay() + 6) % 7;
  const monday = new Date(now);
  monday.setDate(now.getDate() - daysFromMonday);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  const prevSunday = new Date(monday);
  prevSunday.setDate(monday.getDate() - 1);
  const nextMonday = new Date(monday);
  nextMonday.setDate(monday.getDate() + 7);
  return {
    today: formatDate(now),
    monday: formatDate(monday),
    sunday: formatDate(sunday),
    prevSunday: formatDate(prevSunday),
    nextMonday: formatDate(nextMonday),
  };
}

// 纯逻辑部分：不依赖浏览器
const match = logic.smartViewMatch;
const week = weekDates();
const doneTask = { done: true, due: week.prevSunday };
const overdueTask = { done: false, due: week.prevSunday };
const todayTask = { done: false, due: week.today };
const mondayTask = { done: false, due: week.monday };
const sundayTask = { done: false, due: week.sunday };
const futureTask = { done: false, due: shiftDate(3) };
const farTask = { done: false, due: week.nextMonday };
const noDateTask = { done: false, due: "" };
check("纯逻辑：逾期排除已完成和无日期任务",
  typeof match === "function" && match(overdueTask, "overdue") && !match(doneTask, "overdue") && !match(noDateTask, "overdue"));
check("纯逻辑：今天只包含今天到期且未完成",
  typeof match === "function" && match(todayTask, "today") && !match(overdueTask, "today") && !match(futureTask, "today"));
check("纯逻辑：本周是自然周周一到周日，含今天和本周更早到期",
  typeof match === "function" && match(mondayTask, "week", week.today) &&
  match(todayTask, "week", week.today) && match(sundayTask, "week", week.today) &&
  !match(overdueTask, "week", week.today) && !match(farTask, "week", week.today));
check("纯逻辑：本周排除已完成和无日期任务",
  typeof match === "function" && !match(doneTask, "week", week.today) && !match(noDateTask, "week", week.today));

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

  const due = {
    overdue: week.prevSunday,
    monday: week.monday,
    today: week.today,
    sunday: week.sunday,
    far: week.nextMonday,
  };
  await page.evaluate(d => {
    localStorage.clear();
    const make = (id, text, dueDate, done) => ({
      id, text, done, priority: "medium", due: dueDate, repeat: "none",
      seriesId: id, folderId: "", order: 0,
    });
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      make("overdue", "上周日任务", d.overdue, false),
      make("monday", "本周一任务", d.monday, false),
      make("today", "今天任务", d.today, false),
      make("sunday", "本周日任务", d.sunday, false),
      make("far", "下周一任务", d.far, false),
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

  const overdueIds = ["overdue"];
  if (week.monday !== week.today) overdueIds.push("monday");
  const overdue = await clickSmart("overdue");
  check("逾期视图显示所有逾期且未完成的任务（含本周更早到期）",
    overdue.rows.slice().sort().join(",") === overdueIds.sort().join(","), JSON.stringify(overdue.rows));
  check("逾期视图与状态筛选互斥",
    overdue.activeSmart.join(",") === "overdue" && overdue.activeStatus.length === 0,
    JSON.stringify({ smart: overdue.activeSmart, status: overdue.activeStatus }));
  check("逾期视图计数与实际行数一致",
    overdue.counts.overdue === String(overdueIds.length), JSON.stringify(overdue.counts));

  const todayIds = ["today"];
  if (week.monday === week.today) todayIds.push("monday");
  if (week.sunday === week.today) todayIds.push("sunday");
  const today = await clickSmart("today");
  check("今天视图只显示今天到期任务",
    today.rows.slice().sort().join(",") === todayIds.sort().join(","), JSON.stringify(today.rows));

  const weekView = await clickSmart("week");
  check("本周视图显示周一到周日到期任务，含本周更早和今天，不含上周日与下周一",
    weekView.rows.slice().sort().join(",") === "monday,sunday,today", JSON.stringify(weekView.rows));
  check("智能视图计数互不影响",
    weekView.counts.today === String(todayIds.length) &&
    weekView.counts.week === "3" && weekView.counts.overdue === String(overdueIds.length),
    JSON.stringify(weekView.counts));

  const toggledButton = await page.$('.filter[data-smart="week"]');
  if (toggledButton) await toggledButton.click();
  const toggled = await page.evaluate(() => ({
    rows: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id).length,
    activeSmart: document.querySelectorAll(".filter[data-smart].active").length,
  }));
  check("再次点击当前智能视图可返回全部", toggled.rows === 7 && toggled.activeSmart === 0,
    JSON.stringify(toggled));

  await page.click('.filter[data-filter="active"]');
  const fromStatus = await clickSmart("overdue");
  check("从状态筛选切到智能视图时状态高亮被清掉",
    fromStatus.activeStatus.length === 0 &&
    fromStatus.rows.slice().sort().join(",") === overdueIds.slice().sort().join(","),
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
