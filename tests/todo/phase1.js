const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];

function check(name, ok, extra) {
  results.push({ name, ok: Boolean(ok), extra });
}

function todayString() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// 把 rgb(r, g, b) 换算成相对亮度，再算和白色的对比度
function contrastOnWhite(rgb) {
  const nums = (rgb.match(/\d+(\.\d+)?/g) || []).map(Number);
  if (nums.length < 3) return 0;
  const [r, g, b] = nums.slice(0, 3).map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (L + 0.05);
}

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
  page.on("pageerror", error => pageErrors.push(error.message));

  const today = todayString();
  const seed = () => page.evaluate(today => {
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "a", text: "今天到期任务", done: false, priority: "medium", due: today, repeat: "none", seriesId: "a", folderId: "", order: 0 },
      { id: "b", text: "普通任务", done: false, priority: "medium", due: "", repeat: "none", seriesId: "b", folderId: "", order: 1 },
    ]));
    localStorage.setItem("vibe-todo-folders", JSON.stringify([]));
    localStorage.setItem("vibe-theme", "light");
  }, today);

  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await seed();
  await page.reload({ waitUntil: "load" });

  // 1. iPhone 安全区：viewport 必须允许覆盖到屏幕边缘
  const meta = await page.evaluate(() =>
    document.querySelector('meta[name="viewport"]').getAttribute("content"));
  check("viewport meta 含 viewport-fit=cover", meta.includes("viewport-fit=cover"), meta);

  // 2. 原生控件配色
  const lightScheme = await page.evaluate(() =>
    getComputedStyle(document.documentElement).colorScheme);
  check("浅色模式 color-scheme 为 light", lightScheme === "light", lightScheme);

  // 3.「今天到期」对比度
  const due = await page.evaluate(() => {
    const chip = [...document.querySelectorAll(".due-chip")]
      .find(c => c.textContent.includes("今天"));
    if (!chip) return null;
    return { color: getComputedStyle(chip).color };
  });
  check("找到「今天到期」标签", Boolean(due), JSON.stringify(due));
  if (due) {
    const ratio = contrastOnWhite(due.color);
    check("「今天到期」颜色加深到 #a35f00", due.color === "rgb(163, 95, 0)", due.color);
    check("「今天到期」白底对比度 ≥ 4.5", ratio >= 4.5, ratio.toFixed(2));
  }

  // 4. 添加框：输入法回车不应创建任务
  const imeAdd = await page.evaluate(() => {
    const input = document.querySelector("#taskInput");
    const count = () => document.querySelectorAll("#taskList li").length;
    input.focus();
    input.value = "nihao";
    const before = count();
    input.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", isComposing: true, bubbles: true,
    }));
    const composing = { count: count(), value: input.value };
    input.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", keyCode: 229, bubbles: true,
    }));
    const key229 = { count: count(), value: input.value };
    return { before, composing, key229 };
  });
  check("输入法中回车不创建任务",
    imeAdd.composing.count === imeAdd.before && imeAdd.composing.value === "nihao",
    JSON.stringify(imeAdd.composing));
  check("keyCode 229 回车不创建任务",
    imeAdd.key229.count === imeAdd.before && imeAdd.key229.value === "nihao",
    JSON.stringify(imeAdd.key229));

  // 输入法结束后回车仍应正常添加
  const afterAdd = await page.evaluate(() => {
    const input = document.querySelector("#taskInput");
    const count = () => document.querySelectorAll("#taskList li").length;
    const before = count();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return { before, after: count(), value: input.value };
  });
  check("输入法结束后回车正常添加",
    afterAdd.after === afterAdd.before + 1 && afterAdd.value === "",
    JSON.stringify(afterAdd));

  // 5. 编辑框：输入法回车不应保存
  const editIme = await page.evaluate(() => {
    const li = [...document.querySelectorAll("#taskList li")]
      .find(el => el.textContent.includes("普通任务"));
    li.querySelector(".text").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const input = document.querySelector("#taskList .edit-text");
    if (!input) return null;
    input.focus();
    input.value = "改过的文字";
    input.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", isComposing: true, bubbles: true,
    }));
    const stillEditing = Boolean(document.querySelector("#taskList .edit-text"));
    const value = stillEditing ? document.querySelector("#taskList .edit-text").value : "";
    return { stillEditing, value };
  });
  check("编辑框中输入法回车不保存",
    editIme && editIme.stillEditing && editIme.value === "改过的文字",
    JSON.stringify(editIme));

  const editSave = await page.evaluate(() => {
    const input = document.querySelector("#taskList .edit-text");
    if (!input) return { stillEditing: false, text: false };
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return {
      stillEditing: Boolean(document.querySelector("#taskList .edit-text")),
      text: [...document.querySelectorAll("#taskList li")]
        .some(el => el.textContent.includes("改过的文字")),
    };
  });
  check("输入法结束后编辑回车正常保存",
    !editSave.stillEditing && editSave.text, JSON.stringify(editSave));

  // 6. 弹窗输入框（新建任务列表）：输入法回车不应提交
  const modalIme = await page.evaluate(() => {
    document.querySelector("#folderChips .folder-new").click();
    const input = document.querySelector("#modalInput");
    if (input.hidden) return null;
    input.focus();
    input.value = "工作";
    input.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", isComposing: true, bubbles: true,
    }));
    return {
      stillOpen: !document.querySelector("#modal").hidden,
      value: document.querySelector("#modalInput").value,
      folderCount: document.querySelectorAll("#folderChips .folder-row").length,
    };
  });
  check("弹窗输入框输入法回车不提交",
    modalIme && modalIme.stillOpen && modalIme.value === "工作",
    JSON.stringify(modalIme));

  const modalSubmit = await page.evaluate(async () => {
    const input = document.querySelector("#modalInput");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // 提交后 createFolder 要等 Promise resolve，给它一个微任务的时间
    await new Promise(resolve => setTimeout(resolve, 50));
    return {
      closed: document.querySelector("#modal").hidden,
      hasFolder: [...document.querySelectorAll("#folderChips .folder-name")]
        .some(el => el.textContent === "工作"),
    };
  });
  check("输入法结束后弹窗回车正常提交",
    modalSubmit.closed && modalSubmit.hasFolder, JSON.stringify(modalSubmit));

  // 7. 深色模式：激活筛选必须与未激活区分
  await page.evaluate(() => localStorage.setItem("vibe-theme", "dark"));
  await page.reload({ waitUntil: "load" });
  const dark = await page.evaluate(() => {
    const active = document.querySelector(".filter.active");
    const idle = [...document.querySelectorAll(".filter[data-filter]")]
      .find(btn => !btn.classList.contains("active"));
    return {
      dark: document.body.classList.contains("dark"),
      activeBg: getComputedStyle(active).backgroundColor,
      idleBg: getComputedStyle(idle).backgroundColor,
      activeColor: getComputedStyle(active).color,
      scheme: getComputedStyle(document.body).colorScheme,
    };
  });
  check("深色模式已生效", dark.dark, JSON.stringify(dark));
  check("深色：激活筛选背景与未激活不同", dark.activeBg !== dark.idleBg, JSON.stringify(dark));
  check("深色：激活筛选为强调蓝", dark.activeBg === "rgb(10, 132, 255)", dark.activeBg);
  check("深色：激活筛选文字为白色", dark.activeColor === "rgb(255, 255, 255)", dark.activeColor);
  check("深色模式 color-scheme 为 dark", dark.scheme === "dark", dark.scheme);

  check("没有未捕获的 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(error => {
  console.error("测试脚本出错：", error);
  process.exit(2);
});
