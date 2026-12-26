const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

function parseRgb(value) {
    const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (match) return [Number(match[1]), Number(match[2]), Number(match[3])];
    const hex = value.trim().match(/^#([0-9a-fA-F]{6})$/);
    if (!hex) return null;
    const v = hex[1];
    return [0, 2, 4].map(i => parseInt(v.slice(i, i + 2), 16));
}
function luminance(rgb) {
    const [r, g, b] = rgb.map(v => v / 255).map(c =>
        c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(fg, bg) {
    if (!fg || !bg) return 0;
    const a = luminance(fg), b = luminance(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

  const past = await page.evaluate(() => {
    const d = new Date();
    d.setDate(d.getDate() - 2);
    return window.TodoLogic.todayString(d);
  });
  await page.evaluate(due => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "c1", text: "逾期任务", done: false, priority: "medium", due, repeat: "none",
        seriesId: "c1", folderId: "", order: 0, createdAt: null, completedAt: null },
    ]));
    localStorage.setItem("vibe-todo-folders", "[]");
    localStorage.setItem("vibe-todo-sort", "manual");
    localStorage.setItem("vibe-theme", "light");
  }, past);
  await page.reload({ waitUntil: "load" });

  const colors = () => page.evaluate(() => {
    const chipColor = getComputedStyle(document.querySelector(".due-chip.overdue")).color;
    document.querySelector('li[data-id="c1"] .text')
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const input = document.querySelector("#taskList .edit-text");
    input.value = "   ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const err = document.querySelector(".edit-error");
    const out = {
      chip: chipColor,
      error: getComputedStyle(err).color,
      surface: getComputedStyle(document.documentElement).getPropertyValue("--surface").trim(),
      dark: document.documentElement.classList.contains("dark"),
      btnPressed: document.querySelector("#themeBtn").getAttribute("aria-pressed"),
      btnLabel: document.querySelector("#themeBtn").getAttribute("aria-label"),
      btnText: document.querySelector("#themeBtn").textContent,
    };
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return out;
  });

  const light = await colors();
  const lightChip = contrast(parseRgb(light.chip), parseRgb(light.surface));
  const lightError = contrast(parseRgb(light.error), parseRgb(light.surface));
  check("浅色逾期标签在卡片底色上 ≥ 4.5:1",
    lightChip >= 4.5, `${light.chip} on ${light.surface} = ${lightChip.toFixed(2)}`);
  check("浅色编辑错误文字在卡片底色上 ≥ 4.5:1",
    lightError >= 4.5, `${light.error} on ${light.surface} = ${lightError.toFixed(2)}`);
  check("浅色主题按钮声明 aria-pressed=false 与明确标签",
    light.btnPressed === "false" && light.btnLabel && light.btnLabel.includes("深色"),
    JSON.stringify(light));

  await page.click("#themeBtn");
  const dark = await colors();
  const darkChip = contrast(parseRgb(dark.chip), parseRgb(dark.surface));
  const darkError = contrast(parseRgb(dark.error), parseRgb(dark.surface));
  check("深色逾期标签在深色卡片上 ≥ 4.5:1",
    darkChip >= 4.5, `${dark.chip} on ${dark.surface} = ${darkChip.toFixed(2)}`);
  check("深色编辑错误文字在深色卡片上 ≥ 4.5:1",
    darkError >= 4.5, `${dark.error} on ${dark.surface} = ${darkError.toFixed(2)}`);
  check("深色主题按钮声明 aria-pressed=true 与明确标签",
    dark.btnPressed === "true" && dark.btnLabel && dark.btnLabel.includes("浅色"),
    JSON.stringify(dark));

  // 另一标签页切换主题时按钮的无障碍状态也跟着变
  const synced = await page.evaluate(() => {
    const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
    snap.theme = "light";
    const next = JSON.stringify(snap);
    localStorage.setItem("vibe-todo-state", next);
    localStorage.setItem("vibe-theme", "light");
    window.dispatchEvent(new StorageEvent("storage", {
      key: "vibe-theme", newValue: "light", storageArea: localStorage,
    }));
    return new Promise(resolve => setTimeout(() => resolve({
      dark: document.documentElement.classList.contains("dark"),
      pressed: document.querySelector("#themeBtn").getAttribute("aria-pressed"),
      label: document.querySelector("#themeBtn").getAttribute("aria-label"),
    }), 60));
  });
  check("跨标签页切回浅色时按钮语义同步恢复",
    synced.dark === false && synced.pressed === "false" &&
    synced.label && synced.label.includes("深色"), JSON.stringify(synced));

  check("theme-polish：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
