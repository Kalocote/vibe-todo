const fs = require("fs");
const path = require("path");
const helpers = require("./helpers.js");

const ROOT = path.resolve(__dirname, "..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }
function read(rel) {
    const full = path.join(ROOT, rel);
    return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "";
}
function pngSize(buffer) {
    if (buffer.length < 24 || buffer.toString("ascii", 1, 4) !== "PNG") return null;
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

// ---------- 1. manifest.webmanifest：给浏览器的「应用名片」 ----------
let manifest = null;
try {
    manifest = JSON.parse(read("manifest.webmanifest"));
} catch (error) {
    check("manifest.webmanifest 是合法 JSON", false, String(error));
}
if (manifest) {
    check("manifest.webmanifest 是合法 JSON", true);
    check("manifest 有名称与短名称", Boolean(manifest.name && manifest.short_name),
        `${manifest.name} / ${manifest.short_name}`);
    check("manifest 以独立窗口启动并指向 todo.html",
        manifest.display === "standalone" &&
        (manifest.start_url === "todo.html" || manifest.start_url === "./todo.html"),
        `${manifest.display} / ${manifest.start_url}`);
    check("manifest 主题色与页面样式一致",
        manifest.theme_color === "#f5f5f7" && manifest.background_color === "#f5f5f7",
        `${manifest.theme_color} / ${manifest.background_color}`);

    const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
    for (const size of [192, 512]) {
        const icon = icons.find(item => item.sizes === `${size}x${size}`);
        const rel = icon ? icon.src.replace(/^\.\//, "") : "";
        const full = path.join(ROOT, rel);
        const dims = rel && fs.existsSync(full) ? pngSize(fs.readFileSync(full)) : null;
        check(`manifest 声明并提供了 ${size}x${size} PNG 图标`,
            Boolean(icon) && Boolean(dims) && dims.width === size && dims.height === size,
            `${rel} ${dims ? `${dims.width}x${dims.height}` : "缺失"}`);
    }
    const purposes = new Set(icons.flatMap(item =>
        String(item.purpose || "").split(/\s+/).filter(Boolean)));
    check("图标同时声明 any 与 maskable 用途",
        purposes.has("any") && purposes.has("maskable"), [...purposes].join(","));
    // maskable 图标会被系统裁成圆形等形状：白色对勾必须落在中央 80% 安全圆内
    const whiteSafe = iconSafeZone(path.join(ROOT, "icons", "icon-192.png"));
    check("maskable 安全区：白色对勾不超出中央 80% 圆",
        whiteSafe.ok, whiteSafe.detail);
}

function iconSafeZone(file) {
    const zlib = require("zlib");
    const buf = fs.readFileSync(file);
    const chunks = [];
    let pos = 8;
    let width = 0;
    let height = 0;
    let colorType = 6;
    while (pos + 8 <= buf.length) {
        const len = buf.readUInt32BE(pos);
        const type = buf.toString("ascii", pos + 4, pos + 8);
        const data = buf.subarray(pos + 8, pos + 8 + len);
        if (type === "IHDR") {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            colorType = data[9];
        } else if (type === "IDAT") {
            chunks.push(data);
        }
        pos += 12 + len;
    }
    const bpp = colorType === 6 ? 4 : 3;
    const stride = width * bpp;
    const raw = zlib.inflateSync(Buffer.concat(chunks));
    const rows = [];
    let prev = Buffer.alloc(stride);
    let offset = 0;
    for (let y = 0; y < height; y++) {
        const filter = raw[offset++];
        const line = Buffer.from(raw.subarray(offset, offset + stride));
        offset += stride;
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? line[x - bpp] : 0;
            const b = prev[x];
            const c = x >= bpp ? prev[x - bpp] : 0;
            if (filter === 1) line[x] = (line[x] + a) & 255;
            else if (filter === 2) line[x] = (line[x] + b) & 255;
            else if (filter === 3) line[x] = (line[x] + ((a + b) >> 1)) & 255;
            else if (filter === 4) {
                const p = a + b - c;
                const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
                const predictor = pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
                line[x] = (line[x] + predictor) & 255;
            }
        }
        rows.push(line);
        prev = line;
    }
    const cx = width / 2, cy = height / 2, safeRadius = width * 0.4;
    let maxDist = 0;
    let whiteCount = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = x * bpp;
            if (rows[y][i] > 240 && rows[y][i + 1] > 240 && rows[y][i + 2] > 240) {
                whiteCount++;
                maxDist = Math.max(maxDist, Math.hypot(x - cx, y - cy));
            }
        }
    }
    return {
        ok: whiteCount > 0 && maxDist <= safeRadius,
        detail: `白色像素 ${whiteCount}，最远 ${maxDist.toFixed(1)}px / 安全半径 ${safeRadius.toFixed(1)}px`,
    };
}

