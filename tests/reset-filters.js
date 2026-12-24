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

  const state = () => page.evaluate(() => ({
    rows: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id),
    folder: document.querySelector(".folder-row.active .folder-item")?.dataset.folder || null,
    status: [...document.querySelectorAll(".filter[data-filter]")]
      .filter(b => b.classList.contains("active")).map(b => b.dataset.filter),
    smart: [...document.querySelectorAll(".filter[data-smart]")]
      .filter(b => b.classList.contains("active")).map(b => b.dataset.smart),
    priority: document.querySelector("#priorityFilter").value,
    search: document.querySelector("#searchInput").value,
    searchOpen: document.querySelector("#searchWrap").classList.contains("open"),
    searchClearHidden: document.querySelector("#searchClear").hidden,
    emptyText: document.querySelector("#taskList .empty")?.textContent || "",
    counts: {
      all: document.querySelector('[data-count="all"]').textContent,
      active: document.querySelector('[data-count="active"]').textContent,
      list: document.querySelector("#listCount").textContent,
    },
  }));

  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", JSON.stringify([
      { id: "f1", name: "工作" },
      { id: "f2", name: "生活" },
    ]));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "t1", text: "工作高优先", done: false, priority: "high", due: "", repeat: "none", seriesId: "t1", folderId: "f1", order: 0 },
      { id: "t2", text: "生活低优先", done: false, priority: "low", due: "", repeat: "none", seriesId: "t2", folderId: "f2", order: 1 },
      { id: "t3", text: "未分类中优先", done: false, priority: "medium", due: "", repeat: "none", seriesId: "t3", folderId: "", order: 2 },
    ]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const before = await state();
  check("清除筛选前：三个任务都可见", before.rows.join(",") === "t1,t2,t3", JSON.stringify(before.rows));

  // 叠加四种条件：文件夹 + 优先级 + 智能视图 + 搜索，制造零结果
  await page.click('.folder-item[data-folder="f2"]');
  await page.select("#priorityFilter", "high");
  await page.click('.filter[data-smart="overdue"]');
  await page.click("#searchToggle");
  await page.evaluate(() => {
    const input = document.querySelector("#searchInput");
    input.value = "不存在";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForFunction(() =>
    document.querySelectorAll("#taskList li[data-id]").length === 0 &&
    document.querySelector("#taskList .empty") !== null, { timeout: 5000 });

  const empty = await state();
  check("空态：显示没有符合当前条件的任务与清除按钮",
    empty.emptyText.includes("没有符合当前条件的任务") && empty.emptyText.includes("清除筛选"),
    empty.emptyText);
  check("空态：四种筛选条件都处于生效状态",
    empty.folder === "f2" && empty.priority === "high" &&
    empty.smart.join(",") === "overdue" && empty.search === "不存在" && empty.searchOpen,
    JSON.stringify(empty));

  await page.click("#taskList .empty button");
  const after = await state();

  check("清除筛选：任务列表恢复全部任务",
    after.rows.join(",") === "t1,t2,t3", JSON.stringify(after.rows));
  check("清除筛选：文件夹回到全部",
    after.folder === "all", String(after.folder));
  check("清除筛选：状态与智能视图都回到全部",
    after.status.join(",") === "all" && after.smart.length === 0,
    JSON.stringify({ status: after.status, smart: after.smart }));
  check("清除筛选：优先级回到全部优先级",
    after.priority === "all", after.priority);
  check("清除筛选：搜索框清空且收起",
    after.search === "" && after.searchOpen === false && after.searchClearHidden === true,
    JSON.stringify({ search: after.search, open: after.searchOpen, clearHidden: after.searchClearHidden }));
  check("清除筛选：计数恢复为总数",
    after.counts.all === "3" && after.counts.active === "3" && after.counts.list === "共 3 项",
    JSON.stringify(after.counts));

  check("reset-filters：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
