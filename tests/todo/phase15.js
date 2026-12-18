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
  await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "old1", text: "原有任务甲", done: false, priority: "medium", due: "", repeat: "none", seriesId: "old1", folderId: "", order: 0 },
      { id: "old2", text: "原有任务乙", done: false, priority: "medium", due: "", repeat: "none", seriesId: "old2", folderId: "", order: 1 },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const storedTexts = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem("vibe-todo-tasks")).map(t => t.text));

  await page.evaluate(() => {
    const payload = {
      format: "vibe-portfolio",
      version: 2,
      folders: [],
      tasks: [{ text: "新导入任务", done: false, priority: "medium" }],
    };
    window.importTasks(new File([JSON.stringify(payload)], "import.json", { type: "application/json" }));
  });
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  await page.click('#modalChoices input[value="replace"]');
  const confirmMessage = await page.$eval("#modalMessage", el => el.textContent);
  check("导入确认：说明文件中的任务数和当前任务数",
    confirmMessage.includes("文件里有 1 项任务") && confirmMessage.includes("当前有 2 项"), confirmMessage);

  await page.click("#modalOk");
  await page.waitForFunction(() =>
    document.querySelector("#toastText").textContent.includes("已导入"), { timeout: 5000 });
  const toastState = await page.evaluate(() => ({
    text: document.querySelector("#toastText").textContent,
    action: document.querySelector("#toastAction").textContent,
    hidden: document.querySelector("#toast").hidden,
  }));
  check("导入提示：说明原有几项被替换",
    toastState.text.includes("原 2 项已替换"), JSON.stringify(toastState));
  check("导入提示：按钮写明是撤销导入",
    toastState.action === "撤销导入", JSON.stringify(toastState));

  // 导入是不可逆感较强的操作，给比普通撤销更长的反应时间
  await new Promise(resolve => setTimeout(resolve, 6000));
  const stillVisible = await page.$eval("#toast", el => !el.hidden);
  check("导入提示：6 秒后仍可撤销", stillVisible, String(stillVisible));

  await page.evaluate(() => {
    const action = document.querySelector("#toastAction");
    if (!action.hidden) action.click();
  });
  const restored = await storedTexts();
  check("导入撤销：原有任务完整恢复",
    restored.join(",") === "原有任务甲,原有任务乙", JSON.stringify(restored));

  check("导入文案：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
