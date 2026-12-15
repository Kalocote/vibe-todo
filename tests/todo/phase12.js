const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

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
      { id: "a", text: "苹果任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "a", folderId: "", order: 0 },
      { id: "b", text: "香蕉任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "b", folderId: "", order: 1 },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });
  await page.click("#searchToggle");

  // 连续输入两次：输入框和清除按钮要立刻更新，但列表要等用户停手后再重绘
  const immediate = await page.evaluate(() => {
    const input = document.querySelector("#searchInput");
    const type = value => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    type("苹");
    type("苹果");
    return {
      value: input.value,
      clearHidden: document.querySelector("#searchClear").hidden,
      rows: document.querySelectorAll("#taskList li").length,
    };
  });
  check("搜索防抖：输入框立刻显示最新关键词", immediate.value === "苹果", immediate.value);
  check("搜索防抖：清除按钮立刻出现", immediate.clearHidden === false, String(immediate.clearHidden));
  check("搜索防抖：连续输入时列表不立刻重绘", immediate.rows === 2, `${immediate.rows} 行`);

  await new Promise(resolve => setTimeout(resolve, 350));
  const settled = await page.evaluate(() => ({
    rows: document.querySelectorAll("#taskList li").length,
    text: document.querySelector("#taskList li .text").textContent,
  }));
  check("搜索防抖：停手后列表才按关键词过滤",
    settled.rows === 1 && settled.text.includes("苹果"), JSON.stringify(settled));

  await page.click("#searchClear");
  const cleared = await page.evaluate(() => ({
    value: document.querySelector("#searchInput").value,
    rows: document.querySelectorAll("#taskList li").length,
  }));
  check("搜索防抖：点清除后立刻恢复完整列表",
    cleared.value === "" && cleared.rows === 2, JSON.stringify(cleared));

  check("搜索防抖：没有未捕获的 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
