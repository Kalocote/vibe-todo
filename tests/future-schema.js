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

  const original = JSON.stringify([{
    id: "f1", text: "新版数据里的任务", done: false, priority: "medium", due: "",
    repeat: "none", seriesId: "f1", folderId: "", order: 0, createdAt: null, completedAt: null,
  }]);
  await page.evaluate(tasks => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-state", JSON.stringify({
      schemaVersion: 99, tasks, folders: "[]", sort: "manual", theme: "light",
    }));
  }, original);
  await page.reload({ waitUntil: "load" });

  const loaded = await page.evaluate(() => ({
    toast: document.querySelector("#toastText").textContent,
    hint: document.querySelector("#hint").textContent,
    snapshot: localStorage.getItem("vibe-todo-state"),
    rows: document.querySelectorAll("#taskList li:not(.empty)").length,
  }));
  check("未来版本快照：明确告知数据来自更新版本且当前只读",
    loaded.toast.includes("更新版本") && loaded.toast.includes("只读"),
    JSON.stringify(loaded));
  check("未来版本快照：不覆写高版本数据",
    JSON.parse(loaded.snapshot).schemaVersion === 99 &&
    JSON.parse(loaded.snapshot).tasks === original,
    JSON.stringify(loaded));

  // 尝试添加任务：不能悄悄写坏快照，也不能假装保存成功
  const attempted = await page.evaluate(() => {
    const input = document.querySelector("#taskInput");
    input.value = "旧版尝试添加";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return {
      toast: document.querySelector("#toastText").textContent,
      snapshot: localStorage.getItem("vibe-todo-state"),
      inputValue: input.value,
      rows: document.querySelectorAll("#taskList li:not(.empty)").length,
    };
  });
  check("未来版本快照：编辑尝试不会覆写数据、不留幽灵任务且提示仍在",
    JSON.parse(attempted.snapshot).schemaVersion === 99 &&
    JSON.parse(attempted.snapshot).tasks === original &&
    attempted.rows === 0 &&
    attempted.toast.includes("更新版本"),
    JSON.stringify(attempted));

  check("future-schema：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  // 对照：正常 v2 快照不出现只读警告
  await page.evaluate(tasks => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-state", JSON.stringify({
      schemaVersion: 2, tasks, folders: "[]", sort: "manual", theme: "light",
    }));
  }, original);
  await page.reload({ waitUntil: "load" });
  const normal = await page.evaluate(() => document.querySelector("#toastText").textContent);
  check("正常 v2 快照不出现未来版本警告", !normal.includes("更新版本"), normal);

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
