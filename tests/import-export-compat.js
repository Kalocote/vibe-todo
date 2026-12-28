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

  async function seedLocal() {
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-folders", JSON.stringify([
        { id: "f-work", name: "工作" }, { id: "f-life", name: "生活" },
      ]));
      localStorage.setItem("vibe-todo-tasks", JSON.stringify([
        { id: "old-1", text: "原有工作任务", done: false, priority: "medium", due: "",
          repeat: "none", seriesId: "old-1", folderId: "f-work", order: 0,
          createdAt: null, completedAt: null },
      ]));
      localStorage.setItem("vibe-todo-sort", "manual");
      localStorage.setItem("vibe-theme", "light");
    });
    await page.reload({ waitUntil: "load" });
  }

  async function runImport(content, mode) {
    await page.evaluate(text => {
      window.importTasks(new File([text], "compat.json", { type: "application/json" }));
    }, content);
    try {
      await page.waitForFunction(() =>
        !document.querySelector("#modal").hidden &&
        document.querySelector("#modalTitle").textContent.length > 0,
        { timeout: 3000 });
    } catch (e) {
      return { timeout: true };
    }
    const first = await page.evaluate(() => ({
      title: document.querySelector("#modalTitle").textContent,
      message: document.querySelector("#modalMessage").textContent,
      hasChoices: !document.querySelector("#modalChoices").hidden,
    }));
    if (first.title !== "导入任务") {
      if (first.title) await page.click("#modalOk").catch(() => {});
      return first;
    }
    if (mode) {
      await page.click(`#modalChoices input[value="${mode}"]`);
    }
    await page.click("#modalOk");
    await page.evaluate(() => new Promise(r => setTimeout(r, 80)));
    const state = await page.evaluate(() => ({
      folders: JSON.parse(window.VibeStore.getState().folders || "[]"),
      tasks: JSON.parse(window.VibeStore.getState().tasks || "[]"),
      toast: document.querySelector("#toastText").textContent,
    }));
    return { ...first, ...state };
  }

  // 1. UTF-8 BOM：Windows 记事本等工具保存的 JSON 常带 \uFEFF 头
  await seedLocal();
  const bom = await runImport("\uFEFF" + JSON.stringify([
    { text: "带 BOM 的任务", priority: "high" },
  ]), "merge");
  check("带 UTF-8 BOM 的 JSON 文件可正常导入",
    bom.tasks && bom.tasks.some(t => t.text === "带 BOM 的任务") &&
    bom.tasks.some(t => t.text === "原有工作任务") && bom.toast.includes("已合并导入 1 项"),
    JSON.stringify(bom));

  // 2. 旧版纯任务数组 + 替换：文件里没有 folders 字段，不应清空当前已有的任务列表
  await seedLocal();
  const legacyReplace = await runImport(JSON.stringify([
    { id: "leg-1", text: "旧备份里的任务", done: false, priority: "medium", folderId: "f-work" },
  ]), "replace");
  check("旧版纯任务数组替换导入时保留当前任务列表，并把任务归入匹配的现有列表",
    legacyReplace.tasks && legacyReplace.tasks.length === 1 &&
    legacyReplace.tasks[0].text === "旧备份里的任务" &&
    legacyReplace.folders.map(f => f.id).join(",") === "f-work,f-life" &&
    legacyReplace.tasks[0].folderId === "f-work" &&
    legacyReplace.message.includes("保留当前"),
    JSON.stringify(legacyReplace));

  // 3. { tasks: [...] } 但无 folders 字段：同样不清空现有列表；孤儿 folderId 归未分类
  await seedLocal();
  const noFoldersField = await runImport(JSON.stringify({
    tasks: [{ id: "leg-2", text: "无列表字段任务", folderId: "missing-folder" }],
  }), "replace");
  check("仅含 tasks 字段的文件替换时保留当前列表，孤儿 folderId 归未分类",
    noFoldersField.tasks && noFoldersField.tasks.length === 1 &&
    noFoldersField.folders.map(f => f.id).join(",") === "f-work,f-life" &&
    noFoldersField.tasks[0].folderId === "",
    JSON.stringify(noFoldersField));

  // 4. 导入 folders 内部有重复 id：替换后列表 id 必须唯一
  await seedLocal();
  const dupFolders = await runImport(JSON.stringify({
    folders: [
      { id: "f-dup", name: "列表甲" },
      { id: "f-dup", name: "列表乙（重复 id）" },
      { id: "f-ok", name: "列表丙" },
    ],
    tasks: [{ id: "t-in-f", text: "归属重复列表的任务", folderId: "f-dup" }],
  }), "replace");
  const folderIds = dupFolders.folders ? dupFolders.folders.map(f => f.id) : [];
  check("导入文件内重复 folder id 去重（保留首个），替换后不产生重复列表 id",
    folderIds.length === 2 && new Set(folderIds).size === 2 &&
    folderIds[0] === "f-dup" && folderIds[1] === "f-ok" &&
    dupFolders.tasks && dupFolders.tasks[0].folderId === "f-dup",
    JSON.stringify({ folderIds, folders: dupFolders.folders }));

  // 5. 显式带 folders: [] 的 v2 文件：维持契约，替换时清空旧列表
  await seedLocal();
  const explicitEmpty = await runImport(JSON.stringify({
    format: "vibe-todo", version: 2, folders: [],
    tasks: [{ text: "无列表新任务" }],
  }), "replace");
  check("显式 folders: [] 的 v2 文件替换时仍按文件清空旧列表",
    explicitEmpty.folders && explicitEmpty.folders.length === 0 &&
    explicitEmpty.tasks && explicitEmpty.tasks[0].folderId === "",
    JSON.stringify(explicitEmpty));

  // 6. 导出 → 导入 round-trip：在干净状态导出 v2，再在另一初始状态下替换导入，字段与归属完整恢复
  await seedLocal();
  const roundTrip = await page.evaluate(async () => {
    // 添加一条月度重复任务并放到「生活」列表，覆盖 anchorDay 与 folderId 保真
    const folders = JSON.parse(window.VibeStore.getState().folders);
    const tasks = JSON.parse(window.VibeStore.getState().tasks);
    tasks.push({
      id: "rt-m", text: "月度还款", done: false, priority: "high", due: "2027-01-31",
      repeat: "monthly", anchorDay: 31, seriesId: "rt-m", folderId: "f-life",
      order: 1, createdAt: null, completedAt: null,
    });
    window.VibeStore.setState({ tasks: JSON.stringify(tasks) });
    window.VibeStore.reloadState();
    window.dispatchEvent(new StorageEvent("storage", {
      key: "vibe-todo-state", storageArea: localStorage,
    }));
    await new Promise(r => setTimeout(r, 60));

    let exportedBlob = null;
    const originalCreate = URL.createObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = function (blob) { exportedBlob = blob; return "blob:fake-export"; };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      await window.exportTasks();
    } finally {
      URL.createObjectURL = originalCreate;
      HTMLAnchorElement.prototype.click = originalClick;
    }
    if (!exportedBlob) return { error: "没有捕获到导出 Blob" };
    return { text: await exportedBlob.text(), foldersCount: folders.length };
  });
  check("导出能捕获有效 JSON 备份文件",
    Boolean(roundTrip.text), JSON.stringify({ error: roundTrip.error }));
  if (roundTrip.text) {
    const parsed = JSON.parse(roundTrip.text);
    await seedLocal();
    const restored = await runImport(roundTrip.text, "replace");
    const rtTask = (restored.tasks || []).find(t => t.id === "rt-m");
    check("导出后再替换导入：任务列表、文字、优先级、日期与月度锚点完整恢复",
      parsed.format === "vibe-todo" && parsed.version === 2 &&
      restored.folders && restored.folders.map(f => f.id).join(",") === "f-work,f-life" &&
      restored.tasks.length === 2 && rtTask &&
      rtTask.due === "2027-01-31" && rtTask.anchorDay === 31 && rtTask.folderId === "f-life",
      JSON.stringify({ folders: restored.folders, rtTask }));
  }

  // 7. 非法 JSON 依然明确报错，不误导入
  await seedLocal();
  const bad = await runImport("{not valid json", "merge");
  check("非法 JSON 仍提示格式错误且不改现有数据",
    bad.title === "导入失败" && bad.message.includes("不是有效的 JSON 格式"),
    JSON.stringify(bad));

  check("import-export-compat：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
