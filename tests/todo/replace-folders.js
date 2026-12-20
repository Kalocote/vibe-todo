const fs = require("fs");
const path = require("path");
const helpers = require("./helpers.js");

const ROOT = path.resolve(__dirname, "../..");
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
    localStorage.setItem("vibe-todo-folders", JSON.stringify([{ id: "old", name: "旧列表" }]));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([{
      id: "old-task", text: "旧任务", done: false, priority: "medium", due: "",
      repeat: "none", seriesId: "old-task", folderId: "old", order: 0,
    }]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  await page.evaluate(() => {
    const payload = {
      format: "vibe-portfolio", version: 2, folders: [],
      tasks: [{
        id: "new-task", text: "新任务", done: false, priority: "medium", due: "",
        repeat: "none", seriesId: "new-task", folderId: "", order: 0,
      }],
    };
    window.importTasks(new File([JSON.stringify(payload)], "import.json", { type: "application/json" }));
  });
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  await page.click('#modalChoices input[value="replace"]');
  await page.click("#modalOk");
  await page.waitForFunction(() =>
    document.querySelector("#toastText").textContent.includes("原 1 项已替换"), { timeout: 5000 });

  const replaced = await page.evaluate(() => ({
    folders: JSON.parse(localStorage.getItem("vibe-todo-folders")),
    tasks: JSON.parse(localStorage.getItem("vibe-todo-tasks")),
    oldChip: Boolean(document.querySelector('.folder-item[data-folder="old"]')),
    texts: [...document.querySelectorAll("#taskList li .task-main .text")].map(el => el.textContent),
  }));
  check("替换导入后旧文件夹不再保留",
    replaced.folders.length === 0 && replaced.oldChip === false,
    JSON.stringify({ folders: replaced.folders, oldChip: replaced.oldChip }));
  check("替换导入后只剩文件中的任务",
    replaced.tasks.length === 1 &&
    replaced.tasks[0].text === "新任务" &&
    replaced.tasks[0].folderId === "" &&
    replaced.texts.join(",") === "新任务",
    JSON.stringify(replaced));

  const undoButton = await page.$("#toastAction:not([hidden])");
  if (undoButton) await undoButton.click();
  const restored = await page.evaluate(() => ({
    folders: JSON.parse(localStorage.getItem("vibe-todo-folders")),
    texts: JSON.parse(localStorage.getItem("vibe-todo-tasks")).map(t => t.text),
    folderId: JSON.parse(localStorage.getItem("vibe-todo-tasks"))[0]?.folderId,
  }));
  check("撤销替换导入后旧文件夹和归属一起恢复",
    restored.folders.length === 1 && restored.folders[0].id === "old" &&
    restored.texts.join(",") === "旧任务" && restored.folderId === "old",
    JSON.stringify(restored));

  check("replace-folders：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
