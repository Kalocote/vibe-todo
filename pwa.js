/* PWA：在安全上下文注册 Service Worker，让待办清单可装到主屏并离线打开 */
(function () {
    if (!("serviceWorker" in navigator)) return;
    window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(err => {
            console.warn("离线缓存注册失败：", err);
        });
    });
})();
