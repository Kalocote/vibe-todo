/* 本文件与 vibe-todo / vibe-portfolio 同源部署、存储键互通，修改需考虑另一个站 */
/* 本地存储统一入口：浏览器禁用存储或空间已满时自动降级到内存；空间/权限恢复后自动重连写盘 */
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
    const LIST_FIELDS = ["tasks", "folders"];
    const PROBE_KEY = "__vibe-storage-probe__";
    const BROKEN_STATE_KEY = STATE_KEY + "-broken";

    // available：当前改动能否持久化到 localStorage（false 时页面提示「改动不会保存」）。
    // pending：尚未确认落盘的本地写入（key -> string，value 为 null 表示待删除）。
    // baseState：最近一次与磁盘内容一致的状态快照，重连三方合并时作为共同基线；降级期间冻结不更新。
    let available = true;
    let announced = false;
    let state = null;
    let baseState = null;
    let reconnecting = false;
    // 主快照损坏保护：activeCorruptRaw 记录磁盘上尚未确认备份的坏原文；
    // snapshotIssue 记录最近一次损坏及备份结果，seq 供界面去重提示（只提示一次，不随普通刷新反复弹）。
    let activeCorruptRaw = null;
    let snapshotIssue = null;
    let snapshotIssueSeq = 0;
    const pending = new Map();
    const problemHandlers = [];
    const recoverHandlers = [];

    // 启动时先探测一次：能写能删才算可用
    try {
        window.localStorage.setItem(PROBE_KEY, "1");
        window.localStorage.removeItem(PROBE_KEY);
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

    // 每次降级周期只在第一次出问题时通知页面；恢复后重置，下一次再出问题仍会提醒
    function report(kind, error) {
        if (announced) return;
        announced = true;
        const info = { kind: kind, error: error };
        for (const handler of problemHandlers.slice()) {
            try {
                handler(info);
            } catch (handlerError) {
                console.warn("存储问题回调失败：", handlerError);
            }
        }
    }

    function markUnavailable(kind, error) {
        available = false;
        report(kind, error);
    }

    function copyObject(obj) {
        return Object.assign({}, obj);
    }

    function hasOwn(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    }

    // 纯读拼快照：快照优先，非空业务旧键/共享主题键覆盖对应字段（与旧版 readState 优先级完全一致）。
    // readFn 由调用方决定读真实磁盘（reconnect 合并远端用）还是读内存缓存（降级期读本地视图用）。
    function isCorruptSnapshotRaw(raw) {
        if (raw === null || raw === undefined) return false;
        try {
            const data = JSON.parse(raw);
            return !(data && typeof data === "object" && !Array.isArray(data));
        } catch (error) {
            return true;
        }
    }

    function noteSnapshotIssue(raw, backedUp, isNewEpisode) {
        if (!isNewEpisode && snapshotIssue && snapshotIssue.raw === raw &&
            snapshotIssue.backedUp === backedUp) {
            return;
        }
        snapshotIssueSeq += 1;
        snapshotIssue = { seq: snapshotIssueSeq, raw: raw, backedUp: backedUp };
    }

    // 覆盖主快照前的安全闸：若磁盘主快照原文损坏，必须先把它备份进 -broken。
    // 备份写成功（或备份键里已存有这份原文）才返回 true；备份失败则磁盘坏原文一字不动并转入降级保护。
    function ensureDiskSnapshotSafe() {
        let raw;
        try {
            raw = window.localStorage.getItem(STATE_KEY);
        } catch (error) {
            markUnavailable("unavailable", error);
            return false;
        }
        if (raw === null || !isCorruptSnapshotRaw(raw)) {
            activeCorruptRaw = null;
            return true;
        }
        const isNewEpisode = activeCorruptRaw !== raw;
        activeCorruptRaw = raw;

        try {
            if (window.localStorage.getItem(BROKEN_STATE_KEY) === raw) {
                memory.set(BROKEN_STATE_KEY, raw);
                pending.delete(BROKEN_STATE_KEY);
                noteSnapshotIssue(raw, true, isNewEpisode);
                return true;
            }
        } catch (error) {
            // 读备份键异常时继续尝试直接写入备份
        }

        try {
            window.localStorage.setItem(BROKEN_STATE_KEY, raw);
            memory.set(BROKEN_STATE_KEY, raw);
            pending.delete(BROKEN_STATE_KEY);
            noteSnapshotIssue(raw, true, isNewEpisode);
            return true;
        } catch (error) {
            noteSnapshotIssue(raw, false, isNewEpisode);
            markUnavailable(isQuotaError(error) ? "quota" : "unavailable", error);
            return false;
        }
    }

    function composeState(readFn) {
        const merged = {};
        let version = 0;
        let snapshotTheme;
        let corruptRaw = null;
        const raw = readFn(STATE_KEY);
        if (raw !== null && raw !== undefined) {
            try {
                const data = JSON.parse(raw);
                if (data && typeof data === "object" && !Array.isArray(data)) {
                    version = Number.isInteger(data.schemaVersion) ? data.schemaVersion : 0;
                    if (version > SCHEMA_VERSION) {
                        return {
                            value: { schemaVersion: version, futureSchema: true },
                            version: version,
                            themeChanged: false,
                            legacyBusiness: false,
                            corruptRaw: null,
                        };
                    }
                    for (const field of Object.keys(data)) merged[field] = data[field];
                    snapshotTheme = merged.theme;
                } else {
                    corruptRaw = raw;
                    console.warn("本地状态快照不是有效对象，改从旧 key 读取");
                }
            } catch (error) {
                corruptRaw = raw;
                console.warn("本地状态快照损坏，改从旧 key 读取：", error);
            }
        }
        const legacyValues = {};
        for (const key of Object.keys(LEGACY_FIELDS)) {
            legacyValues[key] = readFn(key);
            const value = legacyValues[key];
            if (value !== null && value !== undefined) merged[LEGACY_FIELDS[key]] = value;
        }
        merged.schemaVersion = SCHEMA_VERSION;
        return {
            value: merged,
            version: version,
            themeChanged: merged.theme !== undefined && merged.theme !== snapshotTheme,
            legacyBusiness: LEGACY_BUSINESS_KEYS.some(function (key) {
                const v = legacyValues[key];
                return v !== null && v !== undefined;
            }),
            corruptRaw: corruptRaw,
        };
    }

    function readState() {
        const wasAvailable = available;
        const info = composeState(function (key) { return get(key); });
        const merged = info.value;
        if (merged.futureSchema === true) return merged;

        // 主快照原文损坏：先备份坏原文到 -broken，备份成功才写回干净 v2 快照（同时尽量捞回旧业务键数据）；
        // 备份失败则保留磁盘坏原文不动、降级到内存继续可用，等恢复后先备份再重连写盘。
        if (info.corruptRaw !== null && info.corruptRaw !== undefined) {
            if (!available) {
                memory.set(STATE_KEY, JSON.stringify(merged));
                state = merged;
                return merged;
            }
            if (ensureDiskSnapshotSafe()) {
                if (set(STATE_KEY, JSON.stringify(merged))) {
                    for (const key of LEGACY_BUSINESS_KEYS) remove(key);
                    activeCorruptRaw = null;
                    if (wasAvailable && available) baseState = copyObject(merged);
                    state = merged;
                    return merged;
                }
                // 备份已成功但新快照写盘失败：set 已把新内容留在内存与 pending，走降级重连
                state = merged;
                return merged;
            }
            memory.set(STATE_KEY, JSON.stringify(merged));
            state = merged;
            return merged;
        }

        activeCorruptRaw = null;
        // 只在健康状态做一次性迁移写入；降级期内存视图直接返回，重连时会统一迁移落盘。
        // 写失败则保留旧键不丢数据。
        if (available && (info.version !== SCHEMA_VERSION || info.themeChanged || info.legacyBusiness)) {
            if (set(STATE_KEY, JSON.stringify(merged))) {
                for (const key of LEGACY_BUSINESS_KEYS) remove(key);
            }
        }
        if (wasAvailable && available) baseState = copyObject(merged);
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

    function get(key) {
        if (available) {
            try {
                const value = window.localStorage.getItem(key);
                // 健康读取同步进内存镜像：一旦权限被收回降级，内存里已有最近读到的完整数据
                if (value === null) memory.delete(key);
                else memory.set(key, value);
                return value;
            } catch (error) {
                markUnavailable("unavailable", error);
            }
        }
        return memory.has(key) ? memory.get(key) : null;
    }

    function set(key, value) {
        const text = String(value);
        memory.set(key, text);
        if (!available) {
            pending.set(key, text);
            // 快照是整体状态，降级期不直接盲写覆盖磁盘，统一走三方合并重连
            if (key === STATE_KEY) return reconnect();

            // 小键（如共享主题键 vibe-theme）在配额满时可能单独写得进去：直接尝试，成功即算落盘
            try {
                window.localStorage.setItem(key, text);
                pending.delete(key);
            } catch (error) {
                pending.set(key, text);
                markUnavailable(isQuotaError(error) ? "quota" : "unavailable", error);
                return false;
            }
            // 若已无其它待写项，做一次完整重连确认内存与磁盘对齐后再宣布恢复
            if (pending.size === 0) reconnect();
            return true;
        }

        try {
            if (key === STATE_KEY && activeCorruptRaw !== null && !ensureDiskSnapshotSafe()) {
                return false;
            }
            window.localStorage.setItem(key, text);
            pending.delete(key);
            return true;
        } catch (error) {
            pending.set(key, text);
            markUnavailable(isQuotaError(error) ? "quota" : "unavailable", error);
            return false;
        }
    }

    function remove(key) {
        memory.delete(key);
        try {
            window.localStorage.removeItem(key);
            pending.delete(key);
            if (!available && pending.size === 0) reconnect();
        } catch (error) {
            pending.set(key, null);
            markUnavailable("unavailable", error);
        }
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
        // 若刚才 set 内部触发了重连，state 已是合并后的权威状态；镜像它而不是旧 next.theme
        const themeValue = state && state.theme !== undefined ? state.theme : next.theme;
        if (themeValue !== undefined) set(THEME_KEY, themeValue);
        if (ok && available) baseState = copyObject(state);
        return ok;
    }

    // 只用于比较两侧条目是否相等（不改写实际存盘对象）：消除启动读档补默认字段带来的假差异
    function canonicalItem(field, item) {
        if (item === undefined || item === null || typeof item !== "object") return item;
        if (field === "tasks" && typeof item.id === "string" && item.id !== "" &&
            window.TodoLogic && typeof window.TodoLogic.normalizeTask === "function") {
            const norm = window.TodoLogic.normalizeTask(item);
            if (norm) return norm;
        }
        if (field === "folders" && typeof item.name === "string") {
            return { id: item.id, name: item.name };
        }
        return item;
    }

    function sameItem(field, a, b) {
        if (a === undefined || b === undefined) return a === b;
        return stableStringify(canonicalItem(field, a)) === stableStringify(canonicalItem(field, b));
    }

    function stableStringify(value) {
        if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
        if (value && typeof value === "object") {
            return "{" + Object.keys(value).sort().map(function (k) {
                return JSON.stringify(k) + ":" + stableStringify(value[k]);
            }).join(",") + "}";
        }
        return JSON.stringify(value);
    }

    function parseList(str) {
        if (typeof str !== "string") return [];
        try {
            const data = JSON.parse(str);
            return Array.isArray(data) ? data : [];
        } catch (error) {
            return [];
        }
    }

    function byIdMap(list) {
        const map = new Map();
        for (const item of list) {
            if (!item || typeof item !== "object" || item.id === undefined || item.id === null) return null;
            map.set(String(item.id), item);
        }
        return map;
    }

    // 列表三方合并：本地没动则听磁盘的；只有本地改则用本地；两边都改时保留修改、避免丢数据。
    function mergeListField(field, baseVal, localVal, diskVal) {
        const baseList = parseList(baseVal);
        const localList = parseList(localVal);
        const diskList = parseList(diskVal);
        const bMap = byIdMap(baseList);
        const lMap = byIdMap(localList);
        const dMap = byIdMap(diskList);
        if (!bMap || !lMap || !dMap) {
            return localVal !== undefined ? localVal : JSON.stringify(diskList);
        }

        function pick(id) {
            const b = bMap.get(id);
            const l = lMap.get(id);
            const d = dMap.get(id);
            const localChanged = !sameItem(field, l, b);
            const diskChanged = !sameItem(field, d, b);
            if (!localChanged) return d;
            if (!diskChanged) return l;
            if (sameItem(field, l, d)) return l;
            if (l === undefined) return d; // 本地删、远端同时修改 → 保留远端修改
            return l;                      // 远端删本地改、或两边都改同一项 → 保留本页当前版本
        }

        const result = [];
        const added = new Set();
        const orderIds = diskList.map(function (item) { return String(item.id); })
            .concat(localList.map(function (item) { return String(item.id); }));
        for (const id of orderIds) {
            if (added.has(id)) continue;
            const item = pick(id);
            if (item !== undefined) {
                added.add(id);
                result.push(item);
            }
        }
        return JSON.stringify(result);
    }

    function mergeStates(base, local, disk) {
        const baseObj = base && base.futureSchema !== true ? base : {};
        const merged = {};
        for (const key of Object.keys(disk)) {
            if (key !== "schemaVersion" && key !== "futureSchema") merged[key] = disk[key];
        }
        const keys = new Set(Object.keys(merged).concat(Object.keys(local)));
        for (const key of keys) {
            if (key === "schemaVersion" || key === "futureSchema") continue;
            const baseVal = baseObj[key];
            const localVal = local[key];
            const diskVal = disk[key];
            const localChanged = localVal !== baseVal;
            if (LIST_FIELDS.includes(key)) {
                let value;
                if (!localChanged) value = diskVal;
                else if (diskVal === baseVal) value = localVal;
                else value = mergeListField(key, baseVal, localVal, diskVal);
                if (value === undefined) delete merged[key];
                else merged[key] = value;
            } else if (localChanged) {
                if (localVal === undefined) delete merged[key];
                else merged[key] = localVal;
            } else if (diskVal === undefined) {
                delete merged[key];
            } else {
                merged[key] = diskVal;
            }
        }
        merged.schemaVersion = SCHEMA_VERSION;
        return merged;
    }

    // 把合并后的快照字段同步回内存镜像（STATE_KEY、vibe-theme，清理业务旧键）
    function commitMemory(merged, mergedJson) {
        memory.set(STATE_KEY, mergedJson);
        if (merged.theme !== undefined) memory.set(THEME_KEY, String(merged.theme));
        else memory.delete(THEME_KEY);
        for (const key of LEGACY_BUSINESS_KEYS) memory.delete(key);
    }

    // 重连写盘：探测可写 → 读磁盘 → 与本地内存做三方合并 → 落盘 → 全部成功才恢复 available。
    // 同步返回 boolean；任何一步失败都不破坏本地内存里的未保存数据。
    function reconnect() {
        if (available) return true;
        if (reconnecting) return false;
        reconnecting = true;
        try {
            try {
                window.localStorage.setItem(PROBE_KEY, "1");
                window.localStorage.removeItem(PROBE_KEY);
                window.localStorage.getItem(STATE_KEY);
            } catch (error) {
                // 权限或配额仍未恢复：安静保持降级，不重复弹错误提示
                return false;
            }

            // 磁盘主快照若损坏，先确认坏原文已备份进 -broken，才允许下面合并写盘覆盖它
            if (!ensureDiskSnapshotSafe()) return false;

            const diskInfo = composeState(function (key) { return window.localStorage.getItem(key); });
            if (diskInfo.value.futureSchema === true) return false; // 高版本快照绝不覆写
            const localInfo = composeState(function (key) {
                return memory.has(key) ? memory.get(key) : null;
            });
            if (localInfo.value.futureSchema === true) return false;

            const merged = mergeStates(baseState, localInfo.value, diskInfo.value);
            const mergedJson = JSON.stringify(merged);
            const diskRawSnapshot = window.localStorage.getItem(STATE_KEY);

            // 1) 快照先落盘（大部分数据都在这里，写成功是最重要的一步）
            if (diskRawSnapshot !== mergedJson || diskInfo.version !== SCHEMA_VERSION) {
                window.localStorage.setItem(STATE_KEY, mergedJson);
            }
            pending.delete(STATE_KEY);

            // 2) 共享主题镜像键
            if (merged.theme !== undefined) {
                window.localStorage.setItem(THEME_KEY, String(merged.theme));
                pending.delete(THEME_KEY);
            }

            // 3) 业务旧键清理（removeItem 不占配额）
            for (const key of LEGACY_BUSINESS_KEYS) {
                window.localStorage.removeItem(key);
                pending.delete(key);
            }

            // 4) 其它本地待写键（例如损坏备份键）
            for (const entry of Array.from(pending.entries())) {
                const pKey = entry[0];
                const pVal = entry[1];
                if (pVal === null) {
                    window.localStorage.removeItem(pKey);
                    memory.delete(pKey);
                } else {
                    window.localStorage.setItem(pKey, pVal);
                    memory.set(pKey, pVal);
                }
                pending.delete(pKey);
            }

            commitMemory(merged, mergedJson);
            state = copyObject(merged);
            baseState = copyObject(merged);
            activeCorruptRaw = null;
            available = true;
            announced = false;
            for (const handler of recoverHandlers.slice()) {
                try {
                    handler();
                } catch (handlerError) {
                    console.warn("存储恢复回调失败：", handlerError);
                }
            }
            return true;
        } catch (error) {
            // 落盘途中失败（典型：快照写入时配额仍不足）：保持降级，本地未保存内容原样留在内存
            markUnavailable(isQuotaError(error) ? "quota" : "unavailable", error);
            return false;
        } finally {
            reconnecting = false;
        }
    }

    // 别的标签页直接改了旧键（测试或老代码）时，把那一个字段覆盖到快照里。
    // newValue 缺省或为 null 时回读当前存储值，与真实 StorageEvent 的读取时机一致。
    function overrideFromLegacy(key, value) {
        const field = LEGACY_FIELDS[key];
        if (!field) return null;
        const resolved = (value === null || value === undefined) ? get(key) : value;

        if (!available) {
            // 降级期收到旧键事件：先和本地未保存改动合并，绝不直接用远端字符串冲掉本地新增
            const currentLocal = readState();
            if (currentLocal.futureSchema === true) return null;
            const baseVal = baseState ? baseState[field] : undefined;
            const next = copyObject(currentLocal);
            let nextVal = resolved;
            if (LIST_FIELDS.includes(field) && currentLocal[field] !== baseVal && resolved !== baseVal) {
                nextVal = mergeListField(field, baseVal, currentLocal[field], resolved);
            } else if ((field === "sort" || field === "theme") && currentLocal[field] !== baseVal) {
                nextVal = currentLocal[field];
            }
            if (nextVal === null || nextVal === undefined) delete next[field];
            else next[field] = nextVal;
            next.schemaVersion = SCHEMA_VERSION;
            state = next;
            set(STATE_KEY, JSON.stringify(next));
            return field;
        }

        // 本页 storage.js 刚在同一事件里完成重连并清理了旧业务键：内容已合并进快照，跳过二次覆盖
        if (LEGACY_BUSINESS_KEYS.includes(key) && value !== null && value !== undefined) {
            try {
                if (window.localStorage.getItem(key) === null) {
                    state = readState();
                    return field;
                }
            } catch (error) {
                // 读异常则按原流程处理
            }
        }

        const next = Object.assign({}, readState());
        if (next.futureSchema === true) return null;
        if (resolved === null) delete next[field];
        else next[field] = resolved;
        next.schemaVersion = SCHEMA_VERSION;
        state = next;
        if (set(STATE_KEY, JSON.stringify(next)) && available) baseState = copyObject(next);
        return field;
    }

    // 跨标签 storage、回到窗口/标签页时自动尝试重连（无后台轮询）
    function tryReconnectIfNeeded() {
        if (!available) reconnect();
    }

    window.addEventListener("storage", function (event) {
        if (available) return;
        if (event.key === null || event.key === STATE_KEY || event.key === THEME_KEY ||
            hasOwn(LEGACY_FIELDS, event.key)) {
            reconnect();
        }
    });
    window.addEventListener("focus", tryReconnectIfNeeded);
    window.addEventListener("pageshow", tryReconnectIfNeeded);
    document.addEventListener("visibilitychange", function () {
        if (!document.hidden) tryReconnectIfNeeded();
    });

    window.VibeStore = {
        get available() {
            return available;
        },
        get hasUnsavedChanges() {
            return !available && pending.size > 0;
        },
        getSnapshotIssue: function () {
            return snapshotIssue ? copyObject(snapshotIssue) : null;
        },
        get: get,
        set: set,
        remove: remove,
        stateKey: STATE_KEY,
        schemaVersion: SCHEMA_VERSION,
        getState: getState,
        reloadState: reloadState,
        setState: setState,
        reconnect: reconnect,
        overrideFromLegacy: overrideFromLegacy,
        onProblem: function (handler) {
            if (typeof handler === "function") problemHandlers.push(handler);
        },
        onRecover: function (handler) {
            if (typeof handler === "function") recoverHandlers.push(handler);
        },
    };
})();
