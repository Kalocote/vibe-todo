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
      { id: "t1", text: "假主题任务", done: false, priority: "medium", due: "",
        repeat: "none", seriesId: "t1", folderId: "", order: 0 },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  await page.click("#settingsBtn");
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 3000 });
  const initial = await page.evaluate(() => ({
    checked: document.querySelector("#settingDark").checked,
    dark: document.documentElement.classList.contains("dark"),
  }));
  check("前置：浅色主题下设置弹窗复选框未选中",
    initial.checked === false && initial.dark === false, JSON.stringify(initial));

  await page.evaluate(() => {
    localStorage.setItem("vibe-theme", "dark");
    window.dispatchEvent(new StorageEvent("storage", {
      key: "vibe-theme", oldValue: "light", newValue: "dark",
    }));
  });
  await page.waitForFunction(
    () => document.querySelector("#settingDark").checked === true,
    { timeout: 1500 },
  ).catch(() => {});

  const toDark = await page.evaluate(() => ({
    checked: document.querySelector("#settingDark").checked,
    dark: document.documentElement.classList.contains("dark"),
  }));
  check("弹窗打开时其他标签页切深色，复选框跟着变",
    toDark.checked === true && toDark.dark === true, JSON.stringify(toDark));

  // 重新以深色打开，才能测反方向；否则复选框本来就是 false
  await page.evaluate(() => localStorage.setItem("vibe-theme", "dark"));
  await page.reload({ waitUntil: "load" });
  await page.click("#settingsBtn");
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 3000 });
  const darkInitial = await page.evaluate(() => ({
    checked: document.querySelector("#settingDark").checked,
    dark: document.documentElement.classList.contains("dark"),
  }));
  check("前置：深色主题下设置弹窗复选框已选中",
    darkInitial.checked === true && darkInitial.dark === true, JSON.stringify(darkInitial));

  await page.evaluate(() => {
    localStorage.setItem("vibe-theme", "light");
    window.dispatchEvent(new StorageEvent("storage", {
      key: "vibe-theme", oldValue: "dark", newValue: "light",
    }));
  });
  await page.waitForFunction(
    () => document.querySelector("#settingDark").checked === false,
    { timeout: 1500 },
  ).catch(() => {});

  const toLight = await page.evaluate(() => ({
    checked: document.querySelector("#settingDark").checked,
    dark: document.documentElement.classList.contains("dark"),
  }));
  check("弹窗打开时其他标签页切浅色，复选框跟着变",
    toLight.checked === false && toLight.dark === false, JSON.stringify(toLight));

  check("phase37：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
