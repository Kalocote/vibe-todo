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

  const ids = () => page.evaluate(() =>
    [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id));
  const counts = () => page.evaluate(() => ({
    all: document.querySelector('[data-count="all"]').textContent,
    active: document.querySelector('[data-count="active"]').textContent,
    done: document.querySelector('[data-count="done"]').textContent,
    list: document.querySelector("#listCount").textContent,
  }));
  const clickFilter = value => page.click(`.filter[data-filter="${value}"]`);

  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", JSON.stringify([
      { id: "f1", name: "工作" },
      { id: "f2", name: "生活" },
    ]));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "a", text: "高优先未完成", done: false, priority: "high", due: "", repeat: "none", seriesId: "a", folderId: "f1", order: 0 },
      { id: "b", text: "低优先未完成", done: false, priority: "low", due: "", repeat: "none", seriesId: "b", folderId: "f1", order: 1 },
      { id: "c", text: "高优先已完成", done: true, priority: "high", due: "", repeat: "none", seriesId: "c", folderId: "f2", order: 2 },
      { id: "d", text: "低优先已完成", done: true, priority: "low", due: "", repeat: "none", seriesId: "d", folderId: "f2", order: 3 },
      { id: "e", text: "未分类未完成", done: false, priority: "medium", due: "", repeat: "none", seriesId: "e", folderId: "", order: 4 },
    ]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const initial = await ids();
  // 已完成分组沉底：即使手动排序，未完成也排在已完成前面
  check("筛选前：全部任务都可见", initial.join(",") === "a,b,e,c,d", JSON.stringify(initial));
  check("筛选前：状态计数按总数显示", (await counts()).all === "5", JSON.stringify(await counts()));

  await clickFilter("active");
  const activeIds = await ids();
  const activeCounts = await counts();
  check("状态筛选「未完成」：列表只剩未完成任务",
    activeIds.join(",") === "a,b,e", JSON.stringify(activeIds));
  check("状态筛选「未完成」：计数与列表一致",
    activeCounts.active === "3" && activeCounts.done === "2" && activeCounts.list === "共 3 项",
    JSON.stringify(activeCounts));

  await clickFilter("done");
  const doneIds = await ids();
  check("状态筛选「已完成」：列表只剩已完成任务",
    doneIds.join(",") === "c,d", JSON.stringify(doneIds));
  check("状态筛选「已完成」：计数与列表一致",
    (await counts()).list === "共 2 项", JSON.stringify(await counts()));

  await clickFilter("all");
  check("状态筛选「全部」：列表恢复所有任务",
    (await ids()).join(",") === "a,b,e,c,d", JSON.stringify(await ids()));

  await page.select("#priorityFilter", "high");
  const highIds = await ids();
  check("优先级筛选「高」：列表只剩高优先级任务",
    highIds.join(",") === "a,c", JSON.stringify(highIds));

  await clickFilter("active");
  const combined = await ids();
  check("组合筛选：未完成 + 高优先级只剩 a",
    combined.join(",") === "a", JSON.stringify(combined));

  await clickFilter("done");
  await page.select("#priorityFilter", "low");
  const combinedDone = await ids();
  check("组合筛选：已完成 + 低优先级只剩 d",
    combinedDone.join(",") === "d", JSON.stringify(combinedDone));

  await page.select("#priorityFilter", "all");
  await page.click('.folder-item[data-folder="f1"]');
  await clickFilter("done");
  const empty = await page.evaluate(() => ({
    rows: document.querySelectorAll("#taskList li[data-id]").length,
    text: document.querySelector("#taskList").textContent,
  }));
  check("筛选结果为零时显示空态而不是残留任务",
    empty.rows === 0 && empty.text.includes("没有符合当前条件"),
    JSON.stringify(empty));

  check("filter-results：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
