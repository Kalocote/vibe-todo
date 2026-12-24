const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([{
      id: "t1", text: "旧任务", done: false, priority: "medium", due: "",
      repeat: "none", seriesId: "t1", folderId: "", order: 0,
    }]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const written = await page.evaluate(() => {
    const tasks = [{
      id: "t1", text: "原子任务", done: false, priority: "medium", due: "",
      repeat: "none", seriesId: "t1", folderId: "f1", order: 0,
    }];
    window.VibeStore.setState({
      tasks: JSON.stringify(tasks),
      folders: JSON.stringify([{ id: "f1", name: "工作" }]),
      sort: "manual",
      theme: "dark",
    });
    const raw = localStorage.getItem("vibe-todo-state");
    let state = null;
    try { state = JSON.parse(raw); } catch (error) { state = null; }
    return {
      raw,
      state,
      legacyTasks: localStorage.getItem("vibe-todo-tasks"),
      legacyFolders: localStorage.getItem("vibe-todo-folders"),
      legacySort: localStorage.getItem("vibe-todo-sort"),
      legacyTheme: localStorage.getItem("vibe-theme"),
    };
  });
  check("一次 setState 写出完整状态快照",
    Boolean(written.state) &&
    written.state.tasks === written.legacyTasks &&
    written.state.folders === written.legacyFolders &&
    written.state.sort === "manual" &&
    written.state.theme === "dark",
    String(written.raw));
  check("快照里的字段同步镜像到旧 key",
    JSON.parse(written.legacyTasks)[0].text === "原子任务" &&
    JSON.parse(written.legacyFolders)[0].name === "工作" &&
    written.legacySort === "manual" && written.legacyTheme === "dark",
    JSON.stringify(written.legacyTasks));

  // 旧 folders key 丢失时，仍要从单一快照恢复，不能把任务归到未分类
  await page.evaluate(() => localStorage.removeItem("vibe-todo-folders"));
  await page.reload({ waitUntil: "load" });
  const restored = await page.evaluate(() => ({
    folders: [...document.querySelectorAll(".folder-item")].map(el => el.textContent.trim()),
    texts: [...document.querySelectorAll("#taskList .text")].map(el => el.textContent),
    dark: document.documentElement.classList.contains("dark"),
  }));
  check("旧 key 丢失时从快照恢复文件夹与任务",
    restored.folders.some(name => name.includes("工作")) &&
    restored.texts.join(",") === "原子任务" && restored.dark === true,
    JSON.stringify(restored));

  await page.evaluate(() => {
    const select = document.querySelector("#sortMode");
    select.value = "auto";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const afterChange = await page.evaluate(() => ({
    state: JSON.parse(localStorage.getItem("vibe-todo-state")),
    legacySort: localStorage.getItem("vibe-todo-sort"),
  }));
  check("界面改排序后快照整体更新且旧 key 跟着变",
    afterChange.state && afterChange.state.sort === "auto" &&
    afterChange.legacySort === "auto" &&
    JSON.parse(afterChange.state.tasks)[0].text === "原子任务" &&
    JSON.parse(afterChange.state.folders)[0].name === "工作",
    JSON.stringify(afterChange));

  check("atomic-state：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
