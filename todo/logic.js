/* 待办清单里可以单独测试的纯逻辑：读档整理、重复日期、排序 */
(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    if (root) root.TodoLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
    const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
    const ISO_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
    const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
    const PRIORITY_LABEL = { high: "高", medium: "中", low: "低" };
    const REPEAT_LABEL = { none: "", daily: "每天", weekly: "每周", monthly: "每月" };
    const DEFAULT_MAX_TEXT_LENGTH = 200;

    function defaultId() {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
            return crypto.randomUUID();
        }
        return "t-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    }

    function has(object, key) {
        return Object.prototype.hasOwnProperty.call(object, key);
    }

    function parseDateString(str) {
        const parts = str.split("-").map(Number);
        // Date 构造函数会把 0-99 年当成 1900-1999；必须用 setFullYear 才能按字面年份解析
        const date = new Date(0, parts[1] - 1, parts[2]);
        date.setFullYear(parts[0], parts[1] - 1, parts[2]);
        return date;
    }

    function formatDate(date) {
        const year = String(date.getFullYear()).padStart(4, "0");
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
    }

    // 形状合法还不够：像 2026-02-30 这种日期会被 Date 静默归一到 3 月 2 日
    function isValidDateString(str) {
        return typeof str === "string" && DATE_PATTERN.test(str) &&
            formatDate(parseDateString(str)) === str;
    }

    function todayString(date) {
        const now = date || new Date();
        const month = String(now.getMonth() + 1).padStart(2, "0");
        const day = String(now.getDate()).padStart(2, "0");
        return `${now.getFullYear()}-${month}-${day}`;
    }

    // 时间字段只接受 ISO 字符串并统一成 UTC；老数据或坏值一律补 null，不伪造时间
    function normalizeTimestamp(value) {
        if (typeof value !== "string" || !ISO_TIME_PATTERN.test(value)) return null;
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    }

    // ISO UTC 时间换算成本地日历日，用于按自然周统计完成时间
    function localDateOfTimestamp(value) {
        const iso = normalizeTimestamp(value);
        return iso === null ? null : formatDate(new Date(Date.parse(iso)));
    }

    // 自然周：周一到周日（含今天），与「本周」智能视图同一口径
    function weekBounds(today) {
        const base = isValidDateString(today) ? parseDateString(today) : parseDateString(todayString());
        const daysFromMonday = (base.getDay() + 6) % 7;
        const monday = new Date(base.getFullYear(), base.getMonth(), base.getDate() - daysFromMonday);
        const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
        return { monday: formatDate(monday), sunday: formatDate(sunday) };
    }

    // 有完成时间且落在本自然周的已完成任务数；老数据 completedAt 为 null，不计入也不伪造历史
    function completedInWeek(items, today) {
        const bounds = weekBounds(today);
        return (items || []).filter(item => {
            if (!item || item.done !== true) return false;
            const day = localDateOfTimestamp(item.completedAt);
            return day !== null && day >= bounds.monday && day <= bounds.sunday;
        }).length;
    }

    function normalizeTask(raw, options) {
        if (!raw || typeof raw !== "object") return null;

        const opts = options || {};
        const newId = typeof opts.newId === "function" ? opts.newId : defaultId;
        const maxTextLength = Number.isFinite(opts.maxTextLength)
            ? opts.maxTextLength
            : DEFAULT_MAX_TEXT_LENGTH;
        const priorities = opts.priorities || PRIORITY_LABEL;
        const repeats = opts.repeats || REPEAT_LABEL;

        const text = typeof raw.text === "string"
            ? raw.text.trim().slice(0, maxTextLength)
            : "";
        if (text === "") return null;

        const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : newId();
        const priority = has(priorities, raw.priority) ? raw.priority : "medium";
        const repeat = has(repeats, raw.repeat) ? raw.repeat : "none";

        return {
            id: id,
            text: text,
            done: raw.done === true,
            priority: priority,
            due: isValidDateString(raw.due) ? raw.due : "",
            repeat: repeat,
            seriesId: typeof raw.seriesId === "string" && raw.seriesId !== "" ? raw.seriesId : id,
            folderId: typeof raw.folderId === "string" ? raw.folderId : "",
            order: Number.isFinite(raw.order) ? raw.order : null,
            generatedFrom: typeof raw.generatedFrom === "string" && raw.generatedFrom !== ""
                ? raw.generatedFrom
                : null,
            autoGenerated: raw.autoGenerated === true,
            // 月度锚点只对月度重复有意义，其他重复或旧数据里的残留值一律清掉
            anchorDay: repeat === "monthly" &&
                Number.isInteger(raw.anchorDay) && raw.anchorDay >= 1 && raw.anchorDay <= 31
                ? raw.anchorDay
                : null,
            createdAt: normalizeTimestamp(raw.createdAt),
            completedAt: normalizeTimestamp(raw.completedAt),
        };
    }

    // 从"今天或原到期日"往后推一个周期。过期的重复任务只生成下一次，不补历史。
    // 月度重复记住锚点日，避免 1/31 -> 2/28 -> 3/28 越走越早。
    function nextDueInfo(task, today) {
        const todayDate = today || todayString();
        const due = task.due;
        const fromToday = !(due !== "" && due > todayDate);
        const base = fromToday ? parseDateString(todayDate) : parseDateString(due);
        let anchorDay = null;

        if (task.repeat === "daily") {
            base.setDate(base.getDate() + 1);
        } else if (task.repeat === "weekly") {
            base.setDate(base.getDate() + 7);
        } else if (task.repeat === "monthly") {
            // 有合法锚点就始终按锚点走：2/28 完成时仍然回到 3/31；
            // 老数据无锚点或锚点非法（负数/0/小数/超界）时按基准日（今天或原到期日）的日号起算
            const hasAnchor = Number.isInteger(task.anchorDay) && task.anchorDay >= 1 && task.anchorDay <= 31;
            anchorDay = hasAnchor ? task.anchorDay : base.getDate();
            base.setDate(1);
            base.setMonth(base.getMonth() + 1);
            // 1 月 31 日 + 1 个月没有 2 月 31 日，收拢到当月最后一天；
            // setFullYear 避免 0-99 年被 Date 构造器当成 1900-1999 年算闰年
            const endOfMonth = new Date(0, base.getMonth() + 1, 0);
            endOfMonth.setFullYear(base.getFullYear(), base.getMonth() + 1, 0);
            base.setDate(Math.min(anchorDay, endOfMonth.getDate()));
        }

        return { due: formatDate(base), anchorDay: anchorDay };
    }

    // 自动：未完成排前面，再按优先级，最后按截止日期
    // 手动：同样把已完成沉底，其余按用户拖出来的 order 排
    function sortTasks(items, mode, options) {
        const opts = options || {};
        const how = mode || opts.fallbackMode || "auto";
        const rank = opts.priorityRank || PRIORITY_RANK;

        if (how === "manual") {
            return items.slice().sort(function (a, b) {
                if (a.done !== b.done) return a.done ? 1 : -1;
                const byOrder = (a.order ?? 0) - (b.order ?? 0);
                if (byOrder !== 0) return byOrder;
                return a.id.localeCompare(b.id);
            });
        }

        return items.slice().sort(function (a, b) {
            if (a.done !== b.done) return a.done ? 1 : -1;
            const byPriority = rank[a.priority] - rank[b.priority];
            if (byPriority !== 0) return byPriority;
            return (a.due || "9999-12-31").localeCompare(b.due || "9999-12-31");
        });
    }

    // 智能视图：逾期 / 今天 / 本周（自然周，周一到周日），只看未完成且有到期日的任务
    // 今天和本周可以重叠：本周包含今天，也可能包含本周内更早到期的任务
    function smartViewMatch(task, view, today) {
        if (view === "all") return true;
        if (!task || task.done) return false;

        const due = typeof task.due === "string" ? task.due : "";
        if (!isValidDateString(due)) return false;

        const base = today || todayString();
        if (view === "overdue") return due < base;
        if (view === "today") return due === base;
        if (view === "week") {
            const bounds = weekBounds(base);
            return due >= bounds.monday && due <= bounds.sunday;
        }
        return false;
    }

    return {
        DATE_PATTERN: DATE_PATTERN,
        PRIORITY_RANK: PRIORITY_RANK,
        PRIORITY_LABEL: PRIORITY_LABEL,
        REPEAT_LABEL: REPEAT_LABEL,
        parseDateString: parseDateString,
        formatDate: formatDate,
        isValidDateString: isValidDateString,
        todayString: todayString,
        normalizeTimestamp: normalizeTimestamp,
        localDateOfTimestamp: localDateOfTimestamp,
        weekBounds: weekBounds,
        completedInWeek: completedInWeek,
        normalizeTask: normalizeTask,
        nextDueInfo: nextDueInfo,
        sortTasks: sortTasks,
        smartViewMatch: smartViewMatch,
    };
});
