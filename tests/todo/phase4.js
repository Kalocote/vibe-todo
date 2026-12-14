const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const os = require("os");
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

  // ---------- 13. localStorage 不可用 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.evaluateOnNewDocument(() => {
      const bad = () => { throw new Error("SecurityError: storage disabled"); };
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get() {
          return {
            getItem: bad,
            setItem: bad,
            removeItem: bad,
            clear: bad,
            key: bad,
            get length() { return 0; },
          };
        }
      });
    });
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

    const state = await page.evaluate(() => ({
      hasList: Boolean(document.querySelector("#taskList")),
      title: document.querySelector("#listTitle")?.textContent,
      hint: document.querySelector("#hint")?.textContent || "",
      toast: document.querySelector("#toast")?.textContent || "",
      themeBtn: document.querySelector("#themeBtn")?.textContent || "",
    }));
    check("存储不可用：页面仍能渲染", state.hasList && state.title === "全部任务", JSON.stringify(state));
    check("存储不可用：有明确提示",
      (state.hint + state.toast).includes("存储") || (state.hint + state.toast).includes("不会保存") || (state.hint + state.toast).includes("内存"),
      `hint=${state.hint} | toast=${state.toast}`);

    // 添加任务应在内存里可用
    const added = await page.evaluate(() => {
      const input = document.querySelector("#taskInput");
      input.value = "内存任务";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      return {
        count: document.querySelectorAll("#taskList li:not(.empty)").length,
        text: document.querySelector("#taskList .text")?.textContent || "",
      };
    });
    check("存储不可用：仍可添加任务", added.count === 1 && added.text === "内存任务", JSON.stringify(added));

    // 主题切换不崩（theme.js 也要扛住）
    const theme = await page.evaluate(() => {
      const btn = document.querySelector("#themeBtn");
      btn.click();
      return { dark: document.body.classList.contains("dark"), btn: btn.textContent };
    });
    check("存储不可用：主题切换不崩", theme.dark === true && theme.btn === "浅色", JSON.stringify(theme));

    check("存储不可用：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 14. 添加后重置 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-sort", "auto");
      localStorage.setItem("vibe-theme", "light");
    });
    await page.reload({ waitUntil: "load" });

    const after = await page.evaluate(() => {
      const input = document.querySelector("#taskInput");
      const priority = document.querySelector("#prioritySelect");
      const due = document.querySelector("#dueInput");
      const repeat = document.querySelector("#repeatSelect");

      priority.value = "high";
      due.value = "2027-06-01";
      repeat.value = "daily";
      input.value = "重复任务";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

      return {
        text: input.value,
        priority: priority.value,
        due: due.value,
        repeat: repeat.value,
      };
    });
    check("添加后输入框清空", after.text === "", after.text);
    check("添加后优先级重置为中", after.priority === "medium", after.priority);
    check("添加后日期清空", after.due === "", after.due);
    check("添加后重复重置为不重复", after.repeat === "none", after.repeat);

    // 连续添加不应意外继承重复
    const second = await page.evaluate(() => {
      const input = document.querySelector("#taskInput");
      input.value = "普通任务";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
      return tasks.map(t => ({ text: t.text, repeat: t.repeat, priority: t.priority }));
    });
    check("连续添加第二条不会继承重复/优先级",
      second.length === 2 && second[1].repeat === "none" && second[1].priority === "medium",
      JSON.stringify(second));

    check("添加重置：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 15. 多标签页同步 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-tasks", JSON.stringify([
        { id: "a", text: "原任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "a", folderId: "", order: 0 }
      ]));
      localStorage.setItem("vibe-todo-folders", JSON.stringify([]));
      localStorage.setItem("vibe-todo-sort", "auto");
    });
    await page.reload({ waitUntil: "load" });

    // 模拟另一个标签页改了 localStorage
    const synced = await page.evaluate(() => {
      const other = JSON.stringify([
        { id: "b", text: "别的标签页加的", done: false, priority: "high", due: "", repeat: "none", seriesId: "b", folderId: "", order: 0 }
      ]);
      localStorage.setItem("vibe-todo-tasks", other);
      window.dispatchEvent(new StorageEvent("storage", {
        key: "vibe-todo-tasks",
        newValue: other,
        storageArea: localStorage,
      }));
      return new Promise(resolve => setTimeout(() => {
        resolve({
          texts: [...document.querySelectorAll("#taskList .text")].map(el => el.textContent),
          toast: document.querySelector("#toastText")?.textContent || "",
        });
      }, 50));
    });
    check("storage 事件后刷新列表", JSON.stringify(synced.texts) === JSON.stringify(["别的标签页加的"]),
      JSON.stringify(synced.texts));
    check("storage 事件后有同步提示", synced.toast.includes("同步") || synced.toast.includes("其他"),
      synced.toast);

    check("多标签同步：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 16. 文本长度与配额 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-sort", "auto");
      localStorage.setItem("vibe-theme", "light");
    });
    await page.reload({ waitUntil: "load" });

    const limits = await page.evaluate(() => {
      const input = document.querySelector("#taskInput");
      return {
        maxLength: input.maxLength,
        hasMax: input.hasAttribute("maxlength"),
      };
    });
    check("任务输入框有限制长度", limits.hasMax && limits.maxLength > 0 && limits.maxLength <= 500,
      JSON.stringify(limits));

    // 导入超长文本应被截断
    const longText = "长".repeat(800);
    const importFile = path.join(os.tmpdir(), "vibe-todo-phase4-long.json");
    fs.writeFileSync(importFile, JSON.stringify({ tasks: [{ text: longText }] }));
    const input = await page.$("#importFile");
    await input.uploadFile(importFile);
    await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
    await page.click("#modalOk");
    await page.waitForFunction(() => {
      const raw = localStorage.getItem("vibe-todo-tasks");
      if (!raw) return false;
      try { return JSON.parse(raw).length === 1; } catch { return false; }
    }, { timeout: 5000 });
    await new Promise(r => setTimeout(r, 80));

    const imported = await page.evaluate(() => {
      const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
      return { len: tasks[0].text.length, text: tasks[0].text.slice(0, 2) };
    });
    check("导入超长文本被截断", imported.len > 0 && imported.len <= 500, JSON.stringify(imported));

    // 配额失败：应提示，且不把内存状态说成已保存
    const quota = await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (String(key).includes("vibe-todo-tasks") || String(key).includes("vibe-todo-folders")) {
          throw new Error("QuotaExceededError");
        }
        return original.call(this, key, value);
      };
      const input = document.querySelector("#taskInput");
      input.value = "配额测试";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      return {
        toast: document.querySelector("#toastText")?.textContent || "",
        count: document.querySelectorAll("#taskList li:not(.empty)").length,
      };
    });
    check("配额失败时有提示", quota.toast.includes("保存失败") || quota.toast.includes("存储") || quota.toast.includes("未保存"),
      quota.toast);
    check("配额失败时任务仍在当前页面可见", quota.count >= 2, String(quota.count));

    check("长度/配额：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
