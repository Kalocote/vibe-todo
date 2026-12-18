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

  async function seed() {
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-tasks", JSON.stringify([
        { id: "old1", text: "原有任务甲", done: false, priority: "medium", due: "", repeat: "none", seriesId: "old1", folderId: "", order: 0 },
        { id: "old2", text: "原有任务乙", done: false, priority: "medium", due: "", repeat: "none", seriesId: "old2", folderId: "", order: 1 },
      ]));
      localStorage.setItem("vibe-todo-folders", "[]");
      localStorage.setItem("vibe-todo-sort", "manual");
      localStorage.setItem("vibe-theme", "light");
    });
    await page.reload({ waitUntil: "load" });
  }

  function startImport() {
    return page.evaluate(() => {
      const payload = {
        format: "vibe-portfolio", version: 2, folders: [],
        tasks: [{ text: "新导入任务", done: false, priority: "medium" }],
      };
      window.importTasks(new File([JSON.stringify(payload)], "import.json", { type: "application/json" }));
    });
  }

  const storedTexts = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem("vibe-todo-tasks")).map(t => t.text));

  async function waitForToast(text) {
    try {
      await page.waitForFunction(t =>
        document.querySelector("#toastText").textContent.includes(t), { timeout: 5000 }, text);
      return true;
    } catch (e) {
      return false;
    }
  }

  await seed();
  await startImport();
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  const choicePanel = await page.evaluate(() => {
    const panel = document.querySelector("#modalChoices");
    const radios = panel ? [...panel.querySelectorAll('input[type="radio"]')] : [];
    return {
      visible: Boolean(panel && !panel.hidden),
      role: panel ? panel.getAttribute("role") : null,
      values: radios.map(r => r.value),
      labels: radios.map(r => r.closest("label").textContent),
      checked: radios.filter(r => r.checked).map(r => r.value),
      focused: document.activeElement && document.activeElement.value,
    };
  });
  check("导入弹窗提供合并/替换两种选择",
    choicePanel.visible && choicePanel.values.join(",") === "replace,merge",
    JSON.stringify(choicePanel));
  check("导入选择用单选组并说明两种模式的区别",
    choicePanel.role === "radiogroup" &&
    choicePanel.labels.every(t => t.includes("当前") || t.includes("文件中的任务")),
    JSON.stringify(choicePanel.labels));
  check("导入默认改为合并，焦点也落在合并选项",
    choicePanel.checked.join(",") === "merge" && choicePanel.focused === "merge",
    JSON.stringify({ checked: choicePanel.checked, focused: choicePanel.focused }));
  check("替换选项写明清空风险与撤销时限",
    choicePanel.labels[0].includes("注意") && choicePanel.labels[0].includes("清空") &&
    choicePanel.labels[0].includes("8 秒"),
    JSON.stringify(choicePanel.labels[0]));

  // 直接确认，验证默认选择就是合并
  await page.click("#modalOk");
  const mergeToast = await waitForToast("已合并导入");
  const merged = await storedTexts();
  check("合并导入提示写明是合并", mergeToast, String(mergeToast));
  check("合并导入保留原任务并追加新任务",
    merged.join(",") === "原有任务甲,原有任务乙,新导入任务", JSON.stringify(merged));

  const undoButton = await page.$("#toastAction:not([hidden])");
  if (undoButton) await undoButton.click();
  const afterUndo = await storedTexts();
  check("合并导入也能撤销", afterUndo.join(",") === "原有任务甲,原有任务乙", JSON.stringify(afterUndo));

  await startImport();
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  const replaceRadio = await page.$('#modalChoices input[value="replace"]');
  if (replaceRadio) await replaceRadio.click();
  await page.click("#modalOk");
  await waitForToast("已导入");
  const replaced = await storedTexts();
  check("替换导入仍只保留文件中的任务",
    replaced.join(",") === "新导入任务", JSON.stringify(replaced));

  await seed();
  await startImport();
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  await page.click("#modalCancel");
  const cancelled = await storedTexts();
  check("取消导入不改动任务", cancelled.join(",") === "原有任务甲,原有任务乙", JSON.stringify(cancelled));

  check("合并/替换导入：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
