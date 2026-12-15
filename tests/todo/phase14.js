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
  await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", "[]");
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  async function openTextModal() {
    await page.evaluate(() => {
      setTimeout(() => window.askText("输入弹窗无障碍测试", "", "输入名称"), 0);
    });
    await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  }

  async function closeModal() {
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#modal").hidden, { timeout: 5000 });
  }

  await openTextModal();
  const initial = await page.evaluate(() => {
    const input = document.querySelector("#modalInput");
    return {
      labelledby: input.getAttribute("aria-labelledby"),
      invalid: input.getAttribute("aria-invalid"),
      describedby: input.getAttribute("aria-describedby"),
    };
  });
  check("输入弹窗：输入框关联弹窗标题作为标签",
    initial.labelledby === "modalTitle", JSON.stringify(initial));
  check("输入弹窗：初始状态明确标记未出错",
    initial.invalid === "false", JSON.stringify(initial));
  check("输入弹窗：初始状态没有错误说明",
    !initial.describedby || !initial.describedby.includes("modalError"), JSON.stringify(initial));

  await page.type("#modalInput", "   ");
  await page.click("#modalOk");
  await page.waitForFunction(() => !document.querySelector("#modalError").hidden, { timeout: 5000 });
  const errored = await page.evaluate(() => {
    const input = document.querySelector("#modalInput");
    return {
      invalid: input.getAttribute("aria-invalid"),
      describedby: (input.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean),
      errorRole: document.querySelector("#modalError").getAttribute("role"),
    };
  });
  check("输入弹窗：报错时输入框标记 aria-invalid=true",
    errored.invalid === "true", JSON.stringify(errored));
  check("输入弹窗：报错时输入框关联错误文本",
    errored.describedby.includes("modalError"), JSON.stringify(errored));
  check("输入弹窗：错误文本仍是 role=alert",
    errored.errorRole === "alert", JSON.stringify(errored));

  await page.type("#modalInput", "有效名称");
  await new Promise(resolve => setTimeout(resolve, 100));
  const corrected = await page.evaluate(() => {
    const input = document.querySelector("#modalInput");
    return {
      value: input.value,
      invalid: input.getAttribute("aria-invalid"),
      describedby: input.getAttribute("aria-describedby"),
    };
  });
  check("输入弹窗：改正后立刻清除错误状态",
    corrected.invalid === "false" && !corrected.describedby, JSON.stringify(corrected));
  check("输入弹窗：改正不会丢掉已输入内容",
    corrected.value.includes("有效名称"), corrected.value);

  await closeModal();
  await openTextModal();
  const reopened = await page.evaluate(() => {
    const input = document.querySelector("#modalInput");
    return {
      value: input.value,
      invalid: input.getAttribute("aria-invalid"),
      describedby: input.getAttribute("aria-describedby"),
    };
  });
  check("输入弹窗：重开后不残留上次错误状态",
    reopened.value === "" && reopened.invalid === "false" && !reopened.describedby,
    JSON.stringify(reopened));
  await closeModal();

  check("输入弹窗无障碍：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
