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

  async function waitModal(page) {
    await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
  }

  async function seed(page, tasks, folders) {
    await page.evaluate((tasks, folders) => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-tasks", JSON.stringify(tasks));
      localStorage.setItem("vibe-todo-folders", JSON.stringify(folders));
      localStorage.setItem("vibe-todo-sort", "auto");
      localStorage.setItem("vibe-theme", "light");
    }, tasks, folders);
    await page.reload({ waitUntil: "load" });
  }

  // ---------- 17. 导出兼容性 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, [{
      id: "t1", text: "导出任务", done: false, priority: "high",
      due: "", repeat: "none", seriesId: "t1", folderId: "", order: 0,
    }], []);

    const exported = await page.evaluate(async () => {
      const seen = {};
      const originalClick = HTMLAnchorElement.prototype.click;
      const originalRevoke = URL.revokeObjectURL;
      let revoked = false;

      HTMLAnchorElement.prototype.click = function () {
        seen.connected = this.isConnected;
        seen.parent = this.parentNode ? this.parentNode.tagName : null;
        seen.download = this.download;
        seen.href = this.href.slice(0, 5);
        seen.anchorsInPage = document.querySelectorAll("a[download]").length;
      };
      URL.revokeObjectURL = function (url) {
        revoked = true;
        return originalRevoke.call(URL, url);
      };

      await exportTasks();
      const immediate = {
        revoked,
        anchorsLeft: document.querySelectorAll("a[download]").length,
      };
      await new Promise(resolve => setTimeout(resolve, 1200));

      HTMLAnchorElement.prototype.click = originalClick;
      URL.revokeObjectURL = originalRevoke;
      return { seen, immediate, revokedAfter: revoked };
    });

    check("导出：锚点点击时在文档里", exported.seen.connected === true && exported.seen.parent === "BODY",
      JSON.stringify(exported.seen));
    check("导出：文件名是「我的任务-日期.json」",
      /^我的任务-\d{4}-\d{2}-\d{2}\.json$/.test(exported.seen.download || ""), exported.seen.download);
    check("导出：使用 blob URL", exported.seen.href === "blob:", exported.seen.href);
    check("导出：链接点击后移除", exported.immediate.anchorsLeft === 0, String(exported.immediate.anchorsLeft));
    check("导出：URL 不在点击后立刻回收", exported.immediate.revoked === false, String(exported.immediate.revoked));
    check("导出：URL 稍后回收", exported.revokedAfter === true, String(exported.revokedAfter));
    check("导出：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 19a. 设置 → 空导出提示 → 回到设置 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, [], []);

    await page.click("#settingsBtn");
    await waitModal(page);
    await page.click("#exportBtn");
    await page.waitForFunction(() => document.querySelector("#modalTitle").textContent === "没有可导出的任务");
    await page.click("#modalOk");
    await new Promise(r => setTimeout(r, 30));

    const restored = await page.evaluate(() => ({
      open: !document.querySelector("#modal").hidden,
      title: document.querySelector("#modalTitle").textContent,
      settingsVisible: !document.querySelector("#modalSettings").hidden,
      active: document.activeElement && document.activeElement.id,
    }));
    check("空导出提示关闭后回到设置", restored.open && restored.title === "设置" && restored.settingsVisible,
      JSON.stringify(restored));
    check("空导出提示关闭后焦点回到导出按钮", restored.active === "exportBtn", restored.active);

    await page.click("#modalOk");
    await new Promise(r => setTimeout(r, 20));
    const closed = await page.evaluate(() => ({
      hidden: document.querySelector("#modal").hidden,
      active: document.activeElement && document.activeElement.id,
    }));
    check("关闭设置后焦点回到设置按钮", closed.hidden && closed.active === "settingsBtn",
      JSON.stringify(closed));
    check("设置恢复：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 19b. 设置 → 导入取消：数据不变、回到设置 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, [{
      id: "t-old", text: "老任务", done: false, priority: "medium",
      due: "", repeat: "none", seriesId: "t-old", folderId: "f-old", order: 0,
    }], [{ id: "f-old", name: "老列表" }]);

    await page.click("#settingsBtn");
    await waitModal(page);
    await page.evaluate(() => {
      document.querySelector("#importBtn").focus();
      const payload = {
        format: "vibe-todo",
        version: 2,
        folders: [{ id: "f-new", name: "新列表" }],
        tasks: [{ text: "不该导入", done: false, priority: "low", folderId: "f-new" }],
      };
      window.importTasks(new File([JSON.stringify(payload)], "cancel.json", { type: "application/json" }));
    });
    await page.waitForFunction(() => document.querySelector("#modalTitle").textContent === "导入任务");
    await page.click("#modalCancel");
    await new Promise(r => setTimeout(r, 30));

    const after = await page.evaluate(() => {
      const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
      const folders = JSON.parse(localStorage.getItem("vibe-todo-folders"));
      return {
        modalOpen: !document.querySelector("#modal").hidden,
        title: document.querySelector("#modalTitle").textContent,
        active: document.activeElement && document.activeElement.id,
        texts: tasks.map(t => t.text),
        folderIds: folders.map(f => f.id),
      };
    });
    check("取消导入后数据不变", after.texts.join(",") === "老任务", JSON.stringify(after.texts));
    check("取消导入不会偷偷加入新任务列表", after.folderIds.join(",") === "f-old", JSON.stringify(after.folderIds));
    check("取消导入后回到设置", after.modalOpen && after.title === "设置", JSON.stringify(after));
    check("取消导入后焦点回到导入按钮", after.active === "importBtn", after.active);

    await page.click("#modalOk");
    await new Promise(r => setTimeout(r, 20));
    const closed = await page.evaluate(() => ({
      hidden: document.querySelector("#modal").hidden,
      active: document.activeElement && document.activeElement.id,
    }));
    check("取消导入后关闭设置，焦点回到设置按钮",
      closed.hidden && closed.active === "settingsBtn", JSON.stringify(closed));
    check("导入取消：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 18 + 19c. 导入完成可撤销、设置恢复、提示在弹窗之上 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, [{
      id: "t-old", text: "老任务", done: false, priority: "medium",
      due: "", repeat: "none", seriesId: "t-old", folderId: "f-old", order: 0,
    }], [{ id: "f-old", name: "老列表" }]);

    await page.click("#settingsBtn");
    await waitModal(page);
    await page.evaluate(() => {
      document.querySelector("#importBtn").focus();
      const payload = {
        format: "vibe-todo",
        version: 2,
        folders: [{ id: "f-new", name: "新列表" }],
        tasks: [{ text: "导入任务", done: false, priority: "high", folderId: "f-new" }],
      };
      window.importTasks(new File([JSON.stringify(payload)], "tasks.json", { type: "application/json" }));
    });
    await page.waitForFunction(() => document.querySelector("#modalTitle").textContent === "导入任务");
    await page.click('#modalChoices input[value="replace"]');
    await page.click("#modalOk");
    await page.waitForFunction(() => document.querySelector("#toastText").textContent.includes("已导入"));

    const imported = await page.evaluate(() => {
      const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
      const folders = JSON.parse(localStorage.getItem("vibe-todo-folders"));
      const toast = document.querySelector("#toast");
      const modal = document.querySelector("#modal");
      return {
        texts: tasks.map(t => t.text),
        folderIds: folders.map(f => f.id),
        modalOpen: !modal.hidden,
        title: document.querySelector("#modalTitle").textContent,
        active: document.activeElement && document.activeElement.id,
        toastAboveModal: Number(getComputedStyle(toast).zIndex) > Number(getComputedStyle(modal).zIndex),
      };
    });
    check("导入后换成新任务", imported.texts.join(",") === "导入任务", JSON.stringify(imported.texts));
    check("替换导入后文件夹也换成文件中的",
      imported.folderIds.length === 1 && imported.folderIds[0] === "f-new",
      JSON.stringify(imported.folderIds));
    check("导入完成后设置面板回来", imported.modalOpen && imported.title === "设置", JSON.stringify(imported));
    check("导入完成后焦点回到导入按钮", imported.active === "importBtn", imported.active);
    check("导入提示显示在设置弹窗之上", imported.toastAboveModal === true, String(imported.toastAboveModal));

    // 在设置仍然打开时点撤销
    await page.click("#toastAction");
    await new Promise(r => setTimeout(r, 50));
    const undone = await page.evaluate(() => {
      const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
      const folders = JSON.parse(localStorage.getItem("vibe-todo-folders"));
      return {
        texts: tasks.map(t => t.text),
        folderIds: folders.map(f => f.id),
        toastHidden: document.querySelector("#toast").hidden,
        modalOpen: !document.querySelector("#modal").hidden,
      };
    });
    check("撤销导入恢复原任务", undone.texts.join(",") === "老任务", JSON.stringify(undone.texts));
    check("撤销导入恢复原任务列表", undone.folderIds.join(",") === "f-old", JSON.stringify(undone.folderIds));
    check("撤销后提示收起", undone.toastHidden === true, String(undone.toastHidden));
    check("撤销后设置面板仍在", undone.modalOpen === true, String(undone.modalOpen));

    await page.click("#modalOk");
    await new Promise(r => setTimeout(r, 20));
    const closed = await page.evaluate(() => ({
      hidden: document.querySelector("#modal").hidden,
      active: document.activeElement && document.activeElement.id,
    }));
    check("导入撤销后关闭设置，焦点回到设置按钮",
      closed.hidden && closed.active === "settingsBtn", JSON.stringify(closed));
    check("导入撤销：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
