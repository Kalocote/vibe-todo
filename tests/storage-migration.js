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

  // 老格式：只有四个旧 key，没有快照；模拟老用户首次打开独立站
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([{
      id: "old-1", text: "老任务", done: false, priority: "medium", due: "",
      repeat: "none", seriesId: "old-1", folderId: "", order: 0,
    }]));
    localStorage.setItem("vibe-todo-folders", JSON.stringify([{ id: "f1", name: "工作" }]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "dark");
  });
  await page.reload({ waitUntil: "load" });

  const migrated = await page.evaluate(() => ({
    version: window.VibeStore.schemaVersion,
    state: JSON.parse(localStorage.getItem("vibe-todo-state")),
    keys: ["vibe-todo-tasks", "vibe-todo-folders", "vibe-todo-sort", "vibe-theme"]
      .map(k => [k, localStorage.getItem(k)]),
    rows: [...document.querySelectorAll("#taskList .text")].map(el => el.textContent.trim()),
    dark: document.documentElement.classList.contains("dark"),
  }));
  const keys = Object.fromEntries(migrated.keys);
  check("老数据一次性迁入 schemaVersion=2 的单一快照",
    migrated.version === 2 && migrated.state.schemaVersion === 2 &&
    JSON.parse(migrated.state.tasks)[0].text === "老任务" &&
    JSON.parse(migrated.state.folders)[0].name === "工作" &&
    migrated.state.sort === "manual" && migrated.state.theme === "dark" &&
    migrated.rows.join(",") === "老任务" && migrated.dark === true,
    JSON.stringify(migrated.state));
  check("迁移后清掉三个业务旧 key，只保留同源主题键",
    keys["vibe-todo-tasks"] === null && keys["vibe-todo-folders"] === null &&
    keys["vibe-todo-sort"] === null && keys["vibe-theme"] === "dark",
    JSON.stringify(keys));

  // 正常写入不再回写业务旧键，主题键仍随作品站共享
  await page.evaluate(() => {
    window.VibeStore.setState({
      tasks: JSON.stringify([{
        id: "new-1", text: "新任务", done: false, priority: "medium", due: "",
        repeat: "none", seriesId: "new-1", folderId: "", order: 0,
      }]),
      theme: "light",
    });
  });
  const written = await page.evaluate(() => ({
    state: JSON.parse(localStorage.getItem("vibe-todo-state")),
    keys: ["vibe-todo-tasks", "vibe-todo-folders", "vibe-todo-sort", "vibe-theme"]
      .map(k => [k, localStorage.getItem(k)]),
  }));
  const writtenKeys = Object.fromEntries(written.keys);
  check("setState 只写快照与共享主题键，不回写业务镜像",
    written.state.schemaVersion === 2 && writtenKeys["vibe-todo-tasks"] === null &&
    writtenKeys["vibe-todo-folders"] === null && writtenKeys["vibe-todo-sort"] === null &&
    writtenKeys["vibe-theme"] === "light",
    JSON.stringify(writtenKeys));

  // 外部（老标签页或测试）直接写业务旧键仍能兼容读取
  await page.evaluate(() => {
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([{
      id: "legacy-2", text: "旧标签页任务", done: false, priority: "medium", due: "",
      repeat: "none", seriesId: "legacy-2", folderId: "", order: 0,
    }]));
  });
  await page.reload({ waitUntil: "load" });
  const compat = await page.evaluate(() => ({
    rows: [...document.querySelectorAll("#taskList .text")].map(el => el.textContent.trim()),
    state: JSON.parse(localStorage.getItem("vibe-todo-state")),
    legacy: localStorage.getItem("vibe-todo-tasks"),
  }));
  check("老标签页写入业务旧键仍被兼容读取并再次收敛",
    compat.rows.join(",") === "旧标签页任务" &&
    JSON.parse(compat.state.tasks)[0].text === "旧标签页任务" &&
    compat.state.schemaVersion === 2 && compat.legacy === null,
    JSON.stringify(compat));

  // 主题键与作品站互通：外部改 vibe-theme 后重载仍能生效
  await page.evaluate(() => localStorage.setItem("vibe-theme", "dark"));
  await page.reload({ waitUntil: "load" });
  const themeInterop = await page.evaluate(() => ({
    dark: document.documentElement.classList.contains("dark"),
    state: JSON.parse(localStorage.getItem("vibe-todo-state")),
  }));
  check("vibe-theme 仍与作品站互通且不迁出",
    themeInterop.dark === true && themeInterop.state.theme === "dark",
    JSON.stringify(themeInterop));

  check("storage-migration：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
