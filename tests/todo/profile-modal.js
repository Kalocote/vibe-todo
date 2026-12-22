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
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-tasks", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  });
  await page.reload({ waitUntil: "load" });

  await page.click("#profileBtn");
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  const opened = await page.evaluate(() => ({
    title: document.querySelector("#modalTitle").textContent,
    message: document.querySelector("#modalMessage").textContent,
    cancelHidden: document.querySelector("#modalCancel").hidden,
    okText: document.querySelector("#modalOk").textContent,
    focused: document.activeElement && document.activeElement.id,
  }));

  check("本地用户弹窗标题正确", opened.title === "本地用户", opened.title);
  check("本地用户弹窗说明不联网、只存本地、清理数据会删除",
    opened.message.includes("不联网") &&
    opened.message.includes("只保存在当前浏览器里") &&
    opened.message.includes("清理浏览器数据会一起删除"),
    opened.message);
  check("说明弹窗只有确定按钮且焦点在按钮上",
    opened.cancelHidden === true && opened.okText === "确定" && opened.focused === "modalOk",
    JSON.stringify(opened));

  await page.click("#modalOk");
  const closedByOk = await page.evaluate(() => document.querySelector("#modal").hidden);
  check("点确定能关闭本地用户弹窗", closedByOk, closedByOk ? "" : "弹窗未关闭");

  await page.click("#profileBtn");
  await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  await page.keyboard.press("Escape");
  const closedByEscape = await page.evaluate(() => document.querySelector("#modal").hidden);
  check("Escape 也能关闭本地用户弹窗", closedByEscape, closedByEscape ? "" : "弹窗未关闭");

  check("profile-modal：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})();
