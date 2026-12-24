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
    localStorage.setItem("vibe-todo-folders", JSON.stringify([{ id: "f1", name: "工作" }]));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "keep", text: "原来的任务", done: false, priority: "medium", due: "",
        repeat: "none", seriesId: "keep", folderId: "f1", order: 0 },
    ]));
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const snapshot = () => page.evaluate(() => ({
    stored: localStorage.getItem("vibe-todo-tasks"),
    folders: localStorage.getItem("vibe-todo-folders"),
    rows: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id),
    title: document.querySelector("#modalTitle").textContent,
    message: document.querySelector("#modalMessage").textContent,
    modalHidden: document.querySelector("#modal").hidden,
    undoHidden: document.querySelector("#toastAction").hidden,
  }));

  async function tryImport(content, name) {
    await page.evaluate((text, fileName) => {
      window.importTasks(new File([text], fileName, { type: "application/json" }));
    }, content, name);
    await page.waitForFunction(() =>
      !document.querySelector("#modal").hidden &&
      document.querySelector("#modalTitle").textContent === "导入失败", { timeout: 5000 });
    const after = await snapshot();
    await page.click("#modalOk");
    return after;
  }

  const before = await snapshot();

  const badJson = await tryImport("{ 这不是 JSON", "broken.json");
  check("非法 JSON：明确提示导入失败",
    badJson.title === "导入失败" && badJson.message.length > 0, JSON.stringify(badJson));
  check("非法 JSON：原任务与文件夹完全不变",
    badJson.stored === before.stored && badJson.folders === before.folders && badJson.rows.join(",") === "keep",
    JSON.stringify(badJson));
  check("非法 JSON：不提供撤销、不伪装成成功导入",
    badJson.undoHidden === true && !badJson.message.includes("已导入"), JSON.stringify(badJson));

  const wrongShape = await tryImport("{\"foo\": 1}", "shape.json");
  check("非任务列表 JSON：提示文件里不是任务列表",
    wrongShape.message.includes("不是任务列表"), wrongShape.message);
  check("非任务列表 JSON：原任务完全不变",
    wrongShape.stored === before.stored && wrongShape.rows.join(",") === "keep", JSON.stringify(wrongShape));

  const emptyTasks = await tryImport("[]", "empty.json");
  check("空任务数组：提示没有找到有效任务",
    emptyTasks.message.includes("没有找到有效任务"), emptyTasks.message);
  check("空任务数组：原任务完全不变",
    emptyTasks.stored === before.stored && emptyTasks.rows.join(",") === "keep", JSON.stringify(emptyTasks));

  const blankTasks = await tryImport(JSON.stringify([{ text: "   " }, null]), "blank.json");
  check("全是无效任务：提示没有找到有效任务",
    blankTasks.message.includes("没有找到有效任务"), blankTasks.message);

  // 模拟读文件失败：FileReader 的 onerror 分支
  await page.evaluate(() => {
    window.__realFileReader = window.FileReader;
    window.FileReader = function () {
      this.readAsText = function () { this.onerror(new Error("读取失败")); };
    };
  });
  await page.evaluate(() => {
    window.importTasks(new File(["whatever"], "read-error.json", { type: "application/json" }));
  });
  await page.waitForFunction(() =>
    !document.querySelector("#modal").hidden &&
    document.querySelector("#modalTitle").textContent === "读取文件失败", { timeout: 5000 });
  const readError = await snapshot();
  await page.click("#modalOk");
  await page.evaluate(() => { window.FileReader = window.__realFileReader; });

  check("读取文件失败：单独提示读取文件失败",
    readError.title === "读取文件失败" && readError.message.includes("JSON"), JSON.stringify(readError));
  check("读取文件失败：原任务与文件夹完全不变",
    readError.stored === before.stored && readError.folders === before.folders && readError.rows.join(",") === "keep",
    JSON.stringify(readError));

  check("import-failures：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
