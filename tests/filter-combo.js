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

  const today = await page.evaluate(() => window.TodoLogic.todayString());
  const yesterday = await page.evaluate(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return window.TodoLogic.todayString(d);
  });
  await page.evaluate(({ today, yesterday }) => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", JSON.stringify([{ id: "f1", name: "工作" }, { id: "f2", name: "生活" }]));
    const make = (id, text, priority, due, folderId, done = false) => ({
      id, text, done, priority, due, repeat: "none", seriesId: id, folderId, order: 0,
    });
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      make("t1", "写周报", "high", today, "f1"),
      make("t2", "买牛奶", "medium", today, "f2"),
      make("t3", "补旧账", "high", yesterday, "f1"),
      make("t4", "交周报", "high", today, "f1", true),
    ]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  }, { today, yesterday });
  await page.reload({ waitUntil: "load" });

  const ids = () => page.evaluate(() =>
    [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id));
  const ui = () => page.evaluate(() => ({
    rows: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id),
    resetHidden: document.querySelector("#resetFilters").hidden,
    searchOpen: document.querySelector("#searchWrap").classList.contains("open"),
    searchValue: document.querySelector("#searchInput").value,
    folder: document.querySelector(".folder-row.active .folder-item")?.dataset.folder,
    priority: document.querySelector("#priorityFilter").value,
    filter: document.querySelector(".filter[data-filter].active")?.dataset.filter,
    smart: document.querySelector(".filter[data-smart].active")?.dataset.smart,
  }));

  check("无筛选时不显示「清除筛选」按钮", (await ui()).resetHidden === true, JSON.stringify(await ui()));

  // 弹窗打开时 / 不该把焦点从弹窗抢走
  await page.click("#settingsBtn");
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 3000 });
  await page.keyboard.press("/");
  const inModal = await page.evaluate(() => ({
    searchOpen: document.querySelector("#searchWrap").classList.contains("open"),
    modalOpen: !document.querySelector("#modal").hidden,
    focusInModal: document.querySelector("#modal").contains(document.activeElement),
  }));
  check("弹窗打开时按 / 不会唤出搜索或抢走焦点",
    inModal.searchOpen === false && inModal.modalOpen && inModal.focusInModal,
    JSON.stringify(inModal));
  await page.keyboard.press("Escape");

  // 带修饰键的 / 是系统快捷键，不该唤出搜索
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.down("Control");
  await page.keyboard.press("/");
  await page.keyboard.up("Control");
  check("按 Ctrl+/ 不会唤出搜索", (await ui()).searchOpen === false, JSON.stringify(await ui()));

  // 组合：文件夹 + 优先级 + 状态 + 智能视图 + 搜索
  await page.click('.folder-item[data-folder="f1"]');
  await page.select("#priorityFilter", "high");
  await page.click('.filter[data-filter="active"]');
  await page.click('.filter[data-smart="today"]');
  await page.evaluate(() => {
    const input = document.querySelector("#searchInput");
    document.querySelector("#searchToggle").click();
    input.value = "周报";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForFunction(() =>
    [...document.querySelectorAll("#taskList li[data-id]")].length === 1, { timeout: 3000 });
  const filtered = await ui();
  check("组合筛选结果正确且出现「清除筛选」按钮",
    filtered.rows.join(",") === "t1" && filtered.resetHidden === false,
    JSON.stringify(filtered));

  await page.click("#resetFilters");
  const reset = await ui();
  check("一键清除所有筛选并恢复全部任务",
    reset.resetHidden === true && reset.searchOpen === false && reset.searchValue === "" &&
    reset.folder === "all" && reset.priority === "all" &&
    reset.filter === "all" && !reset.smart && reset.rows.join(",") === "t1,t2,t3,t4",
    JSON.stringify(reset));

  // 窄屏也能看到并点到「清除筛选」（先在桌面加筛选，手机点文件夹进入任务页）
  await page.click('.filter[data-smart="overdue"]');
  await page.setViewport({ width: 375, height: 812, deviceScaleFactor: 1 });
  await page.click('.folder-item[data-folder="f1"]');
  const narrow = await page.evaluate(() => {
    const btn = document.querySelector("#resetFilters");
    const rect = btn.getBoundingClientRect();
    return {
      hidden: btn.hidden, width: rect.width, height: rect.height,
      rows: document.querySelectorAll("#taskList li[data-id]").length,
    };
  });
  check("窄屏下「清除筛选」按钮可见且有可点击尺寸",
    narrow.hidden === false && narrow.width > 40 && narrow.height > 24 && narrow.rows === 1,
    JSON.stringify(narrow));
  await page.click("#resetFilters");
  check("窄屏下点击「清除筛选」恢复全部任务",
    (await ids()).join(",") === "t1,t2,t3,t4" && (await ui()).resetHidden === true,
    JSON.stringify(await ui()));

  check("filter-combo：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
