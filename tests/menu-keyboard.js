const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 375, height: 812, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "m1", text: "菜单任务一", done: false, priority: "medium", due: "", repeat: "none",
        seriesId: "m1", folderId: "", order: 0, createdAt: null, completedAt: null },
      { id: "m2", text: "菜单任务二", done: false, priority: "medium", due: "", repeat: "none",
        seriesId: "m2", folderId: "", order: 1, createdAt: null, completedAt: null },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });
  await page.click('.folder-item[data-folder="all"]');

  const menuState = () => page.evaluate(() => {
    const li = document.querySelector('li[data-id="m1"]');
    const more = li.querySelector(".task-more");
    const active = document.activeElement;
    return {
      open: li.classList.contains("menu-open"),
      expanded: more.getAttribute("aria-expanded"),
      activeText: active && active.textContent,
      activeClass: active && active.className,
      inMenu: Boolean(active && active.closest(".task-menu")),
      inTrigger: active === more,
    };
  });

  // 键盘 Enter 打开菜单后焦点进入第一项
  await page.focus('li[data-id="m1"] .task-more');
  await page.keyboard.press("Enter");
  const opened = await menuState();
  check("Enter 打开更多菜单并聚焦第一项",
    opened.open && opened.expanded === "true" && opened.inMenu && opened.activeText === "上移",
    JSON.stringify(opened));

  // 方向键循环移动
  await page.keyboard.press("ArrowDown");
  const down = await menuState();
  check("↓ 移到下一项", down.inMenu && down.activeText === "下移", JSON.stringify(down));
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  const wrap = await menuState();
  check("↑ 从第一项循环到最后一项", wrap.inMenu && wrap.activeText === "删除", JSON.stringify(wrap));
  await page.keyboard.press("End");
  const end = await menuState();
  check("End 跳到最后一项", end.inMenu && end.activeText === "删除", JSON.stringify(end));
  await page.keyboard.press("Home");
  const home = await menuState();
  check("Home 跳到第一项", home.inMenu && home.activeText === "上移", JSON.stringify(home));

  // Escape 关闭菜单并把焦点还给「⋯」按钮
  await page.keyboard.press("Escape");
  const closed = await menuState();
  check("Escape 关闭菜单并还原焦点到「⋯」",
    closed.open === false && closed.expanded === "false" && closed.inTrigger,
    JSON.stringify(closed));

  // Tab 移出菜单时自动收起，不留下悬空菜单
  await page.focus('li[data-id="m1"] .task-more');
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  const tabbed = await menuState();
  check("Tab 移出菜单后自动收起",
    tabbed.open === false && tabbed.expanded === "false" && !tabbed.inMenu,
    JSON.stringify(tabbed));

  // 键盘选中「编辑」能进入编辑态
  await page.focus('li[data-id="m1"] .task-more');
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const editing = await page.evaluate(() => ({
    editing: Boolean(document.querySelector("#taskList .edit-text")),
    value: document.querySelector("#taskList .edit-text")?.value,
  }));
  check("键盘选择「编辑」进入编辑态",
    editing.editing && editing.value === "菜单任务一", JSON.stringify(editing));
  await page.keyboard.press("Escape");

  check("menu-keyboard：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
