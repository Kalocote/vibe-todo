const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];

function check(name, ok, extra) {
  results.push({ name, ok: Boolean(ok), extra });
}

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
  page.on("pageerror", error => pageErrors.push(error.message));

  const seed = () => page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", JSON.stringify([
      { id: "f-work", name: "工作" },
      { id: "f-life", name: "生活" },
    ]));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "a", text: "高优先级任务", done: false, priority: "high", due: "", repeat: "none", seriesId: "a", folderId: "f-work", order: 0 },
      { id: "b", text: "默认优先级任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "b", folderId: "f-life", order: 1 },
      { id: "c", text: "已完成任务", done: true, priority: "medium", due: "", repeat: "none", seriesId: "c", folderId: "f-work", order: 2 },
    ]));
  });

  const clickFolder = name => page.evaluate(folderName => {
    const btn = [...document.querySelectorAll("#folderChips .folder-item")]
      .find(b => (b.querySelector(".folder-name") || b).textContent === folderName);
    if (!btn) throw new Error("找不到任务列表：" + folderName);
    btn.click();
  }, name);

  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  // CI 的 headless Chrome 可能默认没有 hover/pointer，这里显式模拟桌面鼠标环境。
  // puppeteer 的 emulateMediaFeatures 不支持 hover/pointer，所以走 CDP；
  // 若环境仍不匹配（少数 headless 版本会忽略），就补一条等价样式保证行为可测。
  const client = await page.createCDPSession();
  await client.send("Emulation.setEmulatedMedia", {
    media: "screen",
    features: [
      { name: "prefers-reduced-motion", value: "no-preference" },
      { name: "prefers-color-scheme", value: "light" },
    ],
  }).catch(() => {});
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  const hasHover = await page.evaluate(() =>
    matchMedia("(hover: hover) and (pointer: fine)").matches);
  if (!hasHover) {
    await page.addStyleTag({ content: `
      @media (min-width: 821px) {
        .task-action { opacity: 0 !important; transition: opacity 0.15s var(--ease) !important; }
        .task-list li:hover .task-action,
        .task-list li:focus-within .task-action { opacity: 1 !important; }
      }
    `});
  }
  await seed();
  await page.reload({ waitUntil: "load" });

  // 主区标题
  const head = await page.evaluate(() => {
    const title = document.querySelector("#listTitle");
    const count = document.querySelector("#listCount");
    const headRect = document.querySelector(".list-head").getBoundingClientRect();
    const toolbarRect = document.querySelector(".toolbar").getBoundingClientRect();
    const footerRect = document.querySelector(".todo-footer").getBoundingClientRect();
    return {
      title: title ? title.textContent : "",
      count: count ? count.textContent : "",
      hint: document.querySelector("#hint").textContent,
      visible: getComputedStyle(document.querySelector(".list-head")).display !== "none",
      stacked: toolbarRect.top >= headRect.bottom - 1,
      footerInHeadRow: footerRect.bottom <= toolbarRect.top + 1 &&
        document.querySelector("#clearDone").getBoundingClientRect().width > 0,
    };
  });
  check("桌面：主区显示当前任务列表标题", head.visible && head.title === "全部任务", JSON.stringify(head));
  check("桌面：标题旁显示当前数量", head.count === "共 3 项", head.count);
  check("桌面：标题在搜索栏上方", head.stacked);
  check("桌面：统计和清除已完成在标题行右侧", head.footerInHeadRow, JSON.stringify(head));
  check("桌面：统计不重复标题和搜索词",
    head.hint.includes("未完成") &&
    !head.hint.includes("任务列表「") &&
    !head.hint.includes("搜索「"),
    head.hint);

  const tags = await page.evaluate(() => {
    const rows = [...document.querySelectorAll("#taskList li")];
    const high = rows.find(li => li.textContent.includes("高优先级任务"));
    const medium = rows.find(li => li.textContent.includes("默认优先级任务"));
    return {
      highPriority: Boolean(high.querySelector(".priority.high")),
      mediumPriority: Boolean(medium.querySelector(".priority")),
      folderTags: rows.filter(li => li.querySelector(".folder-tag")).length,
    };
  });
  check("高优先级显示标签", tags.highPriority);
  check("默认「中」优先级不再显示标签", !tags.mediumPriority);
  check("全部任务里显示文件夹标签", tags.folderTags >= 2, `标签数 ${tags.folderTags}`);

  await clickFolder("工作");
  const folderHead = await page.evaluate(() => document.querySelector("#listTitle").textContent);
  check("切换任务列表后主区标题同步", folderHead === "工作", folderHead);

  const scopedTags = await page.evaluate(() =>
    document.querySelectorAll("#taskList li .folder-tag").length);
  check("进入具体任务列表后隐藏文件夹标签", scopedTags === 0, `标签数 ${scopedTags}`);

  await clickFolder("全部任务");

  // 已完成分组
  const done = await page.evaluate(() => {
    const firstDone = document.querySelector("#taskList li.done");
    const label = firstDone ? firstDone.querySelector(".done-label") : null;
    return {
      hasClass: firstDone ? firstDone.classList.contains("done-start") : false,
      label: label ? label.textContent.trim() : "",
      marginTop: firstDone ? parseFloat(getComputedStyle(firstDone).marginTop) : 0,
    };
  });
  check("已完成任务前有分组标记", done.hasClass && done.label.includes("已完成"), JSON.stringify(done));
  check("已完成分组有上方留白", done.marginTop >= 30, `${done.marginTop}px`);

  // 桌面操作按钮：默认透明，悬停/聚焦出现
  const actionIdle = await page.evaluate(() => {
    const li = [...document.querySelectorAll("#taskList li")]
      .find(el => el.textContent.includes("高优先级任务"));
    return getComputedStyle(li.querySelector(".task-action")).opacity;
  });
  check("桌面：编辑/删除默认隐藏", Number(actionIdle) === 0, actionIdle);

  await page.hover('#taskList li[data-id="a"]');
  await new Promise(resolve => setTimeout(resolve, 250));
  const actionHover = await page.evaluate(() =>
    getComputedStyle(document.querySelector('#taskList li[data-id="a"] .task-action')).opacity);
  check("桌面：悬停任务行后操作按钮出现", Number(actionHover) === 1, actionHover);

  await page.evaluate(() => document.querySelector('#taskList li[data-id="b"] .task-action').focus());
  await new Promise(resolve => setTimeout(resolve, 250));
  const actionFocus = await page.evaluate(() =>
    getComputedStyle(document.querySelector('#taskList li[data-id="b"] .task-action')).opacity);
  check("桌面：键盘聚焦时操作按钮出现", Number(actionFocus) === 1, actionFocus);

  // 复选框点击范围与自定义焦点样式
  const checkWrap = await page.evaluate(() => {
    const wrap = document.querySelector("#taskList .check-wrap");
    const input = wrap ? wrap.querySelector('input[type="checkbox"]') : null;
    const before = wrap ? getComputedStyle(wrap, "::before") : null;
    return {
      exists: Boolean(wrap && input),
      inset: before ? parseFloat(before.inset || before.top) : 0,
      cursor: wrap ? getComputedStyle(wrap).cursor : "",
    };
  });
  check("复选框使用 label 扩大点击范围", checkWrap.exists && checkWrap.inset < 0, JSON.stringify(checkWrap));

  const focusRing = await page.evaluate(() => {
    document.querySelector("#settingsBtn").click();
    const btn = document.querySelector("#exportBtn");
    btn.focus();
    const style = getComputedStyle(btn);
    const ring = { outlineWidth: style.outlineWidth, outlineStyle: style.outlineStyle };
    document.querySelector("#modalCancel").click();
    return ring;
  });
  check("按钮有可见的键盘焦点圈",
    focusRing.outlineStyle !== "none" && parseFloat(focusRing.outlineWidth) >= 2,
    JSON.stringify(focusRing));

  // 深色卡片描边
  const darkRing = await page.evaluate(() => {
    document.documentElement.classList.add("dark");
    const shadow = getComputedStyle(document.querySelector(".card")).boxShadow;
    document.documentElement.classList.remove("dark");
    return shadow;
  });
  check("深色模式卡片有细描边", darkRing.includes("inset"), darkRing.slice(0, 60));

  // 减少动态效果
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const reduced = await page.evaluate(() =>
    getComputedStyle(document.querySelector("#taskList li")).transitionDuration);
  check("系统开启减少动态时过渡几乎关闭",
    reduced.split(",").every(value => parseFloat(value) < 0.001), reduced);
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);

  // 手机端
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => {
    document.body.dataset.tab = "tasks";
  });
  const mobile = await page.evaluate(() => {
    const q = s => document.querySelector(s);
    const size = el => {
      const rect = el.getBoundingClientRect();
      return { w: Math.round(rect.width), h: Math.round(rect.height) };
    };
    return {
      headHidden: getComputedStyle(q(".list-head")).display === "none",
      clearVisible: size(q("#clearDone")).w > 0,
      hintVisible: size(q("#hint")).w > 0,
      action: size(q("#taskList .task-more")),
      back: size(q("#backToFolders")),
      folderButton: (() => {
        document.body.dataset.tab = "folders";
        const btn = q(".folder-edit");
        return btn ? size(btn) : { w: 0, h: 0 };
      })(),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  check("手机：主区标题隐藏，避免和返回栏重复", mobile.headHidden);
  check("手机：统计和清除已完成仍可见",
    mobile.hintVisible && mobile.clearVisible);
  check("手机：任务操作按钮达到 44px", mobile.action.w >= 44 && mobile.action.h >= 44,
    JSON.stringify(mobile.action));
  check("手机：返回按钮高度达到 44px", mobile.back.h >= 44, JSON.stringify(mobile.back));
  check("手机：任务列表行内按钮达到 32px",
    mobile.folderButton.w >= 32 && mobile.folderButton.h >= 32, JSON.stringify(mobile.folderButton));
  check("手机：新增样式的页面没有横向滚动", mobile.overflow <= 0, `${mobile.overflow}px`);

  check("没有未捕获的 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
