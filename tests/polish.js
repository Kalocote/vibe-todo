const fs = require("fs");
const os = require("os");
const path = require("path");
const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

  const todayIso = await page.evaluate(() => new Date().toISOString());
  await page.evaluate(iso => {
    localStorage.clear();
    const folders = ["f1", "f2", "f3"].map(id => ({ id, name: `列表${id}` }));
    const tasks = [];
    for (let i = 0; i < 24; i++) {
      const folderId = `f${(i % 3) + 1}`;
      const done = i < 8;
      tasks.push({
        id: `t${i}`, text: `任务${i}`, done,
        completedAt: done && i < 5 ? iso : (done ? null : null),
        createdAt: null, priority: "medium", due: "", repeat: "none",
        seriesId: `t${i}`, folderId, order: i,
      });
    }
    localStorage.setItem("vibe-todo-tasks", JSON.stringify(tasks));
    localStorage.setItem("vibe-todo-folders", JSON.stringify(folders));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  }, todayIso);
  await page.reload({ waitUntil: "load" });

  const hint = () => page.$eval("#hint", el => el.textContent);

  // 1. 统计区可被读屏感知
  const hintA11y = await page.evaluate(() => {
    const el = document.querySelector("#hint");
    return { role: el.getAttribute("role"), live: el.getAttribute("aria-live"), text: el.textContent };
  });
  check("提示区声明 status + polite，统计变化可被读屏播报",
    hintA11y.role === "status" && hintA11y.live === "polite" && hintA11y.text.includes("本周完成 5"),
    JSON.stringify(hintA11y));

  // 2. 离线提示与可用性
  check("在线时不显示离线提示", !(await hint()).includes("离线"), await hint());
  await page.setOfflineMode(true);
  await new Promise(r => setTimeout(r, 150));
  const offlineHint = await hint();
  check("离线时提示「离线中」但不影响使用", offlineHint.includes("离线中") && offlineHint.includes("本周完成 5"),
    offlineHint);
  await page.type("#taskInput", "离线添加的任务");
  await page.keyboard.press("Enter");
  const offlineAdded = await page.evaluate(() => ({
    count: window.VibeTestState.tasks().length,
    rows: document.querySelectorAll("#taskList li[data-id]").length,
  }));
  check("离线时仍可添加任务并保存到本地存储",
    offlineAdded.count === 25 && offlineAdded.rows === 25, JSON.stringify(offlineAdded));
  await page.setOfflineMode(false);
  await new Promise(r => setTimeout(r, 150));
  check("恢复在线后离线提示消失", !(await hint()).includes("离线"), await hint());

  // 3. 弹窗单选组语义随场景变化
  await page.click("#settingsBtn");
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 3000 });
  const fakeImport = path.join(os.tmpdir(), "vibe-todo-fake-import.json");
  fs.writeFileSync(fakeImport, JSON.stringify({
    format: "vibe-todo",
    tasks: [{ id: "imp1", text: "假导入任务", done: false, priority: "medium",
      due: "", repeat: "none", seriesId: "imp1", folderId: "", order: 0 }],
  }));
  const importInput = await page.$("#importFile");
  await importInput.uploadFile(fakeImport);
  await page.waitForFunction(() =>
    !document.querySelector("#modal").hidden &&
    document.querySelector("#modalTitle").textContent === "导入任务", { timeout: 3000 });
  const importLabel = await page.$eval("#modalChoices", el => el.getAttribute("aria-label"));
  check("导入弹窗的单选组标注为「导入方式」", importLabel === "导入方式", String(importLabel));
  await page.click("#modalCancel");
  await page.waitForFunction(() => document.querySelector("#modalTitle").textContent === "设置", { timeout: 3000 });
  await page.click("#modalOk");

  await page.click("#clearDone");
  await page.waitForFunction(() => !document.querySelector("#modal").hidden &&
    document.querySelector("#modalTitle").textContent === "清除已完成", { timeout: 3000 });
  const clearLabel = await page.$eval("#modalChoices", el => el.getAttribute("aria-label"));
  check("清除弹窗的单选组标注为「清除范围」，不沿用「导入方式」",
    clearLabel === "清除范围", String(clearLabel));

  // 弹窗压栈后再回来，标签要一起恢复
  await page.evaluate(() => {
    setTimeout(() => window.showAlert("上层提示", "用于验证弹窗栈还原"), 0);
  });
  await page.waitForFunction(() => document.querySelector("#modalTitle").textContent === "上层提示", { timeout: 3000 });
  await page.click("#modalOk");
  await page.waitForFunction(() => document.querySelector("#modalTitle").textContent === "清除已完成", { timeout: 3000 });
  const restoredLabel = await page.$eval("#modalChoices", el => el.getAttribute("aria-label"));
  check("弹窗栈恢复后单选组标注仍是「清除范围」", restoredLabel === "清除范围", String(restoredLabel));
  await page.click("#modalCancel");

  // 4. 多文件夹计数：每个列表的计数与状态计数独立正确
  const counts = await page.evaluate(() => ({
    folderCounts: [...document.querySelectorAll(".folder-count[data-folder]")]
      .filter(el => el.dataset.folder !== "")
      .map(el => `${el.dataset.folder}:${el.textContent}`).join(","),
    statusCounts: [...document.querySelectorAll("[data-count]")]
      .map(el => `${el.dataset.count}:${el.textContent}`).join(","),
  }));
  check("多列表计数与状态计数都准确",
    counts.folderCounts === "all:25,f1:8,f2:8,f3:8" &&
    counts.statusCounts === "all:25,active:17,done:8",
    JSON.stringify(counts));

  // 5. 大列表：筛选/渲染/勾选不卡顿且结果完整
  await page.evaluate(() => {
    const tasks = [];
    for (let i = 0; i < 300; i++) {
      tasks.push({
        id: `big${i}`, text: `批量任务${i}`, done: false,
        completedAt: null, createdAt: null, priority: "medium", due: "",
        repeat: "none", seriesId: `big${i}`, folderId: `f${(i % 3) + 1}`, order: i,
      });
    }
    localStorage.setItem("vibe-todo-tasks", JSON.stringify(tasks));
    localStorage.setItem("vibe-todo-folders", JSON.stringify(
      ["f1", "f2", "f3"].map(id => ({ id, name: `列表${id}` }))));
    localStorage.setItem("vibe-todo-sort", "manual");
    window.VibeStore.reloadState();
  });
  await page.reload({ waitUntil: "load" });
  const t0 = Date.now();
  await page.evaluate(() => {
    document.querySelector('#taskList li[data-id="big42"] input[type="checkbox"]').click();
  });
  const big = await page.evaluate(() => ({
    rows: document.querySelectorAll("#taskList li[data-id]").length,
    hint: document.querySelector("#hint").textContent,
    folderCounts: [...document.querySelectorAll(".folder-count[data-folder]")]
      .filter(el => el.dataset.folder !== "")
      .map(el => `${el.dataset.folder}:${el.textContent}`).join(","),
  }));
  const elapsed = Date.now() - t0;
  check("300 项列表勾选后计数正确且响应及时",
    big.rows === 300 && big.hint.includes("本周完成 1") &&
    big.folderCounts === "all:300,f1:100,f2:100,f3:100" && elapsed < 3000,
    `${JSON.stringify(big)} ${elapsed}ms`);

  check("细节打磨：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
