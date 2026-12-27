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
    const folders = ["f0", "f1", "f2", "f3"].map(id => ({ id, name: `列表${id}` }));
    const today = window.TodoLogic.todayString();
    const d = new Date(today + "T12:00:00");
    d.setDate(d.getDate() - 2);
    const past = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const tasks = [];
    for (let i = 0; i < 180; i++) {
      const id = `p${i}`;
      tasks.push({
        id, text: `大列表任务 ${i}`, done: i % 9 === 0,
        priority: ["high", "medium", "low"][i % 3],
        due: i % 7 === 0 ? past : (i % 5 === 0 ? today : ""),
        repeat: "none", seriesId: id, folderId: `f${i % 4}`,
        order: i, createdAt: null,
        completedAt: i % 9 === 0 ? Date.now() : null,
      });
    }
    localStorage.clear();
    localStorage.setItem("vibe-todo-state", JSON.stringify({
      schemaVersion: 2, tasks: JSON.stringify(tasks),
      folders: JSON.stringify(folders), sort: "manual", theme: "light",
    }));
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const stats = await page.evaluate(() => ({
    rows: document.querySelectorAll("#taskList li[data-id]").length,
    count: document.querySelector("#listCount").textContent,
    hint: document.querySelector("#hint").textContent,
    folderCounts: [...document.querySelectorAll("#folderChips .folder-count")].map(el => Number(el.textContent)),
  }));
  const expectedDone = Math.floor((180 + 8) / 9);
  check("180 项任务一次性渲染，数量与统计准确",
    stats.rows === 180 && stats.count === "共 180 项" &&
    stats.hint.includes(`未完成 ${180 - expectedDone}`) &&
    stats.hint.includes(`已完成 ${expectedDone}`) &&
    stats.folderCounts[0] === 180 && stats.folderCounts.slice(1).reduce((a, b) => a + b, 0) === 180,
    JSON.stringify(stats));

  // 记住每行内部节点：若无关重绘不重建内容，说明行复用生效
  await page.evaluate(() => {
    window.__rowNodes = new Map(
      [...document.querySelectorAll("#taskList li[data-id]")]
        .map(li => [li.dataset.id, li.querySelector(".text")])
    );
  });
  const rerender = await page.evaluate(() => {
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) {
      const select = document.querySelector("#priorityFilter");
      select.value = "all";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const elapsed = performance.now() - t0;
    let unchanged = 0;
    for (const li of document.querySelectorAll("#taskList li[data-id]")) {
      if (li.querySelector(".text") === window.__rowNodes.get(li.dataset.id)) unchanged++;
    }
    return { unchanged, elapsed: Math.round(elapsed), total: 180 };
  });
  check("无关重绘复用全部行内容，不做整表重建",
    rerender.unchanged === 180, JSON.stringify(rerender));
  check("180 项连续 5 次重绘保持流畅",
    rerender.elapsed < 600, `${rerender.elapsed}ms`);

  // 只改一项：仅该行重建，其余 179 行不受影响，且事件监听没有重复绑定
  const single = await page.evaluate(() => {
    const target = document.querySelector('#taskList li[data-id="p1"] .check-wrap input');
    target.click();
    let unchanged = 0;
    for (const li of document.querySelectorAll("#taskList li[data-id]")) {
      if (li.querySelector(".text") === window.__rowNodes.get(li.dataset.id)) unchanged++;
    }
    const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
    const list = JSON.parse(snap.tasks);
    return {
      unchanged,
      done: list.find(t => t.id === "p1").done,
      hint: document.querySelector("#hint").textContent,
    };
  });
  check("勾选一项只重建该行、其余行内容稳定且改动保存一次",
    single.unchanged === 179 && single.done === true &&
    single.hint.includes(`未完成 ${180 - expectedDone - 1}`),
    JSON.stringify(single));

  // 大列表里搜索即时生效，清空后完整恢复
  const searched = await page.evaluate(() => {
    document.querySelector("#searchToggle").click();
    const input = document.querySelector("#searchInput");
    input.value = "任务 17";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const rows = [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id);
    const count = document.querySelector("#listCount").textContent;
    document.querySelector("#searchClear").click();
    return { rows, count, restored: document.querySelectorAll("#taskList li[data-id]").length };
  });
  const expectedMatches = ["p17", "p170", "p171", "p172", "p173", "p174", "p175", "p176", "p177", "p178", "p179"];
  check("大列表搜索即时过滤，清空后恢复全部",
    searched.rows.slice().sort().join(",") === expectedMatches.sort().join(",") &&
    searched.count === "共 11 项" && searched.restored === 180,
    JSON.stringify(searched));

  // 大列表里点删除：只少一项，并出现撤销按钮
  const deleted = await page.evaluate(() => {
    document.querySelector('#taskList li[data-id="p2"] .task-action.delete').click();
    return {
      rows: document.querySelectorAll("#taskList li[data-id]").length,
      count: document.querySelector("#listCount").textContent,
      undoVisible: !document.querySelector("#toastAction").hidden,
    };
  });
  check("大列表删除单项后数量与撤销入口准确",
    deleted.rows === 179 && deleted.count === "共 179 项" && deleted.undoVisible,
    JSON.stringify(deleted));

  await page.evaluate(() => document.querySelector("#toastAction").click());
  check("撤销后恢复 180 项",
    (await page.evaluate(() => document.querySelectorAll("#taskList li[data-id]").length)) === 180);

  check("large-list-perf：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