// ---------- 2. 页面挂载与脚本注册 ----------
const todoHtml = read("todo.html");
check("todo.html 挂载 manifest、主题色与图标",
    /<link\s+rel="manifest"\s+href="manifest\.webmanifest">/.test(todoHtml) &&
    /<meta\s+name="theme-color"\s+content="#f5f5f7">/.test(todoHtml) &&
    /<link\s+rel="icon"[^>]+href="icons\/icon-192\.png">/.test(todoHtml));
check("todo.html 在应用脚本之后加载 pwa.js",
    todoHtml.indexOf('src="pwa.js"') > todoHtml.indexOf('src="todo/app.js"'));

const pwa = read("pwa.js");
check("pwa.js 注册 ./sw.js 并限定同源 scope",
    /navigator\.serviceWorker\.register\(\s*["']\.\/sw\.js["']/.test(pwa) &&
    /scope:\s*["']\.\/["']/.test(pwa));
check("pwa.js 收到新版本消息后给出刷新入口",
    /VIBE_UPDATE_READY/.test(pwa) && /addEventListener\(["']message["']/.test(pwa) &&
    /location\.reload/.test(pwa));

// ---------- 3. Service Worker：版本化缓存 + activate 清旧 + 网络优先 ----------
const sw = read("sw.js");
const versionMatch = sw.match(/CACHE_NAME\s*=\s*["'](vibe-todo-v\d+)["']/);
check("sw.js 使用带版本号的缓存名", Boolean(versionMatch), versionMatch ? versionMatch[1] : sw.slice(0, 120));
check("sw.js 在 activate 阶段清理旧版本缓存",
    /"activate"/.test(sw) && /caches\.keys\(\)/.test(sw) && /caches\.delete\(/.test(sw));
check("sw.js 清理旧缓存后通知页面有新版本",
    /VIBE_UPDATE_READY/.test(sw) && /clients\.matchAll/.test(sw) && /postMessage/.test(sw));
check("sw.js 网络优先并在失败时回退缓存",
    /"fetch"/.test(sw) && /fetch\(request\)/.test(sw) && /caches\.match\(request\)/.test(sw) &&
    /respondWith\(/.test(sw));
check("sw.js 只接管同源 GET 请求",
    /request\.method\s*!==\s*["']GET["']/.test(sw) &&
    /\.origin\s*!==\s*self\.location\.origin/.test(sw));

const assetsBlock = sw.match(/const ASSETS\s*=\s*\[([\s\S]*?)\];/);
const assets = assetsBlock ? [...assetsBlock[1].matchAll(/["']([^"']+)["']/g)].map(m => m[1]) : [];
check("sw.js 预缓存清单覆盖页面骨架、样式与图标",
    ["./index.html", "./todo.html", "./style.css", "./storage.js", "./theme.js",
        "./todo/logic.js", "./todo/ui.js", "./todo/app.js",
        "./manifest.webmanifest", "./icons/icon-192.png",
        "./icons/icon-512.png"].every(a => assets.includes(a)), assets.join(","));
check("sw.js 预缓存的每个文件都存在",
    assets.length > 0 && assets.every(a => fs.existsSync(path.join(ROOT, a.replace(/^\.\//, "")))));

(async () => {
    const { server, port } = await helpers.startServer({ rootFile: "index.html" });
    const browser = await helpers.launchBrowser();
    const origin = `http://127.0.0.1:${port}`;
    const staleName = "vibe-todo-v0-stale";

    // 先在一个不注册 SW 的页面里造好旧版本缓存，确保 activate 时它确实存在
    const setup = await browser.newPage();
    await setup.evaluateOnNewDocument(() => {
        Object.defineProperty(navigator, "serviceWorker", { value: undefined, configurable: true });
    });
    await setup.goto(`${origin}/todo.html`, { waitUntil: "load" });
    await setup.evaluate(name => caches.open(name).then(c => c.put("/stale-probe", new Response("old"))), staleName);
    await setup.close();

    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`${origin}/todo.html`, { waitUntil: "load" });
    await page.evaluate(() => localStorage.setItem("vibe-todo-tasks", JSON.stringify([
        { id: "pwa-1", text: "离线也能看到的任务", done: false, priority: "medium",
          due: "", repeat: "none", seriesId: "pwa-1", folderId: "", order: 0 },
    ])));

    const cacheName = versionMatch ? versionMatch[1] : "vibe-todo-v1";
    const ready = await page.evaluate(async currentName => {
        // 有界等待：SW 未注册时不要卡住整个测试进程
        const reg = await Promise.race([
            navigator.serviceWorker.ready,
            new Promise(resolve => setTimeout(() => resolve(null), 6000)),
        ]);
        if (!reg) return { hasActive: false, controlled: false, keys: [], cachedCount: 0 };
        for (let i = 0; i < 40 && !navigator.serviceWorker.controller; i++) {
            await new Promise(r => setTimeout(r, 100));
        }
        const keys = await caches.keys();
        const activeCache = await caches.open(currentName);
        return {
            hasActive: Boolean(reg.active),
            controlled: Boolean(navigator.serviceWorker.controller),
            keys,
            cachedCount: (await activeCache.keys()).length,
        };
    }, cacheName);

    check("SW 安装激活并接管当前页面", ready.hasActive && ready.controlled, JSON.stringify(ready));
    check("activate 清掉旧版本缓存并保留当前版本",
        !ready.keys.includes(staleName) && ready.keys.some(k => /^vibe-todo-v\d+$/.test(k)),
        JSON.stringify(ready.keys));
    check("当前版本缓存已预装页面骨架与图标", ready.cachedCount >= 10, String(ready.cachedCount));

    // 旧缓存被清理说明这是一次升级：应提示用户刷新以加载新版页面
    await page.waitForFunction(() =>
        document.querySelector("#toastText").textContent.includes("新版本") &&
        !document.querySelector("#toastAction").hidden, { timeout: 3000 });
    const updateToast = await page.evaluate(() => ({
        text: document.querySelector("#toastText").textContent,
        action: document.querySelector("#toastAction").textContent,
        visible: !document.querySelector("#toast").hidden,
    }));
    check("检测到新版本时提示刷新，不静默停留在旧页面",
        updateToast.visible && updateToast.action.includes("刷新"),
        JSON.stringify(updateToast));

    await page.evaluate(() => { window.__beforeUpdateReload = true; });
    await Promise.all([
        page.waitForNavigation({ waitUntil: "load" }),
        page.click("#toastAction"),
    ]);
    check("点击提示里的刷新按钮会重新加载页面",
        await page.evaluate(() => window.__beforeUpdateReload !== true));

    // manifest 与图标通过本地 HTTP 正常提供
    const manifestRes = await page.evaluate(async () => {
        const r = await fetch("manifest.webmanifest");
        return { status: r.status, type: r.headers.get("content-type") };
    });
    check("manifest 可通过 HTTP 获取且 MIME 正确",
        manifestRes.status === 200 && /manifest\+json|application\/json/.test(manifestRes.type || ""),
        JSON.stringify(manifestRes));

    // 断网后刷新：SW 回退缓存，页面与任务数据仍然可用
    const failedRequests = [];
    page.on("requestfailed", req => failedRequests.push(req.url()));
    await page.setOfflineMode(true);
    await page.reload({ waitUntil: "load" });
    const offline = await page.evaluate(() => ({
        title: document.title,
        hasInput: Boolean(document.querySelector("#taskInput")),
        rows: document.querySelectorAll("#taskList li[data-id]").length,
        text: document.querySelector("#taskList li[data-id]") ? document.querySelector("#taskList li[data-id]").textContent : "",
    }));
    check("断网刷新后页面骨架与本地任务仍可用",
        offline.title === "待办清单" && offline.hasInput && offline.rows === 1 &&
        offline.text.includes("离线也能看到的任务"),
        JSON.stringify(offline));
    check("断网刷新没有静态资源请求失败", failedRequests.length === 0, failedRequests.join(", "));
    check("PWA 全流程没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

    await page.setOfflineMode(false);
    await helpers.closeBrowser(browser);
    server.close();

    const failed = results.filter(r => !r.ok);
    for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
    console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
    process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
