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
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "e1", text: "假任务一", done: false, priority: "medium", due: "", repeat: "none",
        seriesId: "e1", folderId: "", order: 0, createdAt: null, completedAt: null },
      { id: "e2", text: "假任务二", done: false, priority: "medium", due: "", repeat: "none",
        seriesId: "e2", folderId: "", order: 1, createdAt: null, completedAt: null },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  // 空内容保存：给出可见且可被读屏播报的错误，不静默失败
  await page.evaluate(() => {
    document.querySelector('li[data-id="e1"] .text')
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const input = document.querySelector("#taskList .edit-text");
    input.value = "   ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const empty = await page.evaluate(() => {
    const row = document.querySelector('li[data-id="e1"]');
    const input = row.querySelector(".edit-text");
    const error = row.querySelector(".edit-error");
    return {
      editing: row.classList.contains("editing"),
      text: window.VibeTestState.tasks().find(t => t.id === "e1").text,
      error: error && error.textContent,
      errorRole: error && error.getAttribute("role"),
      invalid: input.getAttribute("aria-invalid"),
      focused: document.activeElement === input,
    };
  });
  check("编辑内容为空时不保存、不退出编辑，并给出可见错误",
    empty.editing && empty.text === "假任务一" && empty.error && empty.error.includes("不能为空") &&
    empty.errorRole === "alert" && empty.invalid === "true" && empty.focused,
    JSON.stringify(empty));

  // 重新输入后错误消失
  const recovered = await page.evaluate(() => {
    const input = document.querySelector("#taskList .edit-text");
    input.value = "假任务一改";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return {
      errorHidden: document.querySelector('li[data-id="e1"] .edit-error')?.hidden,
      invalid: input.getAttribute("aria-invalid"),
    };
  });
  check("重新输入有效内容后清除错误状态",
    recovered.errorHidden === true && recovered.invalid === "false",
    JSON.stringify(recovered));

  // 在优先级下拉框上按 Escape 也取消编辑
  const escaped = await page.evaluate(() => {
    const select = document.querySelector('#taskList select[aria-label="编辑优先级"]');
    select.focus();
    select.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return {
      editing: Boolean(document.querySelector("#taskList .edit-text")),
      text: window.VibeTestState.tasks().find(t => t.id === "e1").text,
      active: document.activeElement && (document.activeElement.className || document.activeElement.tagName),
    };
  });
  check("在下级字段按 Escape 也能取消编辑且焦点回到该行",
    escaped.editing === false && escaped.text === "假任务一" &&
    escaped.active && escaped.active !== "BODY",
    JSON.stringify(escaped));

  // 保存后焦点留在该任务行，而不是掉到 body
  const saved = await page.evaluate(() => {
    const text = document.querySelector('li[data-id="e1"] .text');
    if (text) text.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const input = document.querySelector("#taskList .edit-text");
    input.value = "假任务一已改";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const active = document.activeElement;
    return {
      text: window.VibeTestState.tasks().find(t => t.id === "e1").text,
      inRow: Boolean(active && active.closest('li[data-id="e1"]')),
      tag: active && active.tagName,
    };
  });
  check("保存后焦点仍在该任务行内",
    saved.text === "假任务一已改" && saved.inRow, JSON.stringify(saved));

  // 鼠标点取消后焦点也回到任务行
  const cancelled = await page.evaluate(() => {
    document.querySelector('li[data-id="e2"] .text')
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    [...document.querySelectorAll("#taskList .edit-form button")]
      .find(b => b.textContent === "取消").click();
    const active = document.activeElement;
    return {
      editing: Boolean(document.querySelector("#taskList .edit-text")),
      inRow: Boolean(active && active.closest('li[data-id="e2"]')),
      tag: active && active.tagName,
    };
  });
  check("点击取消后焦点回到该任务行",
    cancelled.editing === false && cancelled.inRow, JSON.stringify(cancelled));

  check("edit-row-polish：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
