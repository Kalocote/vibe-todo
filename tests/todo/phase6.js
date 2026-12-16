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
    defaultViewport: { width: 1200, height: 900, deviceScaleFactor: 1 },
    args: process.env.PUPPETEER_ARGS ? process.env.PUPPETEER_ARGS.split(/\s+/).filter(Boolean) : [],
  });

  async function seed(page, tasks) {
    await page.evaluate(tasks => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-tasks", JSON.stringify(tasks));
      localStorage.setItem("vibe-todo-folders", JSON.stringify([]));
      localStorage.setItem("vibe-todo-sort", "auto");
      localStorage.setItem("vibe-theme", "light");
    }, tasks);
    await page.reload({ waitUntil: "load" });
  }

  // ---------- 20a. 关闭的搜索框不参与 Tab ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, []);

    const closed = await page.evaluate(() => {
      const input = document.querySelector("#searchInput");
      return {
        inert: input.inert === true,
        visibility: getComputedStyle(input).visibility,
        tabIndex: input.tabIndex,
      };
    });
    check("搜索关闭时不可见（visibility:hidden）", closed.visibility === "hidden", JSON.stringify(closed));
    check("搜索关闭时不可聚焦（inert + tabindex -1）", closed.inert && closed.tabIndex === -1,
      JSON.stringify(closed));

    await page.focus("#searchToggle");
    const visited = [];
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press("Tab");
      visited.push(await page.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.tagName)));
    }
    check("Tab 不会进入关闭的搜索框", !visited.includes("searchInput"), visited.join(" → "));

    await page.click("#searchToggle");
    const opened = await page.evaluate(() => {
      const input = document.querySelector("#searchInput");
      return {
        inert: input.inert === true,
        visibility: getComputedStyle(input).visibility,
        focused: document.activeElement === input,
      };
    });
    check("搜索打开后可见、可聚焦并自动聚焦",
      opened.inert === false && opened.visibility === "visible" && opened.focused,
      JSON.stringify(opened));
    check("搜索无障碍：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 20b. 筛选按钮 aria-pressed ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, [
      { id: "a", text: "未完成", done: false, priority: "medium", due: "", repeat: "none", seriesId: "a", folderId: "", order: 0 },
      { id: "b", text: "已完成", done: true, priority: "medium", due: "", repeat: "none", seriesId: "b", folderId: "", order: 1 },
    ]);

    const initial = await page.evaluate(() =>
      [...document.querySelectorAll(".filter[data-filter]")].map(b => b.dataset.filter + ":" + b.getAttribute("aria-pressed")));
    check("筛选按钮有 aria-pressed 初始值",
      initial.join(",") === "all:true,active:false,done:false", initial.join(","));

    await page.click('.filter[data-filter="active"]');
    const active = await page.evaluate(() =>
      [...document.querySelectorAll(".filter[data-filter]")].map(b => b.dataset.filter + ":" + b.getAttribute("aria-pressed")));
    check("切换筛选后 aria-pressed 跟着变",
      active.join(",") === "all:false,active:true,done:false", active.join(","));

    await page.click('.filter[data-filter="done"]');
    const done = await page.evaluate(() =>
      [...document.querySelectorAll(".filter[data-filter]")].map(b => b.dataset.filter + ":" + b.getAttribute("aria-pressed")));
    check("再切换筛选后 aria-pressed 仍正确",
      done.join(",") === "all:false,active:false,done:true", done.join(","));
    check("筛选 aria：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 20c. 已完成分隔是真实文本 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, [
      { id: "a", text: "未完成", done: false, priority: "medium", due: "", repeat: "none", seriesId: "a", folderId: "", order: 0 },
      { id: "b", text: "已完成", done: true, priority: "medium", due: "", repeat: "none", seriesId: "b", folderId: "", order: 1 },
    ]);

    const divider = await page.evaluate(() => {
      const firstDone = document.querySelector("#taskList li.done-start");
      const label = firstDone && firstDone.querySelector(".done-label");
      return {
        labelText: label ? label.textContent.trim() : "",
        pseudo: firstDone ? getComputedStyle(firstDone, "::before").content : "",
        pointerEvents: label ? getComputedStyle(label).pointerEvents : "",
        rowCount: document.querySelectorAll("#taskList li").length,
      };
    });
    check("已完成分隔是真实文本节点",
      divider.labelText === "已完成" && !divider.pseudo.includes("已完成"), JSON.stringify(divider));
    check("已完成分隔不挡点击且不增加列表项",
      divider.pointerEvents === "none" && divider.rowCount === 2, JSON.stringify(divider));
    check("已完成分隔：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 20d. 弹窗焦点陷阱 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, []);

    await page.click("#settingsBtn");
    await page.waitForFunction(() => !document.querySelector("#modal").hidden);

    const focusables = await page.evaluate(() => {
      const modal = document.querySelector("#modal");
      return [...modal.querySelectorAll("button, input, select, textarea, a[href]")]
        .filter(el => !el.hidden && !el.disabled && el.tabIndex !== -1 && el.offsetParent !== null)
        .map(el => el.id || el.textContent.trim());
    });
    check("弹窗里能识别可聚焦控件", focusables.length >= 4, focusables.join(","));

    const lastId = focusables[focusables.length - 1];
    await page.evaluate(id => {
      const modal = document.querySelector("#modal");
      const target = [...modal.querySelectorAll("button, input, select, textarea, a[href]")]
        .find(el => (el.id || el.textContent.trim()) === id);
      if (target) target.focus();
    }, lastId);
    await page.keyboard.press("Tab");
    const wrapped = await page.evaluate(() => {
      const modal = document.querySelector("#modal");
      return {
        inside: modal.contains(document.activeElement),
        first: document.activeElement === document.querySelector("#settingDark"),
      };
    });
    check("在最后一个控件按 Tab 会回到弹窗开头", wrapped.inside && wrapped.first, JSON.stringify(wrapped));

    await page.keyboard.down("Shift");
    await page.keyboard.press("Tab");
    await page.keyboard.up("Shift");
    const backWrapped = await page.evaluate(() => {
      const modal = document.querySelector("#modal");
      return {
        inside: modal.contains(document.activeElement),
        last: document.activeElement === document.querySelector("#modalOk"),
      };
    });
    check("在第一个控件按 Shift+Tab 会回到弹窗末尾",
      backWrapped.inside && backWrapped.last, JSON.stringify(backWrapped));

    // 人为把焦点放到背景，再按 Tab，应被拉回弹窗
    await page.evaluate(() => document.querySelector("#taskInput").focus());
    await page.keyboard.press("Tab");
    const pulledBack = await page.evaluate(() =>
      document.querySelector("#modal").contains(document.activeElement));
    check("焦点在背景时按 Tab 会回到弹窗", pulledBack === true, String(pulledBack));

    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#modal").hidden);
    check("关闭弹窗后焦点回到设置按钮", await page.evaluate(() =>
      document.activeElement && document.activeElement.id === "settingsBtn"));
    check("焦点陷阱：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  // ---------- 21. 主题单一来源 + 首屏不闪 ----------
  {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await seed(page, []);
    await page.evaluate(() => localStorage.setItem("vibe-theme", "dark"));
    await page.reload({ waitUntil: "domcontentloaded" });

    const firstPaint = await page.evaluate(() => {
      const headOrder = [...document.head.querySelectorAll("script[src], link[rel=stylesheet]")]
        .map(el => el.getAttribute("src") || "css");
      return {
        htmlDark: document.documentElement.classList.contains("dark"),
        bodyDark: document.body.classList.contains("dark"),
        button: document.querySelector("#themeBtn").textContent,
        headOrder: headOrder,
        colorScheme: getComputedStyle(document.documentElement).colorScheme,
      };
    });
    check("深色主题在首屏就挂到 <html>", firstPaint.htmlDark === true, JSON.stringify(firstPaint));
    check("主题脚本在样式之前执行（避免闪白）",
      firstPaint.headOrder.indexOf("theme.js") !== -1 &&
      firstPaint.headOrder.indexOf("theme.js") < firstPaint.headOrder.indexOf("css"),
      firstPaint.headOrder.join(" → "));
    check("深色首屏按钮文案正确", firstPaint.button === "浅色", firstPaint.button);
    check("深色首屏原生控件也是深色", firstPaint.colorScheme === "dark", firstPaint.colorScheme);

    await page.click("#settingsBtn");
    await page.waitForFunction(() => !document.querySelector("#modal").hidden);
    const settingsState = await page.evaluate(() => ({
      checked: document.querySelector("#settingDark").checked,
      htmlDark: document.documentElement.classList.contains("dark"),
    }));
    check("设置里的深色开关与页面主题同步", settingsState.checked === true && settingsState.htmlDark,
      JSON.stringify(settingsState));

    await page.click("#settingDark");
    const lightened = await page.evaluate(() => ({
      htmlDark: document.documentElement.classList.contains("dark"),
      bodyDark: document.body.classList.contains("dark"),
      button: document.querySelector("#themeBtn").textContent,
      stored: localStorage.getItem("vibe-theme"),
      checked: document.querySelector("#settingDark").checked,
    }));
    check("在设置里切浅色会同步到页面和按钮",
      !lightened.htmlDark && !lightened.bodyDark && lightened.button === "深色" && lightened.stored === "light",
      JSON.stringify(lightened));

    await page.click("#modalOk");
    await page.click("#themeBtn");
    await page.click("#settingsBtn");
    await page.waitForFunction(() => !document.querySelector("#modal").hidden);
    const reopened = await page.evaluate(() => ({
      checked: document.querySelector("#settingDark").checked,
      htmlDark: document.documentElement.classList.contains("dark"),
    }));
    check("用顶部按钮切深色后，设置开关也同步",
      reopened.checked === true && reopened.htmlDark === true, JSON.stringify(reopened));
    check("主题：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    await page.close();
  }

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
