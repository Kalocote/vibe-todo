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
      { id: "k1", text: "甲任务", done: false, priority: "medium", due: "", repeat: "none",
        seriesId: "k1", folderId: "", order: 0, createdAt: null, completedAt: null },
      { id: "k2", text: "乙任务", done: false, priority: "medium", due: "", repeat: "none",
        seriesId: "k2", folderId: "", order: 1, createdAt: null, completedAt: null },
      { id: "k3", text: "丙任务", done: false, priority: "medium", due: "", repeat: "none",
        seriesId: "k3", folderId: "", order: 2, createdAt: null, completedAt: null },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const snapshot = () => page.evaluate(() => ({
    order: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent),
    activeId: document.activeElement ? document.activeElement.closest("li[data-id]")?.dataset.id : "",
    activeClass: document.activeElement ? document.activeElement.className : "",
    announce: document.querySelector("#sortAnnounce")?.textContent || "",
  }));

  const a11y = await page.evaluate(() => {
    const handle = document.querySelector('#taskList li[data-id="k1"] .drag-handle');
    const hint = document.querySelector("#dragKeyboardHint");
    const announce = document.querySelector("#sortAnnounce");
    return {
      shortcuts: handle.getAttribute("aria-keyshortcuts"),
      describedby: handle.getAttribute("aria-describedby"),
      hintText: hint ? hint.textContent : "",
      hintSrOnly: hint ? getComputedStyle(hint).position === "absolute" : false,
      live: announce ? announce.getAttribute("aria-live") : "",
      liveStatus: announce ? announce.getAttribute("role") : "",
    };
  });
  check("拖动把手声明上下键快捷键与读屏说明",
    a11y.shortcuts === "ArrowUp ArrowDown" && a11y.describedby === "dragKeyboardHint" &&
    a11y.hintText.includes("上下方向键") && a11y.hintSrOnly,
    JSON.stringify(a11y));
  check("排序播报区是 polite 状态区且不占视觉空间",
    a11y.live === "polite" && a11y.liveStatus === "status", JSON.stringify(a11y));

  // 首项按 ArrowDown：移到第 2 位，焦点保留并播报新位置
  await page.evaluate(() => document.querySelector('#taskList li[data-id="k1"] .drag-handle').focus());
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() =>
    document.querySelector("#sortAnnounce")?.textContent.includes("第 2 位"), { timeout: 2000 });
  const down1 = await snapshot();
  check("ArrowDown 移动任务、焦点留在把手并播报新位置",
    down1.order.join(",") === "乙任务,甲任务,丙任务" &&
    down1.activeId === "k1" && down1.activeClass === "drag-handle" &&
    down1.announce.includes("甲任务") && down1.announce.includes("第 2 位") &&
    down1.announce.includes("共 3 项"),
    JSON.stringify(down1));

  // 再按 ArrowDown 到末位
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() =>
    document.querySelector("#sortAnnounce")?.textContent.includes("第 3 位"), { timeout: 2000 });
  const down2 = await snapshot();
  check("第二次 ArrowDown 移到末位并播报",
    down2.order.join(",") === "乙任务,丙任务,甲任务" &&
    down2.activeId === "k1" && down2.announce.includes("第 3 位"),
    JSON.stringify(down2));

  // 末位继续 ArrowDown：不越界、不重复播报、不丢焦点
  await page.evaluate(() => { document.querySelector("#sortAnnounce").textContent = ""; });
  await page.keyboard.press("ArrowDown");
  await new Promise(r => setTimeout(r, 80));
  const atEnd = await snapshot();
  check("末位 ArrowDown 不越界、不播报、焦点仍在把手",
    atEnd.order.join(",") === "乙任务,丙任务,甲任务" &&
    atEnd.activeId === "k1" && atEnd.activeClass === "drag-handle" &&
    atEnd.announce === "",
    JSON.stringify(atEnd));

  // 首位继续 ArrowUp：同样安全
  await page.evaluate(() => document.querySelector('#taskList li[data-id="k2"] .drag-handle').focus());
  await page.evaluate(() => { document.querySelector("#sortAnnounce").textContent = ""; });
  await page.keyboard.press("ArrowUp");
  await new Promise(r => setTimeout(r, 80));
  const atStart = await snapshot();
  check("首位 ArrowUp 不越界、不播报、焦点仍在把手",
    atStart.order.join(",") === "乙任务,丙任务,甲任务" &&
    atStart.activeId === "k2" && atStart.activeClass === "drag-handle" &&
    atStart.announce === "",
    JSON.stringify(atStart));

  // 筛选视图下排序：只动可见任务，播报可见总数
  await page.evaluate(() => {
    const list = window.VibeTestState.tasks();
    list.find(t => t.id === "k2").priority = "high";
    list.find(t => t.id === "k3").priority = "high";
    window.VibeStore.setState({ tasks: JSON.stringify(list) });
  });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => {
    const priority = document.querySelector("#priorityFilter");
    priority.value = "high";
    priority.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForFunction(() =>
    document.querySelectorAll("#taskList li[data-id]").length === 2, { timeout: 3000 });
  await page.evaluate(() => document.querySelector('#taskList li[data-id="k3"] .drag-handle').focus());
  await page.keyboard.press("ArrowUp");
  await page.waitForFunction(() =>
    document.querySelector("#sortAnnounce")?.textContent.includes("第 1 位"), { timeout: 2000 });
  const filtered = await snapshot();
  check("筛选下键盘排序只动可见项并播报可见总数",
    filtered.activeId === "k3" && filtered.order.join(",") === "丙任务,乙任务" &&
    filtered.announce.includes("丙任务") && filtered.announce.includes("第 1 位") &&
    filtered.announce.includes("共 2 项"),
    JSON.stringify(filtered));

  check("keyboard-sort：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
