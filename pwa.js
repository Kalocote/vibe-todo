/* PWA：在安全上下文注册 Service Worker，让待办清单可装到主屏并离线打开 */
(function () {
    if (!("serviceWorker" in navigator)) return;

    // 新版本 Service Worker 接管并清掉旧缓存后，提醒用户刷新以加载最新页面
    navigator.serviceWorker.addEventListener("message", function (event) {
        if (!event.data || event.data.type !== "VIBE_UPDATE_READY") return;
        if (!window.TodoUI || typeof window.TodoUI.showToast !== "function") return;
        // 撤销倒计时未结束时先排队，不清撤销也不抢占「撤销」按钮；撤销结束后自动补上刷新提示
        const showUpdateToast = function () {
            window.TodoUI.showToast("已更新到新版本", "刷新页面", function () {
                window.location.reload();
            });
        };
        if (typeof window.TodoUI.showToastWhenIdle === "function") {
            window.TodoUI.showToastWhenIdle("pwa-update", showUpdateToast);
        } else {
            showUpdateToast();
        }
    });

    window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(err => {
            console.warn("离线缓存注册失败：", err);
        });
    });
})();
