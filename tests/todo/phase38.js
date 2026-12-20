const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(ROOT, urlPath === "/" ? "todo.html" : urlPath);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end("not found"); return; }
    const type = file.endsWith(".html") ? "text/html; charset=utf-8"
      : file.endsWith(".css") ? "text/css; charset=utf-8"
      : "application/javascript; charset=utf-8";
    res.writeHead(200, { "Content-Type": type });
    res.end(data);
  });
});

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: process.env.PUPPETEER_ARGS ? process.env.PUPPETEER_ARGS.split(/\s+/).filter(Boolean) : [],
  });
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

  check("phase38：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
