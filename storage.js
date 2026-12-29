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
    const FIELD_BROKEN_KEYS = {
        tasks: "vibe-todo-tasks-broken",
        folders: "vibe-todo-folders-broken",
    };
    const LEGACY_LIST_KEYS = { "vibe-todo-tasks": "tasks", "vibe-todo-folders": "folders" };

    // available：当前改动能否持久化到 localStorage（false 时页面提示「改动不会保存」）。
    // pending：尚未确认落盘的本地写入（key -> string，value 为 null 表示待删除）。
    // baseState：最近一次与磁盘内容一致的状态快照，重连三方合并时作为共同基线；降级期间冻结不更新。
    let available = true;
    let announced = false;
    let state = null;
    let baseState = null;
    let reconnecting = false;
    // 主快照/字段损坏保护：activeCorruptRaw 记录磁盘上尚未确认备份的坏快照原文，
    // activeDiskFieldSig 标记磁盘上当前正在保护的坏字段批次（用于同一次故障只提示一次）。
    // snapshotIssue 记录最近一次损坏及备份结果，seq 供界面去重提示。
    let activeCorruptRaw = null;
    let activeDiskFieldSig = null;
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

    // 列表字段（tasks/folders）合法值是「JSON 数组字符串」；null/undefined 代表尚未写入，不算损坏
    function isCorruptFieldValue(value) {
        if (value === null || value === undefined) return false;
        if (typeof value !== "string") return true;
        try {
            return !Array.isArray(JSON.parse(value));
        } catch (error) {
            return true;
        }
    }

    function rawFieldText(value) {
        return typeof value === "string" ? value : JSON.stringify(value);
    }

    function collectCorruptFields(obj) {
        const broken = {};
        for (const field of LIST_FIELDS) {
            if (!hasOwn(obj, field)) continue;
            if (isCorruptFieldValue(obj[field])) broken[field] = rawFieldText(obj[field]);
        }
        return broken;
    }

    function fieldSignature(fieldBroken) {
        const ordered = {};
        for (const field of LIST_FIELDS) {
            if (hasOwn(fieldBroken, field)) ordered[field] = fieldBroken[field];
        }
        return "fields:" + JSON.stringify(ordered);
    }

    function applyCleanFields(merged, fieldBroken) {
        for (const field of Object.keys(fieldBroken)) merged[field] = "[]";
    }

    // 把一段坏原文安全存进指定备份键；已在备份键里则幂等认可，失败绝不把备份键塞进 pending 延后乱写
    function backupRawKey(key, raw) {
        try {
            if (window.localStorage.getItem(key) === raw) {
                memory.set(key, raw);
                pending.delete(key);
                return true;
            }
        } catch (error) {
            // 读备份键异常时继续尝试直接写入备份
        }
        try {
            window.localStorage.setItem(key, raw);
            memory.set(key, raw);
            pending.delete(key);
            return true;
        } catch (error) {
            pending.delete(key);
            markUnavailable(isQuotaError(error) ? "quota" : "unavailable", error);
            return false;
        }
    }

    // 备份 readState 合成视图（快照字段或旧业务键覆盖）里的坏字段；按签名去重，同一次故障不重复 bump seq
    function backupFieldsForRead(fieldBroken) {
        const sig = fieldSignature(fieldBroken);
        const isNewEpisode = activeDiskFieldSig !== sig;
        activeDiskFieldSig = sig;
        let allBackedUp = true;
        for (const field of LIST_FIELDS) {
            if (!hasOwn(fieldBroken, field)) continue;
            if (!backupRawKey(FIELD_BROKEN_KEYS[field], fieldBroken[field])) allBackedUp = false;
        }
        noteSnapshotIssue(sig, allBackedUp, isNewEpisode);
        return allBackedUp;
    }

    // 备份失败进入降级时：内存里用干净空列表保证界面可用，磁盘上的坏字段原文与旧键一律不动
    function degradeWithCleanFields(merged, fieldBroken) {
        applyCleanFields(merged, fieldBroken);
        memory.set(STATE_KEY, JSON.stringify(merged));
        if (Object.keys(fieldBroken).length > 0) {
            for (const key of LEGACY_BUSINESS_KEYS) memory.delete(key);
        }
        state = merged;
        return merged;
    }

    // 覆盖主快照或清理旧业务键前的安全闸：磁盘上任何坏原文（整段快照、tasks/folders 字段、旧业务键）
    // 都必须先备份到对应 -broken。备份成功（或备份键里已有这份原文）才放行；任一备份失败则磁盘原文一字不动并转降级。
    function ensureDiskSnapshotSafe() {
        let raw;
        try {
            raw = window.localStorage.getItem(STATE_KEY);
        } catch (error) {
            markUnavailable("unavailable", error);
            return false;
        }
        if (raw === null) {
            activeCorruptRaw = null;
            activeDiskFieldSig = null;
            return true;
        }

        const outerCorrupt = isCorruptSnapshotRaw(raw);
        let outerObj = null;
        if (!outerCorrupt) {
            outerObj = JSON.parse(raw);
            if (Number.isInteger(outerObj.schemaVersion) && outerObj.schemaVersion > SCHEMA_VERSION) {
                activeCorruptRaw = null;
                activeDiskFieldSig = null;
                return true; // 高版本快照只读保护，不判字段损坏、不备份也不覆写
            }
        }

        if (outerCorrupt) {
            const isNewEpisode = activeCorruptRaw !== raw;
            activeCorruptRaw = raw;
            const outerBackedUp = backupRawKey(BROKEN_STATE_KEY, raw);
            noteSnapshotIssue(raw, outerBackedUp, isNewEpisode);
            if (!outerBackedUp) return false;
        } else {
            activeCorruptRaw = null;
        }

        const diskFieldBroken = {};
        if (outerObj) {
            for (const field of LIST_FIELDS) {
                if (hasOwn(outerObj, field) && isCorruptFieldValue(outerObj[field])) {
                    diskFieldBroken[field] = rawFieldText(outerObj[field]);
                }
            }
        }
        try {
            for (const legacyKey of Object.keys(LEGACY_LIST_KEYS)) {
                const field = LEGACY_LIST_KEYS[legacyKey];
                const legacyRaw = window.localStorage.getItem(legacyKey);
                if (isCorruptFieldValue(legacyRaw) && !hasOwn(diskFieldBroken, field)) {
                    diskFieldBroken[field] = legacyRaw;
                }
            }
        } catch (error) {
            markUnavailable("unavailable", error);
            return false;
        }

        if (Object.keys(diskFieldBroken).length > 0) {
            const sig = fieldSignature(diskFieldBroken);
            const isNewFieldEpisode = activeDiskFieldSig !== sig;
            activeDiskFieldSig = sig;
            let allBackedUp = true;
            for (const field of LIST_FIELDS) {
                if (!hasOwn(diskFieldBroken, field)) continue;
                if (!backupRawKey(FIELD_BROKEN_KEYS[field], diskFieldBroken[field])) allBackedUp = false;
            }
            noteSnapshotIssue(sig, allBackedUp, isNewFieldEpisode);
            if (!allBackedUp) return false;
        } else {
            activeDiskFieldSig = null;
        }
        return true;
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

        const outerCorrupt = info.corruptRaw !== null && info.corruptRaw !== undefined;
        const fieldBroken = collectCorruptFields(merged);
        const hasFieldBroken = Object.keys(fieldBroken).length > 0;

        // 降级期只整理内存视图（坏字段在界面按空列表显示），磁盘坏原文与旧键一律不动
        if (!available) {
            if (outerCorrupt || hasFieldBroken) return degradeWithCleanFields(merged, fieldBroken);
            return merged;
        }

        // 主快照整体损坏：先确认整段坏原文已备份到 -broken，才允许写回干净 v2 快照
        if (outerCorrupt && !ensureDiskSnapshotSafe()) {
            return degradeWithCleanFields(merged, fieldBroken);
        }

        // 字段级损坏（或主快照损坏叠加旧业务键坏字段）：先备份坏字段原文，再把干净字段写回主快照自愈。
        // 只替换坏字段为 "[]"，同快照里健康的另一个字段原样保留；备份失败则保留磁盘坏原文不动并降级。
        if (hasFieldBroken) {
            if (!backupFieldsForRead(fieldBroken)) {
                return degradeWithCleanFields(merged, fieldBroken);
            }
            applyCleanFields(merged, fieldBroken);
            if (set(STATE_KEY, JSON.stringify(merged))) {
                for (const key of LEGACY_BUSINESS_KEYS) remove(key);
                activeCorruptRaw = null;
                activeDiskFieldSig = null;
                if (wasAvailable && available) baseState = copyObject(merged);
            }
            state = merged;
            return merged;
        }

        activeCorruptRaw = null;
        activeDiskFieldSig = null;
        if (outerCorrupt) {
            if (set(STATE_KEY, JSON.stringify(merged))) {
                for (const key of LEGACY_BUSINESS_KEYS) remove(key);
                if (wasAvailable && available) baseState = copyObject(merged);
            }
            state = merged;
            return merged;
        }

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
            if (key === STATE_KEY && (activeCorruptRaw !== null || activeDiskFieldSig !== null) &&
                !ensureDiskSnapshotSafe()) {
                pending.set(key, text);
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
    // 可选 bases 由持有内存列表的调用方（app.js）显式传入，标明本次 patch 是基于哪份列表快照改出来的；
    // 未传时回退到本模块上次缓存的 state（适用于 theme 等不持有独立列表副本的调用方）。
    function setState(patch, bases) {
        // readState 会刷新缓存 state，先留住调用方上次读到的基线快照，供并发写三方合并使用
        const known = state;
        const wasAvailable = available;
        // 每次写都从当前存储重新合并：老代码/测试直接改了旧键也不会被旧缓存覆盖
        const current = readState();
        if (current.futureSchema === true) {
            console.warn("本地快照来自更新版本，拒绝用旧格式覆写");
            return false;
        }
        const next = Object.assign({}, current, patch, { schemaVersion: SCHEMA_VERSION });
        // 并发写防护：其他标签页已写入磁盘、但 storage 事件尚未派发到本页时，
        // 本页传来的 tasks/folders 仍是基于旧基线改出的数组，直接覆盖会整批洗掉对方改动。
        // 以「本页上次同步到的快照」为共同基线做列表三方合并：
        // 本页没改动的列表字段一律采用磁盘最新值；两边都改了则逐项合并（保留新增/修改、正确保留删除）。
        if (wasAvailable && available && known && known.futureSchema !== true) {
            for (const field of LIST_FIELDS) {
                if (!hasOwn(patch, field) || typeof patch[field] !== "string") continue;
                const baseVal = bases && hasOwn(bases, field) ? bases[field] : known[field];
                const localVal = patch[field];
                const diskVal = current[field];
                if (localVal === baseVal) {
                    if (diskVal === undefined) delete next[field];
                    else next[field] = diskVal;
                } else if (diskVal !== baseVal) {
                    next[field] = mergeListField(field, baseVal, localVal, diskVal);
                }
            }
        }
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
            activeDiskFieldSig = null;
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
        const corruptFieldVal = LIST_FIELDS.includes(field) && isCorruptFieldValue(resolved);

        if (!available) {
            // 降级期收到旧键事件：先和本地未保存改动合并，绝不直接用远端字符串冲掉本地新增
            const currentLocal = readState();
            if (currentLocal.futureSchema === true) return null;
            const baseVal = baseState ? baseState[field] : undefined;
            const next = copyObject(currentLocal);
            let nextVal = corruptFieldVal ? "[]" : resolved;
            if (!corruptFieldVal && LIST_FIELDS.includes(field) &&
                currentLocal[field] !== baseVal && resolved !== baseVal) {
                nextVal = mergeListField(field, baseVal, currentLocal[field], resolved);
            } else if ((field === "sort" || field === "theme") && currentLocal[field] !== baseVal) {
                nextVal = currentLocal[field];
            }
            if (nextVal === null || nextVal === undefined) delete next[field];
            else next[field] = nextVal;
            next.schemaVersion = SCHEMA_VERSION;
            state = next;
            if (corruptFieldVal) {
                const backedUp = backupRawKey(FIELD_BROKEN_KEYS[field], rawFieldText(resolved));
                noteSnapshotIssue("legacy:" + field + ":" + rawFieldText(resolved), backedUp, true);
            }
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
        if (corruptFieldVal) {
            const backedUp = backupRawKey(FIELD_BROKEN_KEYS[field], rawFieldText(resolved));
            noteSnapshotIssue("legacy:" + field + ":" + rawFieldText(resolved), backedUp, true);
            next[field] = "[]";
            next.schemaVersion = SCHEMA_VERSION;
            state = next;
            if (!backedUp) {
                set(STATE_KEY, JSON.stringify(next));
                return field;
            }
        } else if (resolved === null) {
            delete next[field];
        } else {
            next[field] = resolved;
        }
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
