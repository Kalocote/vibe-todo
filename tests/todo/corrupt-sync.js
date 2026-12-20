const fs = require("fs");
const path = require("path");
const helpers = require("./helpers.js");

const ROOT = path.resolve(__dirname, "../..");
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
      { id: "s1", text: "假同步任务", done: false, priority: "medium",
        due: "", repeat: "none", seriesId: "s1", folderId: "", order: 0 },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  const broken = "{ 假损坏数据";
  await page.evaluate((bad) => {
    localStorage.setItem("vibe-todo-tasks", bad);
    window.dispatchEvent(new StorageEvent("storage", { key: "vibe-todo-tasks" }));
  }, broken);

  await page.waitForFunction(() =>
    document.querySelector("#toastText").textContent.includes("损坏"), { timeout: 3000 });

  const synced = await page.evaluate(() => ({
    text: document.querySelector("#toastText").textContent,
    backup: localStorage.getItem("vibe-todo-tasks-broken"),
    ids: [...document.querySelectorAll("#taskList li[data-id]")].map(li => li.dataset.id),
  }));
  check("同步到损坏数据时明确提示损坏，而不是普通同步提示",
    synced.text.includes("损坏") && !synced.text.includes("已同步其他标签页的改动"),
    JSON.stringify(synced.text));
  check("同步到损坏数据时原文被备份",
    synced.backup === broken, String(synced.backup));
  check("损坏数据不会留下幽灵任务",
    synced.ids.length === 0, JSON.stringify(synced.ids));

  check("corrupt-sync：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
