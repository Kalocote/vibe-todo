/* 本文件与 vibe-todo / vibe-portfolio 同源部署、存储键互通，修改需考虑另一个站 */
/* 本地存储统一入口：浏览器禁用存储或空间已满时，自动降级到内存，页面不会崩溃 */
(function () {
    const memory = new Map();
    const STATE_KEY = "vibe-todo-state";
    const LEGACY_FIELDS = {
        "vibe-todo-tasks": "tasks",
        "vibe-todo-folders": "folders",
        "vibe-todo-sort": "sort",
        "vibe-theme": "theme",
    };
    let available = true;
    let announced = false;
    let state = null;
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

    // 旧数据分散在四个 key 里；快照是原子写入的完整副本，旧 key 仍是兼容镜像。
    // 读取时镜像优先：老代码/测试直接改了镜像也能立刻生效；镜像缺失才回落到快照。
    function readState() {
        const merged = {};
        const raw = get(STATE_KEY);
        if (raw !== null) {
            try {
                const data = JSON.parse(raw);
                if (data && typeof data === "object" && !Array.isArray(data)) {
                    for (const field of Object.keys(data)) merged[field] = data[field];
                }
            } catch (error) {
                console.warn("本地状态快照损坏，改从旧 key 读取：", error);
            }
        }
        for (const key of Object.keys(LEGACY_FIELDS)) {
            const value = get(key);
            if (value !== null) merged[LEGACY_FIELDS[key]] = value;
        }
        return merged;
    }

    function getState() {
        if (state === null) state = readState();
        return state;
    }

    function reloadState() {
        state = readState();
        return state;
    }

    // 一次写入完整快照；旧 key 只是兼容镜像，真正权威是 STATE_KEY。
    function setState(patch) {
        // 每次写都从当前存储重新合并：老代码/测试直接改了镜像字段也不会被旧缓存覆盖
        const next = Object.assign({}, readState(), patch);
        state = next;
        const ok = set(STATE_KEY, JSON.stringify(next));
        for (const key of Object.keys(LEGACY_FIELDS)) {
            const field = LEGACY_FIELDS[key];
            if (Object.prototype.hasOwnProperty.call(next, field)) set(key, next[field]);
        }
        return ok;
    }

    // 别的标签页直接改了旧 key（测试或老代码）时，把那一个字段覆盖到快照里。
    function overrideFromLegacy(key, value) {
        const field = LEGACY_FIELDS[key];
        if (!field) return null;
        const next = Object.assign({}, readState());
        next[field] = value;
        state = next;
        set(STATE_KEY, JSON.stringify(next));
        return field;
    }

    window.VibeStore = {
        get available() {
            return available;
        },
        get: get,
        set: set,
        remove: remove,
        stateKey: STATE_KEY,
        getState: getState,
        reloadState: reloadState,
        setState: setState,
        overrideFromLegacy: overrideFromLegacy,
        onProblem: function (handler) {
            if (typeof handler === "function") problemHandlers.push(handler);
        },
    };
})();
