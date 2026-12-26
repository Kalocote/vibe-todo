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
      { id: "s1", text: "原任务", done: false, priority: "medium", due: "", repeat: "none",
        seriesId: "s1", folderId: "", order: 0, createdAt: null, completedAt: null },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const state = () => page.evaluate(() => ({
    toast: document.querySelector("#toastText").textContent,
    undoVisible: !document.querySelector("#toastAction").hidden,
    dark: document.documentElement.classList.contains("dark"),
    settingDark: document.querySelector("#settingDark").checked,
    texts: [...document.querySelectorAll("#taskList .text")].map(el => el.textContent),
  }));

  // 造出一个真实可撤销的操作（删除任务），再打开设置弹窗
  await page.evaluate(() => {
    document.querySelector('#taskList li[data-id="s1"] .task-action.delete').click();
    document.querySelector("#settingsBtn").click();
  });
  const before = await state();
  check("起始状态：撤销提示可用且设置弹窗已打开",
    before.undoVisible && before.toast.includes("已删除"), JSON.stringify(before));

  // 别的标签页只改了主题（v2 快照里 tasks/folders/sort 未变）
  const themeOnly = await page.evaluate(() => {
    const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
    snap.theme = "dark";
    const next = JSON.stringify(snap);
    localStorage.setItem("vibe-todo-state", next);
    localStorage.setItem("vibe-theme", "dark");
    window.dispatchEvent(new StorageEvent("storage", {
      key: "vibe-todo-state", newValue: next, storageArea: localStorage,
    }));
    return new Promise(resolve => setTimeout(() => resolve({
      toast: document.querySelector("#toastText").textContent,
      undoVisible: !document.querySelector("#toastAction").hidden,
      dark: document.documentElement.classList.contains("dark"),
      settingDark: document.querySelector("#settingDark").checked,
      modalOpen: !document.querySelector("#modal").hidden,
    }), 60));
  });
  check("仅主题变化时同步深色状态但不误报同步、不误清撤销",
    themeOnly.dark === true && themeOnly.settingDark === true && themeOnly.modalOpen &&
    themeOnly.undoVisible === true && !themeOnly.toast.includes("同步"),
    JSON.stringify(themeOnly));

  // 恢复浅色并关闭设置弹窗
  await page.evaluate(() => {
    const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
    snap.theme = "light";
    const next = JSON.stringify(snap);
    localStorage.setItem("vibe-todo-state", next);
    localStorage.setItem("vibe-theme", "light");
    window.dispatchEvent(new StorageEvent("storage", {
      key: "vibe-todo-state", newValue: next, storageArea: localStorage,
    }));
    document.querySelector("#modalOk").click();
  });

  // 别的标签页真的加了任务：应同步列表、提示并撤掉旧撤销
  const dataChanged = await page.evaluate(() => {
    const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
    const list = JSON.parse(snap.tasks);
    list.push({
      id: "s2", text: "其他标签页任务", done: false, priority: "medium", due: "", repeat: "none",
      seriesId: "s2", folderId: "", order: 1, createdAt: null, completedAt: null,
    });
    snap.tasks = JSON.stringify(list);
    const next = JSON.stringify(snap);
    localStorage.setItem("vibe-todo-state", next);
    window.dispatchEvent(new StorageEvent("storage", {
      key: "vibe-todo-state", newValue: next, storageArea: localStorage,
    }));
    return new Promise(resolve => setTimeout(() => resolve({
      toast: document.querySelector("#toastText").textContent,
      undoVisible: !document.querySelector("#toastAction").hidden,
      texts: [...document.querySelectorAll("#taskList .text")].map(el => el.textContent),
    }), 60));
  });
  check("数据真变化时正常同步列表、提示并清除过期撤销",
    dataChanged.texts.includes("其他标签页任务") &&
    dataChanged.toast.includes("同步") && dataChanged.undoVisible === false,
    JSON.stringify(dataChanged));

  // 旧键事件内容完全一致时也不误报同步
  const sameLegacy = await page.evaluate(() => {
    const raw = localStorage.getItem("vibe-todo-state");
    const tasks = JSON.parse(raw).tasks;
    document.querySelector("#toast").hidden = true;
    document.querySelector("#toastText").textContent = "";
    localStorage.setItem("vibe-todo-tasks", tasks);
    window.dispatchEvent(new StorageEvent("storage", {
      key: "vibe-todo-tasks", newValue: tasks, storageArea: localStorage,
    }));
    return new Promise(resolve => setTimeout(() => resolve({
      hidden: document.querySelector("#toast").hidden,
      text: document.querySelector("#toastText").textContent,
    }), 60));
  });
  check("旧键事件内容无变化时不再误报同步",
    sameLegacy.hidden === true && sameLegacy.text === "", JSON.stringify(sameLegacy));

  check("sync-polish：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
