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

const LONG_TEXT = "这是一条比较长的任务内容用来测试正文宽度";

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

  const seed = () => page.evaluate(text => {
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "a", text, done: false, priority: "medium", due: "", repeat: "none", seriesId: "a", folderId: "", order: 0 },
      { id: "b", text: "第二个任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "b", folderId: "", order: 1 },
      { id: "c", text: "第三个任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "c", folderId: "", order: 2 },
    ]));
    localStorage.setItem("vibe-todo-folders", JSON.stringify([]));
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  }, LONG_TEXT);

  // ---------- 10. 窄屏正文与操作菜单 ----------
  await page.setViewport({ width: 320, height: 800, deviceScaleFactor: 1, isMobile: true });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await seed();
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => { document.body.dataset.tab = "tasks"; });

  const narrow = await page.evaluate(() => {
    const text = document.querySelector('#taskList li[data-id="a"] .text');
    const rect = text.getBoundingClientRect();
    const lineHeight = parseFloat(getComputedStyle(text).lineHeight) || 22;
    const edit = document.querySelector('#taskList li[data-id="a"] .task-action:not(.task-more)');
    const more = document.querySelector('#taskList li[data-id="a"] .task-more');
    return {
      textWidth: Math.round(rect.width),
      textHeight: Math.round(rect.height),
      lines: Math.round(rect.height / lineHeight),
      editDisplay: edit ? getComputedStyle(edit).display : "missing",
      moreDisplay: more ? getComputedStyle(more).display : "missing",
      moreSize: more ? { w: Math.round(more.getBoundingClientRect().width), h: Math.round(more.getBoundingClientRect().height) } : null,
    };
  });
  check("320px：正文宽度明显增加", narrow.textWidth >= 100, JSON.stringify(narrow));
  check("320px：长文不再折成 5 行", narrow.lines <= 4, `${narrow.lines} 行 / ${narrow.textHeight}px`);
  check("320px：直接显示的编辑/删除已收起", narrow.editDisplay === "none", narrow.editDisplay);
  check("320px：出现更多操作按钮", narrow.moreDisplay !== "none", narrow.moreDisplay);
  check("320px：更多操作按钮达到 44px",
    narrow.moreSize && narrow.moreSize.w >= 44 && narrow.moreSize.h >= 44,
    JSON.stringify(narrow.moreSize));

  const menu = await page.evaluate(() => {
    const more = document.querySelector('#taskList li[data-id="a"] .task-more');
    if (!more) return { missing: true };
    more.click();
    const li = document.querySelector('#taskList li[data-id="a"]');
    const panel = li.querySelector(".task-menu");
    const items = [...panel.querySelectorAll("button")];
    return {
      open: li.classList.contains("menu-open"),
      expanded: more.getAttribute("aria-expanded"),
      visible: getComputedStyle(panel).display !== "none",
      labels: items.map(b => b.textContent),
      heights: items.map(b => Math.round(b.getBoundingClientRect().height)),
    };
  });
  check("更多菜单能打开", menu.open && menu.visible && menu.expanded === "true", JSON.stringify(menu));
  check("菜单包含排序、编辑、删除",
    JSON.stringify(menu.labels) === JSON.stringify(["上移", "下移", "编辑", "删除"]),
    JSON.stringify(menu.labels));
  check("菜单项高度达到 44px", (menu.heights || []).length > 0 && menu.heights.every(h => h >= 44), JSON.stringify(menu.heights));

  const editFromMenu = await page.evaluate(() => {
    const li = document.querySelector('#taskList li[data-id="a"]');
    const open = li.querySelector(".task-more");
    if (!open) return { editing: false, value: "" };
    open.click();
    [...li.querySelectorAll(".task-menu button")].find(b => b.textContent === "编辑").click();
    const editing = Boolean(document.querySelector("#taskList .edit-text"));
    const value = editing ? document.querySelector("#taskList .edit-text").value : "";
    if (editing) {
      document.querySelector("#taskList .edit-text")
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    }
    return { editing, value };
  });
  check("从菜单能进入编辑", editFromMenu.editing && editFromMenu.value === LONG_TEXT, JSON.stringify(editFromMenu));

  // ---------- 11. 移动端排序 ----------
  const moveDown = await page.evaluate(() => {
    const li = document.querySelector('#taskList li[data-id="b"]');
    const open = li.querySelector(".task-more");
    if (!open) return { order: {}, dom: [], stillOpen: false };
    open.click();
    [...li.querySelectorAll(".task-menu button")].find(b => b.textContent === "下移").click();
    const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    const byId = id => tasks.find(t => t.id === id).order;
    return {
      order: { a: byId("a"), b: byId("b"), c: byId("c") },
      dom: [...document.querySelectorAll("#taskList li")].map(el => el.dataset.id),
      stillOpen: Boolean(document.querySelector("#taskList li.menu-open")),
    };
  });
  check("手机菜单下移会写入顺序",
    moveDown.order.a < moveDown.order.c && moveDown.order.c < moveDown.order.b,
    JSON.stringify(moveDown));
  check("下移后列表顺序同步", JSON.stringify(moveDown.dom) === JSON.stringify(["a", "c", "b"]),
    JSON.stringify(moveDown.dom));
  check("执行操作后菜单自动收起", !moveDown.stillOpen);

  const moveUp = await page.evaluate(() => {
    const li = document.querySelector('#taskList li[data-id="b"]');
    const open = li.querySelector(".task-more");
    if (!open) return { dom: [] };
    open.click();
    [...li.querySelectorAll(".task-menu button")].find(b => b.textContent === "上移").click();
    return {
      dom: [...document.querySelectorAll("#taskList li")].map(el => el.dataset.id),
    };
  });
  check("手机菜单上移能恢复顺序", JSON.stringify(moveUp.dom) === JSON.stringify(["a", "b", "c"]),
    JSON.stringify(moveUp.dom));

  // 390px 正文也应该更宽
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => { document.body.dataset.tab = "tasks"; });
  const wide = await page.evaluate(() =>
    Math.round(document.querySelector('#taskList li[data-id="a"] .text').getBoundingClientRect().width));
  check("390px：正文宽度明显增加", wide >= 150, `${wide}px`);

  // ---------- 桌面保持原样 ----------
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.reload({ waitUntil: "load" });
  const desktop = await page.evaluate(() => {
    const more = document.querySelector('#taskList li[data-id="a"] .task-more');
    const edit = document.querySelector('#taskList li[data-id="a"] .task-action:not(.task-more)');
    const menu = document.querySelector('#taskList li[data-id="a"] .task-menu');
    return {
      more: more ? getComputedStyle(more).display : "missing",
      edit: edit ? getComputedStyle(edit).display : "missing",
      menu: menu ? getComputedStyle(menu).display : "missing",
      textWidth: Math.round(document.querySelector('#taskList li[data-id="a"] .text').getBoundingClientRect().width),
    };
  });
  check("桌面：更多按钮隐藏", desktop.more === "none", desktop.more);
  check("桌面：编辑/删除仍直接显示", desktop.edit !== "none", desktop.edit);
  check("桌面：菜单默认隐藏", desktop.menu === "none", desktop.menu);

  // ---------- 12. 极矮视口 ----------
  const normal = await page.evaluate(() => {
    window.scrollTo(0, 99999);
    return {
      overflow: getComputedStyle(document.body).overflowY,
      scrollY: window.scrollY,
      docHeight: document.documentElement.scrollHeight,
      viewport: window.innerHeight,
    };
  });
  check("正常桌面仍固定一屏",
    normal.overflow === "hidden" && normal.scrollY === 0,
    JSON.stringify(normal));

  await page.setViewport({ width: 1200, height: 300, deviceScaleFactor: 1 });
  await page.reload({ waitUntil: "load" });
  const short = await page.evaluate(async () => {
    const before = {
      overflow: getComputedStyle(document.body).overflowY,
      docHeight: document.documentElement.scrollHeight,
      viewport: window.innerHeight,
    };
    window.scrollTo(0, 99999);
    await new Promise(resolve => setTimeout(resolve, 50));
    const last = document.querySelector("#taskList li:last-child").getBoundingClientRect();
    return {
      ...before,
      scrollY: window.scrollY,
      lastBottom: Math.round(last.bottom),
      viewportAfter: window.innerHeight,
    };
  });
  check("极矮视口允许整页滚动", short.overflow !== "hidden" && short.docHeight > short.viewport,
    JSON.stringify(short));
  check("极矮视口能滚到列表底部", short.scrollY > 0 && short.lastBottom <= short.viewportAfter + 1,
    JSON.stringify(short));

  check("没有未捕获的 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(error => {
  console.error("测试脚本出错：", error);
  process.exit(2);
});
