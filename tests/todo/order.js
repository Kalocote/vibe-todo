const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];

function check(name, condition, extra) {
  results.push({ name, ok: Boolean(condition), extra });
}

async function main() {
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
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: process.env.PUPPETEER_ARGS ? process.env.PUPPETEER_ARGS.split(/\s+/).filter(Boolean) : [],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));

  const url = `http://127.0.0.1:${port}/todo.html`;
  const stored = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem("vibe-todo-tasks") || "[]"));
  const rows = () => page.evaluate(() => [...document.querySelectorAll("#taskList li")]
    .map(li => ({
      text: li.querySelector(".text") ? li.querySelector(".text").textContent : li.textContent,
      done: li.classList.contains("done"),
    })));
  const clickDone = text => page.evaluate(name => {
    const li = [...document.querySelectorAll("#taskList li")]
      .find(el => el.textContent.includes(name));
    li.querySelector("input[type=checkbox]").click();
  }, text);

  await page.goto(url, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "a", text: "未完成 A", done: false, priority: "high", due: "", repeat: "none", seriesId: "a", folderId: "", order: 0 },
      { id: "b", text: "未完成 B", done: false, priority: "low", due: "", repeat: "none", seriesId: "b", folderId: "", order: 1 },
      { id: "c", text: "已完成 C", done: true, priority: "high", due: "", repeat: "none", seriesId: "c", folderId: "", order: 2 },
      { id: "d", text: "已完成 D", done: true, priority: "low", due: "", repeat: "none", seriesId: "d", folderId: "", order: 3 },
    ]));
    localStorage.setItem("vibe-todo-sort", "manual");
  });
  await page.reload({ waitUntil: "load" });

  let list = await rows();
  check("手动排序：未完成在前、已完成在后",
    list.map(r => r.text).join(",") === "未完成 A,未完成 B,已完成 C,已完成 D",
    list.map(r => r.text).join(","));

  // 勾选未完成任务 → 立刻沉到未完成区之后
  await clickDone("未完成 A");
  list = await rows();
  check("手动排序：刚完成的任务离开未完成区",
    list.findIndex(r => r.text.includes("未完成 A")) >
    list.findIndex(r => r.text.includes("未完成 B")) &&
    list.some(r => r.text === "未完成 A" && r.done),
    list.map(r => `${r.text}${r.done ? "✓" : ""}`).join(" / "));

  check("手动排序：完成组内部仍按原顺序排",
    list.map(r => r.text).join(",") === "未完成 B,未完成 A,已完成 C,已完成 D",
    list.map(r => r.text).join(","));

  // 取消完成 → 回到未完成区
  await clickDone("未完成 A");
  list = await rows();
  check("取消完成后回到未完成区域",
    list.findIndex(r => r.text.includes("未完成 A")) <
    list.findIndex(r => r.text.includes("已完成 C")) &&
    list.some(r => r.text === "未完成 A" && !r.done),
    list.map(r => `${r.text}${r.done ? "✓" : ""}`).join(" / "));

  check("取消完成后不在列表最末尾",
    !list[list.length - 1].text.includes("未完成 A"),
    list.map(r => r.text).join(","));

  const data = await stored();
  check("勾选完成不会改写手动顺序值",
    data.find(t => t.id === "a").order === 0 &&
    data.find(t => t.id === "b").order === 1,
    data.map(t => `${t.id}:${t.order}`).join(","));

  check("没有未捕获的 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
