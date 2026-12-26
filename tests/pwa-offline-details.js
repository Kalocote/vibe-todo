const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

(async () => {
  const { server, port } = await helpers.startServer({ rootFile: "index.html" });
  const browser = await helpers.launchBrowser();
  const origin = `http://127.0.0.1:${port}`;
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", e => pageErrors.push(e.message));
  await page.goto(`${origin}/todo.html`, { waitUntil: "load" });

  const ready = await page.evaluate(async () => {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise(resolve => setTimeout(() => resolve(null), 6000)),
    ]);
    for (let i = 0; i < 40 && !navigator.serviceWorker.controller; i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    return Boolean(reg && reg.active && navigator.serviceWorker.controller);
  });
  check("SW 已在测试页激活并接管", ready);

  const themeColor = () => page.evaluate(() =>
    document.querySelector('meta[name="theme-color"]').getAttribute("content"));
  const lightMeta = await themeColor();
  check("浅色模式主题色与 manifest 一致",
    lightMeta === "#f5f5f7", lightMeta);

  await page.click("#themeBtn");
  const darkMeta = await themeColor();
  check("切到深色时浏览器主题色同步变黑", darkMeta === "#000000", darkMeta);

  // 别的标签页切回浅色：主题色与主题按钮一起恢复
  const syncedMeta = await page.evaluate(() => {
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
      meta: document.querySelector('meta[name="theme-color"]').getAttribute("content"),
    }), 60));
  });
  check("跨标签页切回浅色时主题色同步恢复",
    syncedMeta.dark === false && syncedMeta.meta === "#f5f5f7", JSON.stringify(syncedMeta));

  // 带查询串的临时 GET 不该写进版本化缓存，避免缓存无限膨胀
  const probe = await page.evaluate(async () => {
    const before = (await caches.keys()).filter(k => /^vibe-todo-v\d+$/.test(k));
    const cache = await caches.open(before[0]);
    const key = "/style.css?probe=offline-details";
    const existedBefore = Boolean(await cache.match(key));
    const res = await fetch(key);
    // SW 的 event.waitUntil(cache.put) 可能稍晚于 fetch 返回，留一点时间观察是否落缓存
    let cachedAfter = false;
    for (let i = 0; i < 20 && !cachedAfter; i++) {
      await new Promise(r => setTimeout(r, 50));
      cachedAfter = Boolean(await cache.match(key));
    }
    return { status: res.status, existedBefore, cachedAfter, total: (await cache.keys()).length };
  });
  check("带查询串的临时请求正常返回但不写入离线缓存",
    probe.status === 200 && !probe.existedBefore && !probe.cachedAfter,
    JSON.stringify(probe));

  // 断网后导航到根路径与 index.html：SW 回退到缓存的待办页面
  await page.evaluate(() => localStorage.setItem("vibe-todo-tasks", JSON.stringify([
    { id: "off1", text: "离线根路径可见", done: false, priority: "medium", due: "",
      repeat: "none", seriesId: "off1", folderId: "", order: 0,
      createdAt: null, completedAt: null },
  ])));
  await page.setOfflineMode(true);
  const failedRequests = [];
  page.on("requestfailed", req => failedRequests.push(req.url()));
  // 根路径的 index.html 会立刻 meta refresh 到 todo.html
  await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() =>
    location.pathname === "/todo.html" && Boolean(document.querySelector("#taskInput")),
    { timeout: 5000 });
  const rootOffline = await page.evaluate(() => ({
    title: document.title,
    hasInput: Boolean(document.querySelector("#taskInput")),
    rows: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent),
    hint: document.querySelector("#hint").textContent,
  }));
  check("断网打开根路径回退到缓存页面且任务可用",
    rootOffline.title === "待办清单" && rootOffline.hasInput &&
    rootOffline.rows.join(",") === "离线根路径可见",
    JSON.stringify(rootOffline));
  check("断网根路径提示仍可编辑",
    rootOffline.hint.includes("离线中"), rootOffline.hint);

  await page.goto(`${origin}/index.html`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() =>
    location.pathname === "/todo.html" && Boolean(document.querySelector("#taskInput")),
    { timeout: 5000 });
  const indexOffline = await page.evaluate(() => ({
    title: document.title,
    hasInput: Boolean(document.querySelector("#taskInput")),
  }));
  check("断网打开 index.html 同样可用",
    indexOffline.title === "待办清单" && indexOffline.hasInput,
    JSON.stringify(indexOffline));
  check("断网导航没有静态资源请求失败", failedRequests.length === 0, failedRequests.join(", "));

  await page.setOfflineMode(false);
  check("pwa-offline-details：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
