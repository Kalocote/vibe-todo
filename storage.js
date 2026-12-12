/* 本地存储统一入口：浏览器禁用存储或空间已满时，自动降级到内存，页面不会崩溃 */
(function () {
    const memory = new Map();
    let available = true;
    let announced = false;
    const problemHandlers = [];

    // 启动时先探测一次：能写能删才算可用
    try {
        const probeKey = "__vibe-storage-probe__";
        window.localStorage.setItem(probeKey, "1");
        window.localStorage.removeItem(probeKey);
    } catch (error) {
        available = false;
        console.warn("浏览器存储不可用，改用内存：", error);
    }

    function isQuotaError(error) {
        return Boolean(error) && (
            error.name === "QuotaExceededError" ||
            error.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
            error.code === 22 ||
            error.code === 1014 ||
            String(error.message || "").indexOf("Quota") !== -1
        );
    }

    // 只在第一次出问题时通知页面，避免每次保存都弹提示
    function report(kind, error) {
        if (announced) return;
        announced = true;
        const info = { kind: kind, error: error };
        for (const handler of problemHandlers) {
            try {
                handler(info);
            } catch (handlerError) {
                console.warn("存储问题回调失败：", handlerError);
            }
        }
    }

    function get(key) {
        if (available) {
            try {
                return window.localStorage.getItem(key);
            } catch (error) {
                available = false;
                report("unavailable", error);
            }
        }
        return memory.has(key) ? memory.get(key) : null;
    }

    function set(key, value) {
        // 无论能否写进浏览器，都先留在内存里，当前页面始终是最新状态
        memory.set(key, value);
        if (!available) return false;

        try {
            window.localStorage.setItem(key, value);
            return true;
        } catch (error) {
            // 空间满或权限被收回：本次会话改用内存，并明确告诉用户
            available = false;
            report(isQuotaError(error) ? "quota" : "unavailable", error);
            return false;
        }
    }

    function remove(key) {
        memory.delete(key);
        if (!available) return;

        try {
            window.localStorage.removeItem(key);
        } catch (error) {
            available = false;
            report("unavailable", error);
        }
    }

    window.VibeStore = {
        get available() {
            return available;
        },
        get: get,
        set: set,
        remove: remove,
        onProblem: function (handler) {
            if (typeof handler === "function") problemHandlers.push(handler);
        },
    };
})();
