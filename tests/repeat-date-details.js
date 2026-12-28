const path = require("path");
const helpers = require("./helpers.js");
const logic = require(path.resolve(__dirname, "..", "todo", "logic.js"));

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

// ---------- 纯逻辑：日期与重复边界 ----------
{
  const legacy = logic.nextDueInfo({ due: "2026-01-31", repeat: "monthly", anchorDay: null }, "2026-12-20");
  check("老月度任务无 anchorDay 且跨月逾期：沿用既有契约从今天起算下月（12/20 → 1/20）",
    legacy.due === "2027-01-20" && legacy.anchorDay === 20, JSON.stringify(legacy));

  const exposedValidator = typeof logic.isValidDateString === "function" &&
    logic.isValidDateString("2027-02-28") && !logic.isValidDateString("2027-02-30");
  check("logic.js 对外导出 isValidDateString 供添加与编辑共用严格日历日校验",
    exposedValidator, String(typeof logic.isValidDateString));

  const badAnchors = [-3, 0, 15.5, 32, NaN].map(a =>
    logic.nextDueInfo({ due: "2027-01-31", repeat: "monthly", anchorDay: a }, "2027-01-31"));
  check("非法 anchorDay（负数/0/小数/超界）一律回退原到期日日号，下一次严格在下个月且不早于原日期",
    badAnchors.every(r => r.due === "2027-02-28" && r.anchorDay === 31),
    JSON.stringify(badAnchors));

  const yearZero = logic.nextDueInfo({ due: "0000-01-31", repeat: "monthly", anchorDay: 31 }, "0000-01-31");
  check("公元 0000 年（闰年）1/31 月度任务下一次是 0000-02-29",
    yearZero.due === "0000-02-29", JSON.stringify(yearZero));

  const smallLeap = logic.normalizeTask({ text: "闰年任务", due: "0004-02-29" });
  const centuryNonLeap = logic.normalizeTask({ text: "平年任务", due: "1900-02-29" });
  const badCalendar = ["2027-02-30", "2027-13-01", "2027-00-10", "2027-02-29"].map(d =>
    logic.normalizeTask({ text: "坏日期", due: d }).due);
  check("闰年/世纪年/不存在的日历日严格校验",
    smallLeap.due === "0004-02-29" && centuryNonLeap.due === "" &&
    badCalendar.every(d => d === ""),
    JSON.stringify({ small: smallLeap.due, century: centuryNonLeap.due, badCalendar }));

  const leapDaily = logic.nextDueInfo({ due: "2028-02-28", repeat: "daily" }, "2028-02-28");
  const leapAfter = logic.nextDueInfo({ due: leapDaily.due, repeat: "daily" }, "2028-02-28");
  check("闰年 2/28 每日任务下一次落在 2/29，再下一次回到 3/1",
    leapDaily.due === "2028-02-29" && leapAfter.due === "2028-03-01",
    JSON.stringify({ leapDaily, leapAfter }));

  const overdueWeekly = logic.nextDueInfo({ due: "2028-02-20", repeat: "weekly" }, "2028-03-10");
  check("逾期每周任务从今天往后推 7 天，不补历史",
    overdueWeekly.due === "2028-03-17", JSON.stringify(overdueWeekly));
}

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

  const tasks = () => page.evaluate(() => window.VibeTestState.tasks());

  // 浏览器层：编辑 31 号锚点的 2/28 月末任务（只改文字、不改日期），锚点仍是 31，下一次回到 3/31
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([{
      id: "legacy-m", text: "月末报表初稿", done: false, priority: "medium",
      due: "2027-02-28", repeat: "monthly", anchorDay: 31, seriesId: "legacy-m", folderId: "",
      order: 0, createdAt: null, completedAt: null,
    }]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });
  await page.click('li[data-id="legacy-m"] button.task-action');
  await page.evaluate(() => {
    const textInput = document.querySelector('.edit-form input[aria-label="编辑任务内容"]');
    textInput.value = "月末报表定稿";
    textInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.click(".edit-form .btn-small");
  const editedMonthly = (await tasks()).find(t => t.id === "legacy-m");
  const nextAfterEdit = logic.nextDueInfo(
    { due: editedMonthly.due, repeat: editedMonthly.repeat, anchorDay: editedMonthly.anchorDay },
    "2027-02-28"
  );
  check("只改文字不改日期时保留原 31 号锚点，下一次仍是 3/31 而不是 3/28",
    editedMonthly && editedMonthly.text === "月末报表定稿" &&
    editedMonthly.anchorDay === 31 && nextAfterEdit.due === "2027-03-31",
    JSON.stringify({ editedMonthly, nextAfterEdit }));

  // 浏览器层：普通任务在编辑里改成「每月重复」但不填日期 → 以今天为起点并记下月度锚点
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([{
      id: "e1", text: "改成月度重复", done: false, priority: "medium",
      due: "", repeat: "none", seriesId: "e1", folderId: "",
      order: 0, createdAt: null, completedAt: null,
    }]));
    localStorage.setItem("vibe-todo-sort", "manual");
  });
  await page.reload({ waitUntil: "load" });
  await page.click('li[data-id="e1"] button.task-action');
  await page.evaluate(() => {
    const select = document.querySelector('.edit-form select[aria-label="编辑重复"]');
    select.value = "monthly";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.click(".edit-form .btn-small");
  const edited = (await tasks()).find(t => t.id === "e1");
  check("编辑为月度重复且不填日期：到期日补为今天，anchorDay 等于今天日号",
    Boolean(edited) && edited.repeat === "monthly" && edited.due === logic.todayString() &&
    edited.anchorDay === Number(logic.todayString().slice(8, 10)),
    JSON.stringify(edited));

  // 浏览器层：带不存在的日期（2026-02-30）的旧记录读档被清空到期日，月度完成仍能生成合法日期
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([{
      id: "bad-due", text: "坏日期月度任务", done: false, priority: "medium",
      due: "2026-02-30", repeat: "monthly", anchorDay: 30, seriesId: "bad-due", folderId: "",
      order: 0, createdAt: null, completedAt: null,
    }]));
  });
  await page.reload({ waitUntil: "load" });
  const rowMeta = await page.evaluate(() =>
    document.querySelector('li[data-id="bad-due"]').textContent);
  await page.click('li[data-id="bad-due"] input[type="checkbox"]');
  const badGen = (await tasks()).find(t => t.generatedFrom === "bad-due");
  check("非法日历日读档置空（界面不显示坏日期），完成重复任务仍生成合法的未来日期",
    !rowMeta.includes("02/30") && badGen &&
    logic.isValidDateString(badGen.due) && badGen.due > logic.todayString(),
    JSON.stringify({ rowMeta, badGen }));

  check("repeat-date-details：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
