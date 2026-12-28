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
  await page.evaluate(() => {
    const seeded = [{ id: "off1", text: "离线根路径可见", done: false, priority: "medium", due: "",
      repeat: "none", seriesId: "off1", folderId: "", order: 0,
      createdAt: null, completedAt: null }];
    localStorage.setItem("vibe-todo-tasks", JSON.stringify(seeded));
    const snap = JSON.parse(localStorage.getItem("vibe-todo-state") || "{}");
    snap.tasks = JSON.stringify(seeded);
    localStorage.setItem("vibe-todo-state", JSON.stringify(snap));
  });
  // page.setOfflineMode(true) 在 Puppeteer 26 里拆成 overrideNetworkState + 按规则模拟，
  // 跳转与 meta refresh 后的新文档、以及 Service Worker 内 fetch(request) 的会话不会稳定继承，
  // 会出现「页面看似离线、SW 仍联网拉服务器文件」的假离线（全量连跑时 navigator.onLine 也会飘回 true）。
  // 这里按当前 BrowserContext 的 browserContextId 精确过滤所有 page / service_worker 会话，
  // 下发经典 Network.emulateNetworkConditions，确保页面状态与 SW 网络请求同时真正断网。
  let offlineBs = null;
  const offlineSessions = new Set();
  async function setContextOffline(offline) {
    if (!offline) {
      if (offlineBs) {
        const bs = offlineBs;
        offlineBs = null;
        await Promise.all(Array.from(offlineSessions).map(s =>
          s.send("Network.emulateNetworkConditions", {
            offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
          }).catch(() => {})));
        offlineSessions.clear();
        await bs.send("Target.setAutoAttach", {
          autoAttach: false, waitForDebuggerOnStart: false, flatten: true,
        }).catch(() => {});
        bs.removeAllListeners();
        await bs.detach().catch(() => {});
      }
      await page.setOfflineMode(false).catch(() => {});
      return;
    }
    const bs = await page.browser().target().createCDPSession();
    offlineBs = bs;
    const { targetInfos } = await bs.send("Target.getTargets");
    const me = targetInfos.find(t => t.type === "page" && t.url.startsWith(origin));
    const ctxId = me && me.browserContextId;
    const types = ["page", "service_worker", "worker", "iframe"];
    const apply = async s => {
      if (!s || s.detached) return;
      offlineSessions.add(s);
      try {
        await s.send("Network.enable");
        await s.send("Network.emulateNetworkConditions", {
          offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
        });
      } catch (e) { /* 目标已关闭 */ }
    };
    bs.on("Target.attachedToTarget", ev => {
      if (!ctxId || ev.targetInfo.browserContextId !== ctxId) return;
      if (!types.includes(ev.targetInfo.type)) return;
      apply(bs.connection().session(ev.sessionId));
    });
    await bs.send("Target.setAutoAttach", {
      autoAttach: true, waitForDebuggerOnStart: false, flatten: true,
      filter: [{ type: "page" }, { type: "service_worker" }, { type: "worker" }, { type: "iframe" }],
    });
    for (const t of targetInfos) {
      if (!ctxId || t.browserContextId !== ctxId || !types.includes(t.type)) continue;
      const attached = await bs.send("Target.attachToTarget", {
        targetId: t.targetId, flatten: true,
      }).catch(() => null);
      if (attached && attached.sessionId) {
        await apply(bs.connection().session(attached.sessionId));
      }
    }
  }

  await setContextOffline(true);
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
  await page.type("#taskInput", "断网根路径新增任务");
  await page.keyboard.press("Enter");
  await page.evaluate(() => new Promise(r => setTimeout(r, 80)));
  const offlineAdded = await page.evaluate(() => ({
    rows: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent),
    stored: JSON.parse(window.VibeStore.getState().tasks || "[]")
      .some(t => t.text === "断网根路径新增任务"),
  }));
  check("断网根路径提示离线且仍可新增并保存任务",
    rootOffline.hint.includes("离线中") &&
    offlineAdded.rows.includes("断网根路径新增任务") && offlineAdded.stored,
    JSON.stringify({ hint: rootOffline.hint, offlineAdded }));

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

  // 真断网交叉验证：未进缓存的地址在 SW 网络优先回退后必须彻底失败（若假离线会拿到服务器 404）
  const uncachedFetch = await page.evaluate(async () => {
    try {
      await fetch("/uncached-offline-probe-" + Date.now(), { cache: "no-store" });
      return "resolved";
    } catch (e) {
      return "rejected";
    }
  });
  check("离线时未缓存请求确实因断网失败（非假离线）",
    uncachedFetch === "rejected", uncachedFetch);

  await setContextOffline(false);
  check("pwa-offline-details：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await helpers.closeBrowser(browser);
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
