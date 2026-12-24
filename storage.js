/* 本文件与 vibe-todo / vibe-portfolio 同源部署、存储键互通，修改需考虑另一个站 */
/* 本地存储统一入口：浏览器禁用存储或空间已满时，自动降级到内存，页面不会崩溃 */
(function () {
    const memory = new Map();
    const STATE_KEY = "vibe-todo-state";
    // 快照格式版本：0/1 是旧布局，首次读取时一次性迁入 v2 单一快照并清理业务旧键；
    // 遇到更高版本的快照则拒绝覆写，避免旧代码丢掉新字段。
    const SCHEMA_VERSION = 2;
    // vibe-theme 与作品站同源共享，是唯一长期保留的镜像键；其余三个业务键只读兼容、不再写入。
    const THEME_KEY = "vibe-theme";
    const LEGACY_FIELDS = {
        "vibe-todo-tasks": "tasks",
        "vibe-todo-folders": "folders",
        "vibe-todo-sort": "sort",
        [THEME_KEY]: "theme",
    };
    const LEGACY_BUSINESS_KEYS = ["vibe-todo-tasks", "vibe-todo-folders", "vibe-todo-sort"];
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

    // 单一快照是权威；旧键保留「只读兼容」：老标签页或测试直接写旧键仍能被读到。
    // 按 schemaVersion 分支：0/1 与 2 字段布局一致，读档时一次性写回 v2 快照并清理业务旧键；
    // 高于当前版本则标记 futureSchema，拒绝用旧格式覆写。
    function readState() {
        const merged = {};
        let version = 0;
        let snapshotTheme = undefined;
        const raw = get(STATE_KEY);
        if (raw !== null) {
            try {
                const data = JSON.parse(raw);
                if (data && typeof data === "object" && !Array.isArray(data)) {
                    version = Number.isInteger(data.schemaVersion) ? data.schemaVersion : 0;
                    if (version > SCHEMA_VERSION) {
                        return { schemaVersion: version, futureSchema: true };
                    }
                    for (const field of Object.keys(data)) merged[field] = data[field];
                    snapshotTheme = merged.theme;
                }
            } catch (error) {
                console.warn("本地状态快照损坏，改从旧 key 读取：", error);
            }
        }
        for (const key of Object.keys(LEGACY_FIELDS)) {
            const value = get(key);
            if (value !== null) merged[LEGACY_FIELDS[key]] = value;
        }
        merged.schemaVersion = SCHEMA_VERSION;
        // 老布局、残留业务旧键或共享主题键更新时，写一次 v2 快照再清理旧键；
        // 写失败则保留旧键不丢数据
        const themeChanged = merged.theme !== undefined && merged.theme !== snapshotTheme;
        if (version !== SCHEMA_VERSION || themeChanged ||
            LEGACY_BUSINESS_KEYS.some(key => get(key) !== null)) {
            if (set(STATE_KEY, JSON.stringify(merged))) {
                for (const key of LEGACY_BUSINESS_KEYS) remove(key);
            }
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

    // 一次写入完整快照；业务旧键不再回写，只有共享主题键仍镜像给作品站。
    function setState(patch) {
        // 每次写都从当前存储重新合并：老代码/测试直接改了旧键也不会被旧缓存覆盖
        const current = readState();
        if (current.futureSchema === true) {
            console.warn("本地快照来自更新版本，拒绝用旧格式覆写");
            return false;
        }
        const next = Object.assign({}, current, patch, { schemaVersion: SCHEMA_VERSION });
        state = next;
        const ok = set(STATE_KEY, JSON.stringify(next));
        if (Object.prototype.hasOwnProperty.call(next, "theme")) set(THEME_KEY, next.theme);
        return ok;
    }

    // 别的标签页直接改了旧键（测试或老代码）时，把那一个字段覆盖到快照里。
    // newValue 缺省或为 null 时回读当前存储值，与真实 StorageEvent 的读取时机一致。
    function overrideFromLegacy(key, value) {
        const field = LEGACY_FIELDS[key];
        if (!field) return null;
        const resolved = (value === null || value === undefined) ? get(key) : value;
        const next = Object.assign({}, readState());
        if (next.futureSchema === true) return null;
        if (resolved === null) delete next[field];
        else next[field] = resolved;
        next.schemaVersion = SCHEMA_VERSION;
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
        schemaVersion: SCHEMA_VERSION,
        getState: getState,
        reloadState: reloadState,
        setState: setState,
        overrideFromLegacy: overrideFromLegacy,
        onProblem: function (handler) {
            if (typeof handler === "function") problemHandlers.push(handler);
        },
    };
})();
