const fs = require("fs");
const os = require("os");
const path = require("path");
const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }


(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();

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

  // ---------- 26. 导入文件大小上限 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, [{
      id: "t1", text: "原来的任务", done: false, priority: "medium",
      due: "", repeat: "none", seriesId: "t1", folderId: "", order: 0,
    }], []);

    const bigFile = path.join(os.tmpdir(), "vibe-todo-too-big.json");
    // 略大于 5MB，内容不需要是合法任务结构：大小检查应该先拦住
    fs.writeFileSync(bigFile, "{" + "\"x\":\"" + "a".repeat(5 * 1024 * 1024 + 32) + "\"}");

    await page.click("#settingsBtn");
    await waitModal(page);
    const input = await page.$("#importFile");
    await input.uploadFile(bigFile);
    await page.waitForFunction(() => {
      const msg = document.querySelector("#modalMessage");
      return msg && !msg.hidden && msg.textContent.includes("5MB");
    }, { timeout: 5000 });

    const blocked = await page.evaluate(() => ({
      title: document.querySelector("#modalTitle").textContent,
      message: document.querySelector("#modalMessage").textContent,
      tasks: window.VibeTestState.tasks().map(t => t.text),
    }));
    check("超大导入文件被拦下", blocked.title.includes("太大") || blocked.message.includes("5MB"),
      JSON.stringify(blocked));
    check("超大导入不会覆盖现有任务", blocked.tasks.length === 1 && blocked.tasks[0] === "原来的任务",
      JSON.stringify(blocked.tasks));
    check("导入大小限制：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

    fs.unlinkSync(bigFile);
    await page.close();
  }

  // ---------- 27. 弹窗无障碍细节 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, [], []);

    // 确认弹窗：aria-describedby 指向可见说明
    page.evaluate(() => { setTimeout(() => window.askConfirm("删除任务", "这条会被删除。", "删除"), 0); });
    await waitModal(page);
    const confirmDialog = await page.evaluate(() => {
      const card = document.querySelector(".modal-card");
      const describedby = card.getAttribute("aria-describedby") || "";
      const ids = describedby.split(/\s+/).filter(Boolean);
      const pointsToMessage = ids.includes("modalMessage");
      const message = document.querySelector("#modalMessage");
      return {
        describedby,
        pointsToMessage,
        messageHidden: message.hidden,
        messageText: message.textContent,
      };
    });
    check("确认弹窗有 aria-describedby 指向说明", confirmDialog.pointsToMessage && !confirmDialog.messageHidden,
      JSON.stringify(confirmDialog));
    await page.click("#modalCancel");
    await page.waitForFunction(() => document.querySelector("#modal").hidden);

    // 输入弹窗报错：错误信息要能被读屏软件感知
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll("button")].find(b => b.textContent.includes("新建任务列表"));
      if (!btn) throw new Error("没找到新建任务列表按钮: " + [...document.querySelectorAll('button')].map(b=>b.textContent.trim()).join('|'));
      btn.click();
    });
    await waitModal(page);
    await page.type("#modalInput", "   ");
    await page.click("#modalOk");
    await page.waitForFunction(() => !document.querySelector("#modalError").hidden);
    const errorState = await page.evaluate(() => {
      const err = document.querySelector("#modalError");
      const card = document.querySelector(".modal-card");
      const describedby = (card.getAttribute("aria-describedby") || "").split(/\s+/);
      return {
        role: err.getAttribute("role"),
        live: err.getAttribute("aria-live"),
        text: err.textContent,
        describedByError: describedby.includes("modalError"),
      };
    });
    check("错误信息有 role=alert", errorState.role === "alert", JSON.stringify(errorState));
    check("弹窗报错时 aria-describedby 包含错误信息", errorState.describedByError, JSON.stringify(errorState));
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#modal").hidden);
    check("弹窗无障碍：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 28. 编辑时重绘不丢焦点 ----------
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 800 });
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, [{
      id: "t1", text: "正在编辑的任务", done: false, priority: "medium",
      due: "", repeat: "none", seriesId: "t1", folderId: "", order: 0,
    }], []);

    await page.evaluate(() => {
      document.querySelector(".task-more").click();
      const btn = [...document.querySelectorAll(".task-menu-item")].find(b => b.textContent.includes("编辑"));
      btn.click();
    });
    await page.waitForSelector(".edit-text");
    await page.evaluate(() => {
      const el = document.querySelector(".edit-text");
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    await page.keyboard.type("补充");

    // 模拟别的标签页真的改了数据：会触发 render()，但不该把焦点抢走
    await page.evaluate(() => {
      const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
      const list = JSON.parse(snap.tasks);
      list.push({
        id: "other-tab-1", text: "别的标签页的任务", done: false, priority: "medium",
        due: "", repeat: "none", seriesId: "other-tab-1", folderId: "", order: 1,
        createdAt: null, completedAt: null,
      });
      snap.tasks = JSON.stringify(list);
      const next = JSON.stringify(snap);
      localStorage.setItem("vibe-todo-state", next);
      window.dispatchEvent(new StorageEvent("storage", {
        key: "vibe-todo-state", newValue: next, storageArea: localStorage,
      }));
    });
    await new Promise(r => setTimeout(r, 200));

    const afterSync = await page.evaluate(() => ({
      activeClass: document.activeElement ? document.activeElement.className : "",
      value: document.querySelector(".edit-text") ? document.querySelector(".edit-text").value : "",
    }));
    check("同步重绘后编辑内容还在（草稿不丢）", afterSync.value.includes("补充"), JSON.stringify(afterSync));
    check("同步重绘后焦点仍在编辑框", afterSync.activeClass.includes("edit-text"), JSON.stringify(afterSync));
    check("编辑焦点：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 29. 撤销提示停久一点，鼠标悬停时不消失 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, [{
      id: "t1", text: "要删除的任务", done: false, priority: "medium",
      due: "", repeat: "none", seriesId: "t1", folderId: "", order: 0,
    }], []);

    // 用“其他标签页真的改了数据”触发普通提示（不依赖内部函数名）
    let syncCount = 0;
    async function triggerToast() {
      await page.evaluate(n => {
        const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
        const list = JSON.parse(snap.tasks);
        const id = "other-tab-" + n;
        list.push({
          id, text: "别的标签页的任务", done: false, priority: "medium",
          due: "", repeat: "none", seriesId: id, folderId: "", order: list.length,
          createdAt: null, completedAt: null,
        });
        snap.tasks = JSON.stringify(list);
        const next = JSON.stringify(snap);
        localStorage.setItem("vibe-todo-state", next);
        window.dispatchEvent(new StorageEvent("storage", {
          key: "vibe-todo-state", newValue: next, storageArea: localStorage,
        }));
      }, ++syncCount);
      await page.waitForFunction(() => !document.querySelector("#toast").hidden, { timeout: 3000 });
    }

    // 普通提示：应该比原来的 5 秒更久
    await triggerToast();
    await new Promise(r => setTimeout(r, 6200));
    const stillVisible = await page.$eval("#toast", el => !el.hidden);
    check("普通提示至少停留 6 秒", stillVisible === true, String(stillVisible));

    // 悬停时暂停消失
    await page.waitForFunction(() => document.querySelector("#toast").hidden, { timeout: 5000 });
    await triggerToast();
    await page.hover("#toast");
    await new Promise(r => setTimeout(r, 8500));
    const hoveredStillVisible = await page.$eval("#toast", el => !el.hidden);
    check("鼠标悬停时提示不消失", hoveredStillVisible === true, String(hoveredStillVisible));

    // 移开后再消失
    await page.hover("body");
    await new Promise(r => setTimeout(r, 8500));
    const goneAfterLeave = await page.$eval("#toast", el => el.hidden);
    check("鼠标移开后提示会消失", goneAfterLeave === true, String(goneAfterLeave));
    check("提示计时：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 30. 拖拽提示文案更清楚 ----------
  {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, [{
      id: "t1", text: "拖我", done: false, priority: "medium",
      due: "", repeat: "none", seriesId: "t1", folderId: "", order: 0,
    }], []);
    const hint = await page.$eval(".drag-handle", el => el.title);
    check("拖拽手柄提示包含键盘说明", hint.includes("上下方向键"), hint);
    check("拖拽手柄提示更清楚（提到按住/拖动）", hint.includes("拖动") && (hint.includes("按住") || hint.includes("拖拽")), hint);
    await page.close();
  }

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
