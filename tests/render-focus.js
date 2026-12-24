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
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-tasks", JSON.stringify(["a", "b", "c"].map((id, i) => ({
      id, text: `任务 ${id}`, done: false, priority: "medium", due: "", repeat: "none",
      seriesId: id, folderId: "", order: i,
    }))));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const focusState = () => page.evaluate(() => {
    const active = document.activeElement;
    const row = active && active.closest("li[data-id]");
    const stored = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    return {
      id: row ? row.dataset.id : null,
      field: active ? active.dataset.focus || "" : "",
      tag: active ? active.tagName : "",
      done: stored.find(t => t.id === "a").done,
      rows: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id),
    };
  });

  await page.focus('#taskList li[data-id="a"] input[type="checkbox"]');
  const before = await focusState();
  check("前置：普通任务的复选框已聚焦",
    before.id === "a" && before.field === "check" && before.tag === "INPUT", JSON.stringify(before));

  await page.keyboard.press("Space");
  const after = await focusState();
  check("空格能切换任务完成状态",
    after.done === true, JSON.stringify(after));
  check("重绘后任务行仍在列表里",
    after.rows.join(",") === "b,c,a", JSON.stringify(after.rows));
  check("普通任务行重绘后焦点回到同一任务的复选框",
    after.id === "a" && after.field === "check" && after.tag === "INPUT", JSON.stringify(after));

  check("render-focus：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
