/* Service Worker：缓存静态页面骨架以支持离线打开；任务数据仍在同源 localStorage */
const CACHE_PREFIX = "vibe-todo-";
// 上线改了样式或脚本就把版本号 +1，activate 会自动清掉旧缓存
const CACHE_NAME = "vibe-todo-v12";
const ASSETS = [
    "./",
    "./index.html",
    "./todo.html",
    "./style.css",
    "./storage.js",
    "./theme.js",
    "./todo/logic.js",
    "./todo/ui.js",
    "./todo/app.js",
    "./pwa.js",
    "./manifest.webmanifest",
    "./icons/icon-192.png",
    "./icons/icon-512.png",
];

self.addEventListener("install", event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(ASSETS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", event => {
    event.waitUntil(
        caches.keys()
            .then(keys => {
                const stale = keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME);
                return Promise.all(stale.map(key => caches.delete(key)))
                    .then(() => self.clients.claim())
                    .then(() => {
                        // 只有在替换旧缓存时才通知；首次安装不该弹更新提示
                        if (stale.length === 0) return;
                        return self.clients.matchAll({ type: "window", includeUncontrolled: true })
                            .then(clients => {
                                for (const client of clients) {
                                    client.postMessage({ type: "VIBE_UPDATE_READY" });
                                }
                            });
                    });
            })
    );
});

// 网络优先：在线时总拿最新版，断网时回退到当前版本缓存
self.addEventListener("fetch", event => {
    const { request } = event;
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== self.location.origin) return;
    event.respondWith(
        fetch(request).then(response => {
            // 带查询串的临时请求不写入离线缓存，避免缓存条目无限增长
            if (response && response.ok && !url.search) {
                const copy = response.clone();
                event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(request, copy)));
            }
            return response;
        }).catch(() => caches.match(request).then(cached => {
            if (cached) return cached;
            if (request.mode === "navigate") return caches.match("./todo.html");
            return Response.error();
        }))
    );
});
