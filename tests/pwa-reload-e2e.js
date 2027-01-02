const http = require("http");
const fs = require("fs");
const path = require("path");
const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

function makeTask(id, text, order) {
    return {
        id, text, done: false, priority: "medium", due: "",
        repeat: "none", seriesId: id, folderId: "", order: order || 0,
        createdAt: null, completedAt: null,
    };
}

function sameTexts(actual, expected) {
    const a = actual.slice().sort();
    const b = expected.slice().sort();
    return JSON.stringify(a) === JSON.stringify(b);
}

// 独立的内存版本化静态服务器：只在内存里改 sw.js 的 CACHE_NAME 与 HTML 的版本标记，
// 绝不写仓库磁盘文件；独立端口 + 独立 BrowserContext 保证不污染其他套件的 SW 与缓存。
async function startVersionedServer() {
    const swTemplate = fs.readFileSync(path.join(helpers.ROOT, "sw.js"), "utf8");
    const state = { swTag: "e2e-a" };
    const sockets = new Set();

    const mime = {
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8",
        ".png": "image/png",
        ".svg": "image/svg+xml",
    };

    const server = http.createServer((req, res) => {
        const urlPath = decodeURIComponent(req.url.split("?")[0]);
        if (urlPath === "/sw.js") {
            const body = swTemplate.replace(
                /const CACHE_NAME = "[^"]+";/,
                `const CACHE_NAME = "vibe-todo-${state.swTag}";`,
            );
            res.writeHead(200, {
                "Content-Type": "application/javascript; charset=utf-8",
                "Cache-Control": "no-store",
                "Service-Worker-Allowed": "/",
            });
            res.end(body);
            return;
        }

        const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
        const file = path.join(helpers.ROOT, rel);
        if (!file.startsWith(helpers.ROOT + path.sep) && file !== helpers.ROOT) {
            res.writeHead(403); res.end("forbidden"); return;
        }
        fs.readFile(file, (err, data) => {
            if (err) { res.writeHead(404); res.end("not found"); return; }
            const ext = path.extname(file).toLowerCase();
            let body = data;
            if (ext === ".html") {
                body = data.toString("utf8").replace(
                    "<head>",
                    `<head><meta name="x-e2e-build" content="${state.swTag}">`,
                );
            }
            res.writeHead(200, {
                "Content-Type": mime[ext] || "application/octet-stream",
                "Cache-Control": "no-store",
            });
            res.end(body);
        });
    });

    server.on("connection", socket => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
    });

    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    return {
        state,
        origin: `http://127.0.0.1:${port}`,
        close: async () => {
            for (const s of sockets) s.destroy();
            server.closeAllConnections();
            await new Promise(resolve => server.close(() => resolve()));
        },
    };
}

