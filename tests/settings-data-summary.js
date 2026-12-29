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
    const task = (id, text) => ({
      id, text, done: false, priority: "medium", due: "", repeat: "none",
      seriesId: id, folderId: "", order: 0, createdAt: null, completedAt: null,
    });
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", JSON.stringify([
      { id: "f1", name: "工作" }, { id: "f2", name: "生活" },
    ]));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      task("d1", "设置说明任务一"), task("d2", "设置说明任务二"),
    ]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const summary = () => page.evaluate(() => {
    const el = document.querySelector("#settingDataDesc");
    return {
      text: el ? el.textContent : "",
      warning: el ? el.classList.contains("setting-desc-warning") : false,
    };
  });

  await page.click("#settingsBtn");
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  const first = await summary();
  check("设置的数据行给出实时任务数、列表数与本地备份说明",
    first.text.includes("2 项任务") && first.text.includes("2 个任务列表") &&
    first.text.includes("仅保存在此浏览器") && first.text.includes("备份"),
    JSON.stringify(first));

  await page.click("#modalOk");
  await page.evaluate(() => {
    const input = document.querySelector("#taskInput");
    input.value = "设置说明任务三";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await page.click("#settingsBtn");
  const afterAdd = await summary();
  check("新增任务后重新打开设置，数据概览同步刷新",
    afterAdd.text.includes("3 项任务"), JSON.stringify(afterAdd));

  // 设置保持打开，另一个标签页同步来新数据：概览即时刷新且不打断弹窗
  const synced = await page.evaluate(() => {
    const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
    const list = JSON.parse(snap.tasks);
    list.push({
      id: "d4", text: "别的标签页新增", done: false, priority: "medium", due: "",
      repeat: "none", seriesId: "d4", folderId: "", order: 3,
      createdAt: null, completedAt: null,
    });
    snap.tasks = JSON.stringify(list);
    const next = JSON.stringify(snap);
    localStorage.setItem("vibe-todo-state", next);
    window.dispatchEvent(new StorageEvent("storage", {
      key: "vibe-todo-state", newValue: next, storageArea: localStorage,
    }));
    return new Promise(resolve => setTimeout(() => resolve({
      modalOpen: !document.querySelector("#modal").hidden,
      title: document.querySelector("#modalTitle").textContent,
      text: document.querySelector("#settingDataDesc").textContent,
    }), 80));
  });
  check("设置打开时后台同步，概览实时刷新且不关闭弹窗",
    synced.modalOpen && synced.title === "设置" && synced.text.includes("4 项任务"),
    JSON.stringify(synced));

  // 深色开关与页面主题、浏览器主题色保持一致
  await page.click("#settingDark");
  const dark = await page.evaluate(() => ({
    dark: document.documentElement.classList.contains("dark"),
    checked: document.querySelector("#settingDark").checked,
    pressed: document.querySelector("#themeBtn").getAttribute("aria-pressed"),
    meta: document.querySelector('meta[name="theme-color"]').getAttribute("content"),
  }));
  check("设置里的深色开关与页面主题、主题色同步",
    dark.dark && dark.checked && dark.pressed === "true" && dark.meta === "#000000",
    JSON.stringify(dark));

  await page.click("#modalOk");
  const closed = await page.evaluate(() => ({
    hidden: document.querySelector("#modal").hidden,
    active: document.activeElement && document.activeElement.id,
  }));
  check("关闭设置后焦点回到设置按钮",
    closed.hidden && closed.active === "settingsBtn", JSON.stringify(closed));

  // 存储不可用时（模拟浏览器拒绝写入），概览用警告色明确提示不会保存
  const unavail = await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function () { throw new DOMException("blocked", "SecurityError"); };
    try {
      const input = document.querySelector("#taskInput");
      input.value = "存储不可用时的任务";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    } finally {
      Storage.prototype.setItem = original;
    }
    document.querySelector("#settingsBtn").click();
    const el = document.querySelector("#settingDataDesc");
    return {
      text: el.textContent,
      warning: el.classList.contains("setting-desc-warning"),
      hint: document.querySelector("#hint").textContent,
    };
  });
  check("存储不可用时数据概览给出警告提示",
    unavail.warning && unavail.text.includes("不会保存") && unavail.hint.includes("不会保存"),
    JSON.stringify(unavail));
  await page.click("#modalOk");
  // 上面存储已恢复但尚未重连，先落盘清空 pending，避免后续 reload 触发未保存改动离开确认
  await page.evaluate(() => { window.VibeStore.reconnect(); });

  // 高版本只读快照下，概览提示只读且导入仍给出只读弹窗
  const readOnly = await page.evaluate(() => {
    const tasks = JSON.stringify([{
      id: "v99", text: "新版本任务", done: false, priority: "medium", due: "",
      repeat: "none", seriesId: "v99", folderId: "", order: 0,
      createdAt: null, completedAt: null,
    }]);
    localStorage.setItem("vibe-todo-state", JSON.stringify({
      schemaVersion: 99, tasks, folders: "[]", sort: "manual", theme: "light",
    }));
    return tasks;
  });
  await page.reload({ waitUntil: "load" });
  await page.click("#settingsBtn");
  const readOnlySummary = await summary();
  check("高版本只读快照下数据概览提示只读与警告色",
    readOnlySummary.warning && readOnlySummary.text.includes("只读"),
    JSON.stringify(readOnlySummary));
  await page.click("#modalOk");
  await page.evaluate(() => {
    window.importTasks(new File([JSON.stringify({ format: "vibe-portfolio", version: 2, tasks: [] })],
      "a.json", { type: "application/json" }));
  });
  const importBlocked = await page.evaluate(() => new Promise(resolve => setTimeout(() => resolve({
    title: document.querySelector("#modalTitle").textContent,
    choicesHidden: document.querySelector("#modalChoices").hidden,
    snapshot: localStorage.getItem("vibe-todo-state"),
  }), 80)));
  check("只读状态下导入仍只提示只读、不打开方式选择",
    importBlocked.title.includes("只读") && importBlocked.choicesHidden &&
    JSON.parse(importBlocked.snapshot).schemaVersion === 99 &&
    JSON.parse(importBlocked.snapshot).tasks === readOnly,
    JSON.stringify(importBlocked));

  check("settings-data-summary：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
