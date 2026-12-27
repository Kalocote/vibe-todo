const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

  await page.evaluate(() => {
    const today = window.TodoLogic.todayString();
    const d = new Date(today + "T12:00:00");
    d.setDate(d.getDate() - 1);
    const yesterday = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const bounds = window.TodoLogic.weekBounds(today);
    const weekDay = bounds.monday < today ? bounds.monday : today;
    const task = (id, text, extra) => Object.assign({
      id, text, done: false, priority: "medium", due: "", repeat: "none",
      seriesId: id, folderId: "", order: 0, createdAt: null, completedAt: null,
    }, extra || {});
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", JSON.stringify([{ id: "f1", name: "工作" }]));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      task("s1", "周报整理", { due: today, priority: "high", folderId: "f1", order: 0 }),
      task("s2", "买牛奶", { due: yesterday, order: 1 }),
      task("s3", "本周复盘", { due: weekDay, folderId: "f1", order: 2 }),
      task("s4", "已完成事项", { due: today, done: true, completedAt: Date.now(), order: 3 }),
      task("s5", "无关任务", { order: 4 }),
    ]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const ui = () => page.evaluate(() => ({
    rows: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id),
    count: document.querySelector("#listCount").textContent,
    countLive: document.querySelector("#listCount").getAttribute("aria-live"),
    countRole: document.querySelector("#listCount").getAttribute("role"),
    enterKey: document.querySelector("#searchInput").getAttribute("enterkeyhint"),
    clearHidden: document.querySelector("#searchClear").hidden,
    resetHidden: document.querySelector("#resetFilters").hidden,
    smart: [...document.querySelectorAll(".filter[data-smart]")].map(b => ({
      view: b.dataset.smart,
      pressed: b.getAttribute("aria-pressed"),
      badge: b.querySelector("[data-smart-count]").textContent,
    })),
    status: [...document.querySelectorAll(".filter[data-filter]")].map(b => ({
      view: b.dataset.filter,
      pressed: b.getAttribute("aria-pressed"),
      badge: b.querySelector("[data-count]").textContent,
    })),
    empty: document.querySelector("#taskList .empty")?.textContent || "",
  }));

  const initial = await ui();
  check("结果数量是读屏可感知的状态区",
    initial.countRole === "status" && initial.countLive === "polite" &&
    initial.count === `共 ${initial.rows.length} 项`,
    JSON.stringify({ role: initial.countRole, live: initial.countLive, count: initial.count }));
  check("搜索框为手机键盘声明搜索键",
    initial.enterKey === "search", String(initial.enterKey));

  // 输入关键词后立刻按回车：不等 250ms 防抖就出结果
  const enterApplied = await page.evaluate(() => {
    const input = document.querySelector("#searchInput");
    input.value = "周报";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const before = document.querySelectorAll("#taskList li[data-id]").length;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return {
      before,
      rows: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id),
      count: document.querySelector("#listCount").textContent,
    };
  });
  check("搜索框按回车立即过滤，不必等防抖结束",
    enterApplied.before === 5 && enterApplied.rows.join(",") === "s1" &&
    enterApplied.count === "共 1 项",
    JSON.stringify(enterApplied));

  // 纯空格不该显示清空按钮或触发筛选
  const spaces = await page.evaluate(() => {
    const input = document.querySelector("#searchInput");
    input.value = "   ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return {
      clearHidden: document.querySelector("#searchClear").hidden,
      resetHidden: document.querySelector("#resetFilters").hidden,
      rows: document.querySelectorAll("#taskList li[data-id]").length,
      count: document.querySelector("#listCount").textContent,
    };
  });
  check("纯空格搜索不产生空筛选也不显示清空按钮",
    spaces.clearHidden && spaces.resetHidden && spaces.rows === 5 &&
    spaces.count === "共 5 项",
    JSON.stringify(spaces));

  await page.evaluate(() => document.querySelector("#searchClear").click());

  // 智能视图：按下态与数量徽标都准确，计数不受状态筛选影响
  await page.click('.filter[data-smart="overdue"]');
  const overdue = await ui();
  const expected = await page.evaluate(() => {
    const today = window.TodoLogic.todayString();
    const list = window.VibeTestState.tasks();
    return {
      rows: list.filter(t => window.TodoLogic.smartViewMatch(t, "overdue", today)).map(t => t.id),
      smart: ["today", "week", "overdue"].map(v =>
        list.filter(t => window.TodoLogic.smartViewMatch(t, v, today)).length),
    };
  });
  check("逾期视图高亮、结果与智能徽标一致",
    overdue.rows.join(",") === expected.rows.join(",") &&
    overdue.smart.find(s => s.view === "overdue").pressed === "true" &&
    overdue.smart.every(s => s.pressed === String(s.view === "overdue")) &&
    overdue.status.every(s => s.pressed === "false") &&
    overdue.smart.map(s => Number(s.badge)).join(",") === expected.smart.join(",") &&
    overdue.count === `共 ${expected.rows.length} 项`,
    JSON.stringify({ overdue, expected }));

  // 再点当前智能视图回到全部
  await page.click('.filter[data-smart="overdue"]');
  const toggled = await ui();
  check("再次点击当前智能视图回到全部",
    toggled.rows.length === 5 && toggled.smart.every(s => s.pressed === "false") &&
    toggled.status.find(s => s.view === "all").pressed === "true",
    JSON.stringify({ rows: toggled.rows, smart: toggled.smart, status: toggled.status }));

  // 搜索 + 智能视图 + 状态组合，结果为空时可一键复位
  await page.click('.filter[data-smart="today"]');
  await page.evaluate(() => {
    document.querySelector("#searchToggle").click();
    const input = document.querySelector("#searchInput");
    input.value = "不存在的任务";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await page.waitForFunction(() => document.querySelector("#taskList .empty") !== null, { timeout: 3000 });
  const combo = await ui();
  check("搜索与智能视图组合时计数跟随范围、零结果给出清除入口",
    combo.rows.length === 0 && combo.count === "共 0 项" &&
    combo.smart.every(s => s.badge === "0") &&
    combo.status.every(s => s.badge === "0") &&
    combo.empty.includes("没有符合当前条件的任务") && combo.empty.includes("清除筛选"),
    JSON.stringify(combo));

  await page.click("#taskList .empty button");
  const reset = await ui();
  check("空结果里的清除筛选一键复位搜索与智能视图",
    reset.rows.length === 5 && reset.resetHidden && reset.clearHidden &&
    reset.smart.every(s => s.pressed === "false") &&
    reset.status.find(s => s.view === "all").pressed === "true",
    JSON.stringify({ rows: reset.rows, resetHidden: reset.resetHidden, clearHidden: reset.clearHidden }));

  check("search-smart-polish：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