(async () => {
    const vserver = await startVersionedServer();
    const browser = await helpers.launchBrowser();
    const origin = vserver.origin;
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    // 所有异步等待都转成「超时/异常返回 null 或 false」，保证回归时把所有失败断言一次列全（退出码 1）
    const settle = (promise, fallback = null) => Promise.resolve(promise).catch(() => fallback);
    const withTimeout = (promise, ms) => Promise.race([
        settle(promise),
        new Promise(resolve => setTimeout(() => resolve(null), ms)),
    ]);

    // 沿用 pwa-offline-details.js 验证过的真断网方式：按当前 BrowserContext 过滤目标，
    // 同时给 page 与 service_worker 会话下发 Network.emulateNetworkConditions，避免「假离线」。
    let offlineBs = null;
    const offlineSessions = new Set();
    let offlinePageRef = null;
    async function setContextOffline(offline, pageRef) {
        if (pageRef) offlinePageRef = pageRef;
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
            if (offlinePageRef) await offlinePageRef.setOfflineMode(false).catch(() => {});
            return;
        }
        const page = offlinePageRef;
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
            const attached = await settle(bs.send("Target.attachToTarget", {
                targetId: t.targetId, flatten: true,
            }));
            if (attached && attached.sessionId) {
                await apply(bs.connection().session(attached.sessionId));
            }
        }
    }

    const waitSwControlled = page => settle(page.evaluate(async () => {
        const reg = await Promise.race([
            navigator.serviceWorker.ready,
            new Promise(resolve => setTimeout(() => resolve(null), 6000)),
        ]);
        for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) {
            await new Promise(r => setTimeout(r, 100));
        }
        return Boolean(reg && reg.active && navigator.serviceWorker.controller);
    }), false);

    const waitUpdateToast = page => page.waitForFunction(() => {
        const toast = document.querySelector("#toast");
        const btn = document.querySelector("#toastAction");
        const text = document.querySelector("#toastText");
        return Boolean(toast && !toast.hidden && btn && !btn.hidden && text &&
            text.textContent === "已更新到新版本" && btn.textContent === "刷新页面");
    }, { timeout: 10000 }).then(() => true, () => false);

    const triggerSwUpdate = page => settle(page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        if (!reg) return false;
        await reg.update();
        return true;
    }), false);

    const toastInfo = page => settle(page.evaluate(() => {
        const t = document.querySelector("#toastText");
        const b = document.querySelector("#toastAction");
        return {
            text: t ? t.textContent : "",
            btnText: b ? b.textContent : "",
            btnHidden: b ? b.hidden : true,
        };
    }), { text: "", btnText: "", btnHidden: true });

    const versionCaches = page => settle(page.evaluate(async () =>
        (await caches.keys()).filter(k => k.startsWith("vibe-todo-")).sort()), []);

    const domState = page => settle(page.evaluate(() => {
        const toast = document.querySelector("#toast");
        const toastTextEl = document.querySelector("#toastText");
        const store = window.VibeStore;
        let diskTasks = [];
        if (store) {
            try { diskTasks = JSON.parse(store.getState().tasks || "[]").map(t => t.text); } catch (e) { diskTasks = []; }
        }
        return {
            title: document.title,
            build: (document.querySelector('meta[name="x-e2e-build"]') || {}).content || null,
            rows: [...document.querySelectorAll("#taskList li[data-id] .text")].map(el => el.textContent),
            diskTasks,
            preReloadFlag: window.__preReloadFlag || null,
            dirtyDocMarker: window.__dirtyDocMarker || null,
            navType: (performance.getEntriesByType("navigation")[0] || {}).type || "",
            toastHidden: toast ? toast.hidden : true,
            toastText: toastTextEl ? toastTextEl.textContent : "",
            onLine: navigator.onLine,
            available: Boolean(store && store.available),
            hasUnsaved: Boolean(store && store.hasUnsavedChanges),
        };
    }), {
        title: "", build: null, rows: [], diskTasks: [], preReloadFlag: null, dirtyDocMarker: null,
        navType: "", toastHidden: true, toastText: "", onLine: null, available: false, hasUnsaved: false,
    });

    async function addTaskUI(page, text) {
        await settle(page.evaluate(value => {
            const input = document.querySelector("#taskInput");
            if (!input) return false;
            input.value = value;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.dispatchEvent(new KeyboardEvent("keydown", {
                key: "Enter", bubbles: true, cancelable: true,
            }));
            return true;
        }, text));
    }

    // 真实鼠标点击「刷新页面」，并等待整页导航与应用重新渲染出 minRows 条任务；任何一步失败都返回 false
    async function clickUpdateReload(page, minRows) {
        const btnVisible = await settle(page.evaluate(() => {
            const btn = document.querySelector("#toastAction");
            const toast = document.querySelector("#toast");
            return Boolean(btn && toast && !toast.hidden && !btn.hidden);
        }), false);
        if (!btnVisible) return false;
        const navPromise = settle(page.waitForNavigation({ waitUntil: "load", timeout: 12000 }));
        await withTimeout(page.click("#toastAction"), 5000);
        await navPromise;
        return page.waitForFunction(n => Boolean(window.VibeStore) &&
            document.querySelectorAll("#taskList li[data-id]").length >= n,
        { timeout: 10000 }, minRows).then(() => true, () => false);
    }

    try {
        // ---------- 场景 1：vA → vB 真实换版，点击「刷新页面」后落在 b 版且数据完整、无循环提示 ----------
        const page = await browser.newPage();
        const pageErrors = [];
        page.on("pageerror", e => pageErrors.push("A/B: " + e.message));
        await page.goto(`${origin}/todo.html`, { waitUntil: "load" });

        const controlled = await waitSwControlled(page);
        check("首次安装 Service Worker 已激活并接管页面", controlled === true, String(controlled));
        await sleep(150);
        const firstInstall = await domState(page);
        check("首次安装不弹「已更新到新版本」提示（只在新旧缓存替换时通知）",
            firstInstall.toastText !== "已更新到新版本", JSON.stringify(firstInstall.toastText));

        await addTaskUI(page, "换版保留甲");
        await addTaskUI(page, "换版保留乙");
        const beforeSwap = await domState(page);
        check("换版前新增两条假任务已写入快照与界面",
            sameTexts(beforeSwap.rows, ["换版保留甲", "换版保留乙"]) &&
            sameTexts(beforeSwap.diskTasks, ["换版保留甲", "换版保留乙"]),
            JSON.stringify(beforeSwap));

        // 服务端切到 b 版（内存里 sw.js 字节变化、todo.html 构建标记变为 e2e-b），触发浏览器真实更新检查
        vserver.state.swTag = "e2e-b";
        const updatedToB = await triggerSwUpdate(page);
        const toastShownB = await waitUpdateToast(page);
        const toastAtB = await toastInfo(page);
        check("真实换版激活后弹出「已更新到新版本」且「刷新页面」按钮可见可点",
            updatedToB && toastShownB && toastAtB.text === "已更新到新版本" &&
            toastAtB.btnText === "刷新页面" && !toastAtB.btnHidden,
            JSON.stringify(toastAtB));

        const cachesAtB = await versionCaches(page);
        check("b 版激活后旧缓存 vibe-todo-e2e-a 已被清理、只剩新版缓存",
            JSON.stringify(cachesAtB) === JSON.stringify(["vibe-todo-e2e-b"]), JSON.stringify(cachesAtB));

        await settle(page.evaluate(() => { window.__preReloadFlag = "alive-before-reload"; }));
        const cleanReloadOk = await clickUpdateReload(page, 2);
        await sleep(500);
        const afterReload = await domState(page);
        const cachesAfterReload = await versionCaches(page);

        check("点击「刷新页面」发生了真实整页 reload 且加载的是 b 版页面骨架",
            cleanReloadOk && afterReload.preReloadFlag === null && afterReload.navType === "reload" &&
            afterReload.build === "e2e-b", JSON.stringify(afterReload));
        check("真实刷新后两条任务在界面与 localStorage 快照中都完整保留",
            sameTexts(afterReload.rows, ["换版保留甲", "换版保留乙"]) &&
            sameTexts(afterReload.diskTasks, ["换版保留甲", "换版保留乙"]),
            JSON.stringify(afterReload));
        check("刷新落地后没有反复弹更新提示或重建旧缓存（无换版死循环）",
            afterReload.toastText !== "已更新到新版本" &&
            JSON.stringify(cachesAfterReload) === JSON.stringify(["vibe-todo-e2e-b"]),
            JSON.stringify({ toast: afterReload.toastText, caches: cachesAfterReload }));

        // ---------- 场景 2：换版后真断网 → 从 b 版离线缓存回退加载、不白屏、可继续新增 ----------
        // 先把服务器切到 e2e-c 但不触发 SW 更新：若断网是「假离线」误走网络，HTML 标记会变成 e2e-c 被当场抓出
        vserver.state.swTag = "e2e-c";
        await setContextOffline(true, page);
        await sleep(100);
        await settle(page.reload({ waitUntil: "load", timeout: 15000 }));
        const offlineAppReady = await page.waitForFunction(() => Boolean(window.VibeStore) &&
            document.querySelector("#taskInput") !== null, { timeout: 10000 }).then(() => true, () => false);
        const offlineReload = await domState(page);
        check("换版后真断网已生效（navigator.onLine 为 false）",
            offlineReload.onLine === false, JSON.stringify(offlineReload.onLine));

        const uncachedOffline = await settle(page.evaluate(async () => {
            try {
                await fetch("/uncached-e2e-probe-" + Date.now(), { cache: "no-store" });
                return "resolved";
            } catch (e) {
                return "rejected";
            }
        }), "rejected");
        check("断网时未缓存请求确实失败（排除 SW 仍联网的假离线）",
            uncachedOffline === "rejected", uncachedOffline);

        check("断网下刷新完整加载 b 版缓存页面骨架（标题与输入框齐全，非服务器 c 版）",
            offlineAppReady && offlineReload.title === "待办清单" && offlineReload.build === "e2e-b" &&
            offlineReload.rows.length === 2, JSON.stringify(offlineReload));
        check("断网重开后两条原任务完整显示且 localStorage 数据未丢",
            sameTexts(offlineReload.rows, ["换版保留甲", "换版保留乙"]) &&
            sameTexts(offlineReload.diskTasks, ["换版保留甲", "换版保留乙"]),
            JSON.stringify(offlineReload));

        await addTaskUI(page, "断网换版后新增");
        await sleep(80);
        const offlineAdded = await domState(page);
        check("断网换版后仍能正常新增任务并写入本地存储",
            offlineAdded.rows.includes("断网换版后新增") &&
            offlineAdded.diskTasks.includes("断网换版后新增"), JSON.stringify(offlineAdded));
        const cachesOffline = await versionCaches(page);
        check("断网期间离线缓存仍只有 b 版，未被未激活的 c 版污染",
            JSON.stringify(cachesOffline) === JSON.stringify(["vibe-todo-e2e-b"]),
            JSON.stringify(cachesOffline));

        await setContextOffline(false);
        await sleep(150);
        const backOnline = await domState(page);
        check("恢复网络后 navigator.onLine 恢复 true（离线模拟彻底解除）",
            backOnline.onLine === true, JSON.stringify(backOnline.onLine));
        await page.close();

        // ---------- 场景 3：降级有未落盘改动时点「刷新页面」被 beforeunload 保护；落盘后正常刷新 ----------
        const pageC = await browser.newPage();
        pageC.on("pageerror", e => pageErrors.push("C: " + e.message));
        await pageC.goto(`${origin}/todo.html`, { waitUntil: "load" });
        await settle(pageC.evaluate(t => {
            localStorage.clear();
            localStorage.setItem("vibe-todo-state", JSON.stringify({
                schemaVersion: 2,
                tasks: JSON.stringify([t]),
                folders: "[]",
                sort: "manual",
                theme: "light",
            }));
            localStorage.setItem("vibe-theme", "light");
        }, makeTask("q-base", "降级原有任务", 0)));
        await pageC.reload({ waitUntil: "load" });
        const controlledC = await waitSwControlled(pageC);
        check("场景3前置：新页面加载并被当前 Service Worker 控制", controlledC === true, String(controlledC));

        await settle(pageC.evaluate(() => {
            window.__rawSet = Storage.prototype.setItem;
            window.__quotaOn = true;
            Storage.prototype.setItem = function (key, value) {
                if (window.__quotaOn && key === "vibe-todo-state") {
                    throw new DOMException("storage quota exceeded", "QuotaExceededError");
                }
                return window.__rawSet.call(this, key, value);
            };
        }));
        await addTaskUI(pageC, "降级未落盘丙");
        await sleep(60);
        const dirtyState = await settle(pageC.evaluate(() => ({
            available: window.VibeStore.available,
            hasUnsaved: window.VibeStore.hasUnsavedChanges,
            domHas: [...document.querySelectorAll("#taskList li[data-id] .text")].some(el => el.textContent === "降级未落盘丙"),
            diskRawHas: (localStorage.getItem("vibe-todo-state") || "").includes("降级未落盘丙"),
        })), {});
        check("模拟配额满后新增任务进入真实降级未落盘态（内存/界面有、磁盘无）",
            dirtyState.available === false && dirtyState.hasUnsaved === true &&
            dirtyState.domHas === true && dirtyState.diskRawHas === false, JSON.stringify(dirtyState));

        // 真实触发另一次 SW 换版（切到 e2e-d），让更新提示真实弹出
        vserver.state.swTag = "e2e-d";
        const updatedToD = await triggerSwUpdate(pageC);
        const toastShownD = await waitUpdateToast(pageC);
        const updateWhileDirty = await settle(pageC.evaluate(() => ({
            text: document.querySelector("#toastText").textContent,
            btnHidden: document.querySelector("#toastAction").hidden,
            hasUnsaved: window.VibeStore.hasUnsavedChanges,
        })), {});
        check("降级未落盘期间收到真实换版通知：更新提示正常出现且未落盘状态未被清掉",
            updatedToD && toastShownD && updateWhileDirty.text === "已更新到新版本" &&
            updateWhileDirty.btnHidden === false && updateWhileDirty.hasUnsaved === true,
            JSON.stringify(updateWhileDirty));

        const dialogs = [];
        const onDialog = async d => {
            dialogs.push(d.type());
            try { await d.dismiss(); } catch (e) { /* 对话框已处理 */ }
        };
        pageC.on("dialog", onDialog);
        await settle(pageC.evaluate(() => { window.__dirtyDocMarker = "unsaved-doc-alive"; }));
        await withTimeout(pageC.click("#toastAction").catch(() => null), 5000);
        await sleep(600);

        const afterBlocked = await settle(pageC.evaluate(() => ({
            dirtyDocMarker: window.__dirtyDocMarker || null,
            hasUnsaved: window.VibeStore.hasUnsavedChanges,
            domHasUnsaved: [...document.querySelectorAll("#taskList li[data-id] .text")]
                .some(el => el.textContent === "降级未落盘丙"),
            diskRawHas: (localStorage.getItem("vibe-todo-state") || "").includes("降级未落盘丙"),
        })), {});
        check("未落盘时点「刷新页面」触发浏览器原生 beforeunload 确认（测试端选择取消）",
            dialogs.includes("beforeunload"), JSON.stringify(dialogs));
        check("取消确认后刷新被拦截：页面未重载，未落盘任务仍留在界面与内存待写队列中",
            afterBlocked.dirtyDocMarker === "unsaved-doc-alive" &&
            afterBlocked.hasUnsaved === true && afterBlocked.domHasUnsaved === true &&
            afterBlocked.diskRawHas === false, JSON.stringify(afterBlocked));

        // 释放配额自动重连落盘后，再点一次真实「刷新页面」应顺利刷新且数据完整
        await settle(pageC.evaluate(() => {
            window.__quotaOn = false;
            window.dispatchEvent(new Event("focus"));
        }));
        await withTimeout(pageC.waitForFunction(() =>
            window.VibeStore.available === true && window.VibeStore.hasUnsavedChanges === false,
        { timeout: 8000 }), 8500);
        const afterRecoverDisk = await settle(pageC.evaluate(() =>
            JSON.parse(window.VibeStore.getState().tasks || "[]").map(t => t.text)), []);
        check("释放配额重连后未落盘任务成功写入存储，hasUnsavedChanges 清零",
            sameTexts(afterRecoverDisk, ["降级原有任务", "降级未落盘丙"]), JSON.stringify(afterRecoverDisk));

        vserver.state.swTag = "e2e-e";
        await triggerSwUpdate(pageC);
        await waitUpdateToast(pageC);
        const dialogCountBeforeClean = dialogs.length;
        const cleanReadyC = await clickUpdateReload(pageC, 2);
        const afterCleanReload = await domState(pageC);
        check("数据落盘后点「刷新页面」不再弹 beforeunload、顺利换版刷新且任务完整",
            cleanReadyC && dialogs.length === dialogCountBeforeClean && afterCleanReload.build === "e2e-e" &&
            sameTexts(afterCleanReload.rows, ["降级原有任务", "降级未落盘丙"]) &&
            afterCleanReload.hasUnsaved === false, JSON.stringify({ dialogs, afterCleanReload }));
        pageC.off("dialog", onDialog);
        await pageC.close();

        check("pwa-reload-e2e：全程没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
    } finally {
        await setContextOffline(false).catch(() => {});
        await helpers.closeBrowser(browser).catch(() => {});
        await vserver.close().catch(() => {});
    }

    const failed = results.filter(r => !r.ok);
    for (const r of results) {
        console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
    }
    console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
    process.exit(failed.length ? 1 : 0);
})().catch(error => {
    console.error(error);
    process.exit(2);
});
