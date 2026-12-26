const fs = require("fs");
const os = require("os");
const path = require("path");
const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-import-errors-"));
const badJson = path.join(DIR, "bad.json");
const wrongShape = path.join(DIR, "wrong-shape.json");
const emptyTasks = path.join(DIR, "empty-tasks.json");
const goodFile = path.join(DIR, "good.json");
fs.writeFileSync(badJson, "{not valid json");
fs.writeFileSync(wrongShape, JSON.stringify({ foo: "bar" }));
fs.writeFileSync(emptyTasks, JSON.stringify({ tasks: [{ text: "   " }] }));
fs.writeFileSync(goodFile, JSON.stringify({ tasks: [{ text: "导入成功任务", priority: "medium" }] }));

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
      { id: "k1", text: "原有任务", done: false, priority: "medium", due: "", repeat: "none",
        seriesId: "k1", folderId: "", order: 0, createdAt: null, completedAt: null },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const modalText = () => page.evaluate(() => ({
    title: document.querySelector("#modalTitle").textContent,
    message: document.querySelector("#modalMessage").textContent,
    open: !document.querySelector("#modal").hidden,
    hasCancel: !document.querySelector("#modalCancel").hidden,
  }));
  const taskTexts = () => page.evaluate(() =>
    window.VibeTestState.tasks().map(t => t.text).join(","));

  async function upload(file) {
    const input = await page.$("#importFile");
    await input.uploadFile(file);
    await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
    return modalText();
  }
  async function closeAlert() {
    await page.click("#modalOk");
    await page.waitForFunction(() => document.querySelector("#modal").hidden, { timeout: 3000 });
  }

  // 1. 文件读取被中断：必须给出提示，不能静默无反应
  await page.evaluate(() => {
    const original = FileReader.prototype.readAsText;
    window.__restoreReadAsText = () => { FileReader.prototype.readAsText = original; };
    FileReader.prototype.readAsText = function () {
      setTimeout(() => this.onabort && this.onabort(new Event("abort")), 0);
    };
  });
  const readFail = await upload(goodFile);
  check("读取中断时给出「读取文件失败」且提示重新选择",
    readFail.open && readFail.title === "读取文件失败" && readFail.message.includes("重新选择"),
    JSON.stringify(readFail));
  check("读取中断不破坏现有任务", (await taskTexts()) === "原有任务", await taskTexts());
  await closeAlert();
  await page.evaluate(() => window.__restoreReadAsText());

  // 2. 非法 JSON：给出中文提示，不把英文解析堆栈直接甩给用户
  const broken = await upload(badJson);
  check("非法 JSON 给出中文可读的失败原因",
    broken.title === "导入失败" && broken.message.includes("不是有效的 JSON") &&
    !/Expected|Unexpected/.test(broken.message), JSON.stringify(broken));
  await closeAlert();

  // 3. 结构不对的 JSON
  const shape = await upload(wrongShape);
  check("结构不对的 JSON 提示「不是任务列表」",
    shape.title === "导入失败" && shape.message.includes("不是任务列表"), JSON.stringify(shape));
  await closeAlert();

  // 4. 没有有效任务
  const empty = await upload(emptyTasks);
  check("没有有效任务时提示且不清空现有数据",
    empty.title === "导入失败" && empty.message.includes("没有找到有效任务") &&
    (await taskTexts()) === "原有任务", JSON.stringify(empty));
  await closeAlert();

  // 5. 超过 5MB 直接拒绝，不进入读取流程
  const huge = path.join(DIR, "huge.json");
  fs.writeFileSync(huge, " " .repeat(5 * 1024 * 1024 + 1));
  const oversize = await upload(huge);
  check("超过 5MB 的文件被直接拒绝",
    oversize.title === "文件太大" && oversize.message.includes("5MB"), JSON.stringify(oversize));
  await closeAlert();
  fs.unlinkSync(huge);

  // 6. 一连串失败后仍可正常导入
  const valid = await upload(goodFile);
  check("失败后仍能正常打开导入选择弹窗",
    valid.title === "导入任务" && valid.hasCancel, JSON.stringify(valid));
  await page.click('#modalChoices input[value="merge"]');
  await page.click("#modalOk");
  await page.waitForFunction(() => window.VibeTestState.tasks().length === 2, { timeout: 5000 });
  check("连续失败后合并导入恢复正常",
    (await taskTexts()) === "原有任务,导入成功任务", await taskTexts());

  // 7. 导出失败也要有提示，不能抛未捕获异常
  await page.evaluate(() => {
    window.__createObjectURL = URL.createObjectURL;
    URL.createObjectURL = function () { throw new Error("模拟导出不可用"); };
    document.querySelector("#exportBtn").click();
  });
  await page.waitForFunction(() =>
    !document.querySelector("#modal").hidden &&
    document.querySelector("#modalTitle").textContent === "导出失败", { timeout: 5000 });
  const exportFail = await modalText();
  check("导出出错时给出「导出失败」提示",
    exportFail.open && exportFail.message.includes("重试"), JSON.stringify(exportFail));
  await closeAlert();
  await page.evaluate(() => { URL.createObjectURL = window.__createObjectURL; });

  check("import-errors：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();
  fs.rmSync(DIR, { recursive: true, force: true });

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
