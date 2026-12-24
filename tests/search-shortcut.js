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
    open: document.querySelector("#searchWrap").classList.contains("open"),
    value: document.querySelector("#searchInput").value,
    focused: document.activeElement && document.activeElement.id,
    clearHidden: document.querySelector("#searchClear").hidden,
  }));

  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "t1", text: "work 任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "t1", folderId: "", order: 0 },
      { id: "t2", text: "其他任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "t2", folderId: "", order: 1 },
    ]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => document.activeElement.blur());

  check("快捷键前：搜索框收起且没有关键词",
    (await state()).open === false, JSON.stringify(await state()));

  await page.keyboard.press("/");
  const opened = await state();
  check("按 / 唤出搜索框并聚焦输入框",
    opened.open === true && opened.focused === "searchInput" && opened.value === "",
    JSON.stringify(opened));
  check("按 / 不把斜杠写进搜索框",
    opened.value === "", opened.value);

  // 输入框里按 / 应正常输入，不重复唤出
  await page.keyboard.press("Escape");
  await page.focus("#taskInput");
  await page.keyboard.press("/");
  const inInput = await page.evaluate(() => ({
    open: document.querySelector("#searchWrap").classList.contains("open"),
    value: document.querySelector("#taskInput").value,
  }));
  check("在输入框里按 / 不会唤出搜索，斜杠照常输入",
    inInput.open === false && inInput.value === "/", JSON.stringify(inInput));

  // 下拉框里按 / 同样不唤出
  await page.select("#priorityFilter", "all");
  await page.focus("#priorityFilter");
  await page.keyboard.press("/");
  check("在下拉框里按 / 不会唤出搜索",
    (await state()).open === false, JSON.stringify(await state()));

  // 搜索生效后 Escape 收起并清空
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("/");
  await page.evaluate(() => {
    const input = document.querySelector("#searchInput");
    input.value = "work";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForFunction(() =>
    [...document.querySelectorAll("#taskList li[data-id]")].length === 1, { timeout: 5000 });
  const filtered = await state();
  check("搜索关键词后列表只剩匹配任务",
    filtered.rows.join(",") === "t1" && filtered.clearHidden === false, JSON.stringify(filtered));

  await page.keyboard.press("Escape");
  const closed = await state();
  check("Escape 收起搜索、清空关键词并恢复全部任务",
    closed.open === false && closed.value === "" &&
    closed.rows.join(",") === "t1,t2" && closed.clearHidden === true,
    JSON.stringify(closed));

  check("search-shortcut：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
