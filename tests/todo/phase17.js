const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const pageHtml = fs.readFileSync(path.join(ROOT, "todo/app.js"), "utf8");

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
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "a", text: "任务甲", done: false, priority: "medium", due: "", repeat: "none", seriesId: "a", folderId: "", order: 0 },
      { id: "b", text: "任务乙", done: false, priority: "medium", due: "", repeat: "none", seriesId: "b", folderId: "", order: 1 },
      { id: "c", text: "任务丙", done: true, priority: "medium", due: "", repeat: "none", seriesId: "c", folderId: "", order: 2 },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  // 未变化的行应该复用同一个 DOM 节点，而不是整表重建
  await page.evaluate(() => {
    window.__keptRow = document.querySelector('#taskList li[data-id="a"]');
  });
  await page.select("#sortMode", "manual");
  const reuse = await page.evaluate(() => ({
    same: document.querySelector('#taskList li[data-id="a"]') === window.__keptRow,
    order: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id).join(","),
  }));
  check("渲染：未变化任务复用同一行节点", reuse.same, JSON.stringify(reuse));
  check("渲染：顺序仍按任务 id 正确输出", reuse.order === "a,b,c", reuse.order);

  // 编辑中的行也应该复用节点，并且草稿不丢
  await page.evaluate(() => {
    document.querySelector('#taskList li[data-id="a"] .text')
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  await page.waitForFunction(() => Boolean(document.querySelector("#taskList li.editing")), { timeout: 5000 });
  await page.type("#taskList .edit-text", "（草稿）");
  await page.evaluate(() => {
    window.__keptEditRow = document.querySelector("#taskList li.editing");
  });
  await page.select("#sortMode", "auto");
  const editReuse = await page.evaluate(() => {
    const row = document.querySelector("#taskList li.editing");
    return {
      same: row === window.__keptEditRow,
      value: row ? row.querySelector(".edit-text").value : "",
    };
  });
  check("渲染：编辑行复用同一节点", editReuse.same, JSON.stringify(editReuse));
  check("渲染：编辑草稿不因复用而丢失",
    editReuse.value.includes("（草稿）"), editReuse.value);

  // 筛选掉的任务不应留下旧节点
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll(".filter[data-filter]")].find(b => b.dataset.filter === "done");
    btn.click();
  });
  const filtered = await page.evaluate(() => ({
    hasA: Boolean(document.querySelector('#taskList li[data-id="a"]')),
    hasC: Boolean(document.querySelector('#taskList li[data-id="c"]')),
  }));
  check("渲染：被筛掉的任务移除旧节点",
    !filtered.hasA && filtered.hasC, JSON.stringify(filtered));

  check("键控渲染：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  // 结构检查：不再整表 innerHTML 清空，两个行渲染函数支持传入可复用节点
  check("渲染入口不再整表 innerHTML 清空", !pageHtml.includes('list.innerHTML = ""'),
    "应改为按 id 复用/移除行节点");
  check("行渲染函数支持复用节点",
    /function renderTaskRow\(task,\s*\w+\)/.test(pageHtml) &&
    /function renderEditRow\(task,\s*\w+\)/.test(pageHtml),
    "普通行和编辑行都要能复用已有 li");

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
