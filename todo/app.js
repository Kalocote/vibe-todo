const input = document.querySelector("#taskInput");
const dueInput = document.querySelector("#dueInput");
const prioritySelect = document.querySelector("#prioritySelect");
const repeatSelect = document.querySelector("#repeatSelect");
const addPanel = document.querySelector(".add-panel");
const addOptionsBtn = document.querySelector("#addOptionsBtn");
const searchInput = document.querySelector("#searchInput");
const searchWrap = document.querySelector("#searchWrap");
const searchToggle = document.querySelector("#searchToggle");
const searchClear = document.querySelector("#searchClear");
const resetFiltersBtn = document.querySelector("#resetFilters");
const priorityFilter = document.querySelector("#priorityFilter");
const sortModeSelect = document.querySelector("#sortMode");
const folderChips = document.querySelector("#folderChips");
const backToFolders = document.querySelector("#backToFolders");
const folderTitle = document.querySelector("#folderTitle");
const listTitle = document.querySelector("#listTitle");
const listCount = document.querySelector("#listCount");
const list = document.querySelector("#taskList");
const hint = document.querySelector("#hint");
const filterBtns = document.querySelectorAll(".filter[data-filter]");
const smartBtns = document.querySelectorAll(".filter[data-smart]");
const clearBtn = document.querySelector("#clearDone");
const exportBtn = document.querySelector("#exportBtn");
const importBtn = document.querySelector("#importBtn");
const importFile = document.querySelector("#importFile");

const STORAGE_KEY = "vibe-todo-tasks";
const FOLDERS_KEY = "vibe-todo-folders";
const SORT_KEY = "vibe-todo-sort";
const THEME_KEY = "vibe-theme";
const STATE_KEY = window.VibeStore.stateKey;
const PRIORITY_LABEL = window.TodoLogic.PRIORITY_LABEL;
const PRIORITY_RANK = window.TodoLogic.PRIORITY_RANK;
const REPEAT_LABEL = window.TodoLogic.REPEAT_LABEL;
const DATE_PATTERN = window.TodoLogic.DATE_PATTERN;
const isValidDateString = window.TodoLogic.isValidDateString;
const MAX_TEXT_LENGTH = 200;

let currentFilter = "all";
let currentSmart = "all";    // "all"=普通视图，其余=今天/本周/逾期
let currentFolder = "all";   // "all"=全部，""=未分类，其余=文件夹 id
let sortMode = window.VibeStore.getState().sort === "manual" ? "manual" : "auto";
let draggedTaskId = null;
let editingId = null;
let editDraft = null;
let lastRenderedData = "";
let lastRenderedDay = todayString();
const startupIssues = {};
let lastSnapshotIssueSeq = 0;
let searchTimer = null;
let dataVersion = 0;

// 存储出问题时每次降级周期提示一次；提示文案按"空间满"和"完全不可用"区分
window.VibeStore.onProblem(function (info) {
    showToast(info.kind === "quota"
        ? "保存失败：浏览器存储空间已满，本次改动只保留在当前页面"
        : "保存失败：浏览器存储不可用，本次改动只保留在当前页面");
    hint.textContent = hintText();
    if (window.TodoUI) window.TodoUI.refreshSettingsSummary();
});

// 重连写盘成功：把三方合并后的最新快照同步进界面，统一给一条恢复提示；
// 若合并未改变列表内容、撤销按钮仍在有效倒计时，则等撤销结束后再提示，不抢撤销按钮。
window.VibeStore.onRecover(function () {
    syncFromStorage({ silentToast: true });
    hint.textContent = hintText();
    if (window.TodoUI) window.TodoUI.refreshSettingsSummary();
    if (window.TodoUI && typeof window.TodoUI.showToastWhenIdle === "function") {
        window.TodoUI.showToastWhenIdle("storage-recovered", function () {
            showToast("已恢复自动保存");
        });
    } else {
        showToast("已恢复自动保存");
    }
});

function issueMessage(issues, prefix) {
    const found = [issues.tasks, issues.folders].filter(Boolean);
    if (found.length === 0) return "";
    const backupFailed = found.some(item => !item.backedUp);
    return prefix + (backupFailed ? "本地数据损坏，且备份失败" : "本地数据损坏，已备份原数据");
}

// 主快照损坏提示：按 storage.js 的序号去重，同一次损坏只提示一次；备份失败如实告知「备份失败」
function takeSnapshotIssueMessage(prefix) {
    if (typeof window.VibeStore.getSnapshotIssue !== "function") return "";
    const issue = window.VibeStore.getSnapshotIssue();
    if (!issue || issue.seq === lastSnapshotIssueSeq) return "";
    lastSnapshotIssueSeq = issue.seq;
    return (prefix || "") + (issue.backedUp ? "本地数据损坏，已备份原数据" : "本地数据损坏，且备份失败");
}

// 输入法还在选词时，回车/Esc 不应该触发页面操作
function isComposing(event) {
    return event.isComposing || event.keyCode === 229;
}

function newId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
        return window.crypto.randomUUID();
    }
    return "t-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

// 把读到的任意数据整理成标准任务；不合法就返回 null
// 具体规则在 todo/logic.js 里，方便单独做单元测试
function normalizeTask(raw) {
    return window.TodoLogic.normalizeTask(raw, {
        newId: newId,
        maxTextLength: MAX_TEXT_LENGTH,
        priorities: PRIORITY_LABEL,
        repeats: REPEAT_LABEL,
    });
}

function normalizeFolder(raw) {
    if (!raw || typeof raw !== "object") return null;
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (name === "") return null;
    return {
        id: typeof raw.id === "string" && raw.id !== "" ? raw.id : newId(),
        name: name.slice(0, 24),
    };
}

let legacyTaskShape = false;

function loadTasks(issues) {
    const saved = window.VibeStore.getState().tasks;
    if (saved === null || saved === undefined) return [];

    try {
        const data = JSON.parse(saved);
        if (!Array.isArray(data)) throw new Error("不是任务数组");
        if (data.some(t => t && typeof t === "object" &&
            (!Object.prototype.hasOwnProperty.call(t, "createdAt") ||
             !Object.prototype.hasOwnProperty.call(t, "completedAt")))) {
            legacyTaskShape = true;
        }
        return data.map(normalizeTask).filter(Boolean);
    } catch (error) {
        // 数据坏了也不能白屏：先备份原文（兜底路径，正常情况 storage.js 已先备份并自愈），再从空列表开始
        console.warn("本地任务数据损坏：", error);
        const rawText = typeof saved === "string" ? saved : JSON.stringify(saved);
        const backedUp = window.VibeStore.set(STORAGE_KEY + "-broken", rawText);
        if (issues) issues.tasks = { backedUp: backedUp };
        return [];
    }
}

function loadFolders(issues) {
    const saved = window.VibeStore.getState().folders;
    if (saved === null || saved === undefined) return [];

    try {
        const data = JSON.parse(saved);
        if (!Array.isArray(data)) throw new Error("不是任务列表数组");
        const seen = new Set();
        return data.map(normalizeFolder).filter(Boolean).filter(function (folder) {
            if (seen.has(folder.id)) return false;
            seen.add(folder.id);
            return true;
        });
    } catch (error) {
        console.warn("本地文件夹数据损坏：", error);
        const rawText = typeof saved === "string" ? saved : JSON.stringify(saved);
        const backedUp = window.VibeStore.set(FOLDERS_KEY + "-broken", rawText);
        if (issues) issues.folders = { backedUp: backedUp };
        return [];
    }
}

// 快照来自更高版本时，旧页绝不把里面的数据当损坏来"修复"或覆写，只读提示即可
const futureSchema = window.VibeStore.getState().futureSchema === true;
let folders = futureSchema ? [] : loadFolders(startupIssues);
let tasks = futureSchema ? [] : loadTasks(startupIssues);
// 内存 tasks/folders 各自对应的基线快照字符串：只在从 store 重读或写盘落定时更新。
// 不能直接用 getState() 当基线：saveSortMode 等只写非列表字段也会刷新 getState()，
// 而内存列表仍是旧的，那样会把对方刚新增的数据误判成「本页删掉了」。
let baseRawTasks = window.VibeStore.getState().tasks;
let baseRawFolders = window.VibeStore.getState().folders;
let adoptingMerged = false;

// 存储可能被手工改成重复 id：读档就去重并落盘，避免 render 复用同一行产生幽灵任务
function dedupeLoadedTasks() {
    const before = tasks.map(task => task.id);
    ensureUniqueIds(tasks);
    if (tasks.some((task, index) => task.id !== before[index])) saveTasks();
}
if (!futureSchema) dedupeLoadedTasks();

// 文件夹被删掉后，残留的归属统一回到"未分类"
for (const task of tasks) {
    if (task.folderId !== "" && !folders.some(f => f.id === task.folderId)) {
        task.folderId = "";
    }
}

// 老数据没有 order：补到现有最大 order 之后，保持数组顺序，手动排序才稳定
function migrateTaskOrder(items) {
    let max = -1;
    for (const task of items) {
        if (Number.isFinite(task.order) && task.order > max) max = task.order;
    }
    let next = max + 1;
    for (const task of items) {
        if (!Number.isFinite(task.order)) task.order = next++;
    }
}

migrateTaskOrder(tasks);

// 老任务的时间字段已在 normalizeTask 里补成 null；写回一次让磁盘快照也统一
if (legacyTaskShape) saveTasks();

// 任务、文件夹、排序写进同一份快照，避免只写了一半就出异常
// 未来版本快照只读：任何写入尝试都撤回界面上的临时改动并提示，绝不覆写快照
function isReadOnly() {
    return window.VibeStore.getState().futureSchema === true;
}

function readOnlyBlocked() {
    if (!isReadOnly()) return false;
    tasks = [];
    folders = [];
    clearUndoState();
    updateSortSelect();
    renderFolders();
    render();
    showToast("本地数据来自更新版本，当前只读，请升级后再编辑");
    return true;
}

function saveTasks() {
    if (readOnlyBlocked()) return;
    const localJson = JSON.stringify(tasks);
    window.VibeStore.setState({ tasks: localJson }, { tasks: baseRawTasks });
    if (!adoptingMerged && window.VibeStore.getState().tasks !== localJson) {
        adoptMergedListsAfterSave();
    }
    baseRawTasks = window.VibeStore.getState().tasks;
}

function saveFolders() {
    if (readOnlyBlocked()) return;
    const localJson = JSON.stringify(folders);
    window.VibeStore.setState({ folders: localJson }, { folders: baseRawFolders });
    if (!adoptingMerged && window.VibeStore.getState().folders !== localJson) {
        adoptMergedListsAfterSave();
    }
    baseRawFolders = window.VibeStore.getState().folders;
}

// 同时改 folders 和/或 tasks 时一次原子落盘，避免先存一个触发合并重读、把内存里另一个未落盘的改动冲掉
function saveAllState() {
    if (readOnlyBlocked()) return;
    const localFolders = JSON.stringify(folders);
    const localTasks = JSON.stringify(tasks);
    window.VibeStore.setState(
        { folders: localFolders, tasks: localTasks, sort: sortMode },
        { folders: baseRawFolders, tasks: baseRawTasks },
    );
    const saved = window.VibeStore.getState();
    if (!adoptingMerged && (saved.folders !== localFolders || saved.tasks !== localTasks)) {
        adoptMergedListsAfterSave();
    }
    baseRawFolders = window.VibeStore.getState().folders;
    baseRawTasks = window.VibeStore.getState().tasks;
}

// setState 落盘时若合并进了其他标签页刚写入、本页 storage 事件还没处理的改动，
// 立刻复用跨页同步把内存列表、sortMode 和界面切到合并后的权威状态（无撤销占用时静默不弹提示），
// 同时递增 dataVersion 让本次操作基于旧基线取的撤销快照失效，避免撤销把对方数据一并抹掉。
// 若原本正在展示撤销提示，作废后必须换成带自动隐藏定时器的普通同步提示，
// 不能留下没有撤销状态、没有定时器的死「撤销」按钮，也不能卡住后面排队的提示。
function adoptMergedListsAfterSave() {
    if (adoptingMerged) return;
    adoptingMerged = true;
    const hadUndo = Boolean(undoState);
    try {
        dataVersion += 1;
        clearUndoState();
        syncFromStorage({ silentToast: true });
        if (hadUndo && !isReadOnly()) showToast("已同步其他标签页的改动");
    } finally {
        adoptingMerged = false;
    }
}

// 日期工具统一用 logic.js，避免两份定义漂移
function todayString() {
    return window.TodoLogic.todayString();
}

function parseDateString(str) {
    return window.TodoLogic.parseDateString(str);
}

// 从"今天或原到期日"往后推一个周期。过期的重复任务只生成下一次，不补历史。
// 月度重复记住锚点日，避免 1/31 -> 2/28 -> 3/28 越走越早。
function nextDueInfo(task) {
    return window.TodoLogic.nextDueInfo(task, todayString());
}

function makeNextOccurrence(task) {
    const next = nextDueInfo(task);
    return {
        id: newId(),
        text: task.text,
        done: false,
        priority: task.priority,
        due: next.due,
        repeat: task.repeat,
        anchorDay: next.anchorDay,
        seriesId: task.seriesId,
        generatedFrom: task.id,
        autoGenerated: true,
        folderId: task.folderId,
        order: nextOrder(),
        createdAt: new Date().toISOString(),
        completedAt: null,
    };
}

function setDone(task, done) {
    task.done = done;
    task.completedAt = done ? new Date().toISOString() : null;

    if (task.repeat !== "none") {
        if (done) {
            // 同一串里已经有待办就不重复生成
            const hasPending = tasks.some(
                t => t !== task && t.seriesId === task.seriesId && !t.done
            );
            if (!hasPending) tasks.push(makeNextOccurrence(task));
        } else {
            // 取消完成时，顺着自动生成链找回自己的后代待办；
            // 用户改过（autoGenerated=false）或老数据（没有 generatedFrom）都保留。
            const descendants = new Set([task.id]);
            let changed = true;
            while (changed) {
                changed = false;
                for (const t of tasks) {
                    if (t.autoGenerated === true && t.generatedFrom &&
                        descendants.has(t.generatedFrom) && !descendants.has(t.id)) {
                        descendants.add(t.id);
                        changed = true;
                    }
                }
            }
            tasks = tasks.filter(
                t => t === task || !(descendants.has(t.id) && !t.done)
            );
        }
    }

    saveTasks();
    render();
}

function dueInfo(task) {
    if (task.due === "") return null;
    const short = task.due.slice(5).replace("-", "/");
    // 已完成的任务不再提示逾期，只保留日期
    if (task.done) return { text: `截止 ${short}`, cls: "" };
    if (task.due < todayString()) return { text: `逾期 ${short}`, cls: "overdue" };
    if (task.due === todayString()) return { text: "今天到期", cls: "today" };
    return { text: `截止 ${short}`, cls: "" };
}

// 自动：未完成排前面，再按优先级，最后按截止日期
// 手动：同样把已完成沉底，其余按用户拖出来的 order 排
function sortTasks(items, mode) {
    return window.TodoLogic.sortTasks(items, mode, {
        fallbackMode: sortMode,
        priorityRank: PRIORITY_RANK,
    });
}

function visibleTasks(mode) {
    const query = searchInput.value.trim().toLowerCase();

    return sortTasks(tasks.filter(function (task) {
        if (currentFilter === "active" && task.done) return false;
        if (currentFilter === "done" && !task.done) return false;
        if (currentFolder === "") {
            if (task.folderId !== "") return false;
        } else if (currentFolder !== "all" && task.folderId !== currentFolder) {
            return false;
        }
        if (priorityFilter.value !== "all" && task.priority !== priorityFilter.value) return false;
        if (query !== "" && !task.text.toLowerCase().includes(query)) return false;
        if (!window.TodoLogic.smartViewMatch(task, currentSmart, todayString())) return false;
        return true;
    }), mode);
}

function saveSortMode() {
    window.VibeStore.setState({ sort: sortMode });
}

function updateSortSelect() {
    sortModeSelect.value = sortMode;
}

function nextOrder() {
    let max = -1;
    for (const task of tasks) {
        if (Number.isFinite(task.order) && task.order > max) max = task.order;
    }
    return max + 1;
}

function byId(id) {
    return tasks.find(t => t.id === id);
}

function ensureValidCurrentFolder() {
    if (currentFolder === "all" || currentFolder === "") return;
    if (!folders.some(f => f.id === currentFolder)) {
        currentFolder = "all";
    }
}

// 手动排序用中点值插入，次数多了会出现很长小数；这里按当前顺序重新编号
function compactOrders() {
    const sorted = tasks.slice().sort(function (a, b) {
        const byDone = (a.done === b.done) ? 0 : (a.done ? 1 : -1);
        if (byDone !== 0) return byDone;
        const byOrder = (a.order ?? 0) - (b.order ?? 0);
        if (byOrder !== 0) return byOrder;
        return a.id.localeCompare(b.id);
    });
    sorted.forEach(function (task, index) {
        task.order = index;
    });
}

function clearTransientState() {
    editingId = null;
    editDraft = null;
    draggedTaskId = null;
    if (undoState) clearTimeout(undoState.timer);
    undoState = null;
    clearDropMarks();
}

function clearDropMarks() {
    for (const el of list.querySelectorAll(".drop-before, .drop-after")) {
        el.classList.remove("drop-before", "drop-after");
    }
    for (const el of folderChips.querySelectorAll(".drop-target")) {
        el.classList.remove("drop-target");
    }
}

// 区分键盘与鼠标：只有键盘打开菜单时才主动把焦点移进菜单，
// 鼠标点击不出现蓝色焦点框，保持原有视觉不变
let keyboardNav = false;
document.addEventListener("keydown", function () { keyboardNav = true; });
document.addEventListener("pointerdown", function () { keyboardNav = false; });

// 手机上每行只留一个「⋯」；一次只开一个菜单
function closeTaskMenus(except, restoreFocus) {
    for (const row of list.querySelectorAll("li.menu-open")) {
        if (row === except) continue;
        row.classList.remove("menu-open");
        const btn = row.querySelector(".task-more");
        if (btn) {
            btn.setAttribute("aria-expanded", "false");
            if (restoreFocus) btn.focus();
        }
    }
}

document.addEventListener("click", function (event) {
    if (!event.target.closest("#taskList li.menu-open")) closeTaskMenus(null);
});
document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") closeTaskMenus(null, true);
});

// 第一次拖动时，把"当前看到的顺序"固定成手动顺序，被过滤掉的排在后面
function freezeManualOrder() {
    const visible = visibleTasks("auto");
    const seen = new Set(visible.map(t => t.id));
    const hidden = tasks
        .filter(t => !seen.has(t.id))
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    let next = 0;
    visible.forEach(t => { t.order = next++; });
    hidden.forEach(t => { t.order = next++; });
}

// 拖动后重排：targetId 是落点任务，after 表示放在它后面
function reorderTask(draggedId, targetId, after) {
    if (readOnlyBlocked()) return;
    if (draggedId === targetId) return;

    const switched = sortMode !== "manual";
    const visible = visibleTasks();
    // 被拖任务不在当前视图（如筛选掉的已完成项）时，不插入也不切换手动排序
    if (!visible.some(t => t.id === draggedId)) return;
    const ids = visible.map(t => t.id).filter(id => id !== draggedId);
    const targetIndex = ids.indexOf(targetId);
    if (targetIndex === -1) return;

    // 只有真正重排成功才切换手动模式，避免无效拖拽留下半成品状态
    if (switched) {
        freezeManualOrder();
        sortMode = "manual";
    }

    ids.splice(after ? targetIndex + 1 : targetIndex, 0, draggedId);

    if (switched) {
        const seen = new Set(ids);
        let next = 0;
        ids.forEach(id => { byId(id).order = next++; });
        tasks.filter(t => !seen.has(t.id)).forEach(t => { t.order = next++; });
    } else {
        // 手动模式下用邻居的中间值，避免影响被过滤掉的任务
        const position = ids.indexOf(draggedId);
        const prev = position > 0 ? byId(ids[position - 1]) : null;
        const next = position < ids.length - 1 ? byId(ids[position + 1]) : null;
        const prevOrder = prev ? prev.order : null;
        const nextOrder = next ? next.order : null;

        let value;
        if (prevOrder !== null && nextOrder !== null) value = (prevOrder + nextOrder) / 2;
        else if (prevOrder !== null) value = prevOrder + 1;
        else if (nextOrder !== null) value = nextOrder - 1;
        else value = 0;

        byId(draggedId).order = value;
    }

    compactOrders();
    saveSortMode();
    updateSortSelect();
    saveTasks();
    render();

    if (switched) showToast("已切换为手动排序");
}

function moveTaskByKeyboard(taskId, direction) {
    const visible = visibleTasks();
    const index = visible.findIndex(t => t.id === taskId);
    if (index === -1) return;

    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= visible.length) return;

    const target = visible[targetIndex];
    const task = byId(taskId);
    reorderTask(taskId, target.id, direction > 0);

    const row = [...list.querySelectorAll("li")].find(li => li.dataset.id === taskId);
    const handle = row ? row.querySelector(".drag-handle") : null;
    if (handle) handle.focus();
    // 读屏播报移动后的新位置；先清空再填入，连续移动也能重新触发
    const announce = document.querySelector("#sortAnnounce");
    if (announce) {
        announce.textContent = "";
        requestAnimationFrame(() => {
            announce.textContent = `已将「${task.text}」移到第 ${targetIndex + 1} 位（共 ${visible.length} 项）`;
        });
    }
}

function moveTaskToFolder(taskId, folderId) {
    if (readOnlyBlocked()) return;
    const task = byId(taskId);
    // 目标列表可能刚被其他标签页删掉：统一回退到未分类，不留孤儿 folderId
    const targetFolderId = folderId && folders.some(f => f.id === folderId) ? folderId : "";
    if (!task || task.folderId === targetFolderId) return;

    // 移动后放到目标列表末尾：手动排序下也能保持顺序稳定
    task.folderId = targetFolderId;
    task.order = nextOrder();
    // 自动生成的任务被用户移动过，就视为用户自己的任务
    if (task.generatedFrom) task.autoGenerated = false;
    compactOrders();
    saveTasks();
    render();

    const name = targetFolderId === "" ? "未分类" : folderName(targetFolderId);
    showToast(`已移动到「${name}」`);
}

// 撤销：直接恢复操作前的完整状态，避免只补回任务导致顺序/筛选异常
function clearUndoState() {
    if (undoState && undoState.timer) clearTimeout(undoState.timer);
    undoState = null;
}

function offerUndo(snapshot, message, options) {
    // 若本次操作落盘时合并进了其他标签页的并发改动，旧快照已不再代表当前基线；
    // 回滚它会把对方刚写入的数据一并抹掉，改为只给普通确认提示（showToast 不带 action 会清掉撤销态）
    if (snapshot.version !== dataVersion) {
        showToast(message);
        return;
    }
    clearUndoState();

    const settings = options || {};
    const duration = typeof settings.duration === "number" ? settings.duration : 5000;
    const actionLabel = settings.actionLabel || "撤销";

    undoState = {
        snapshot: snapshot,
        remaining: duration,
        deadline: Date.now() + duration,
        timer: null,
    };

    showToast(message, actionLabel, function () {
        if (!undoState) return;
        // 撤销期间若快照升到了更高版本：不能拿旧快照回写，先撤回界面并提示只读
        if (isReadOnly()) {
            clearUndoState();
            tasks = [];
            folders = [];
            renderFolders();
            render();
            showToast("本地数据来自更新版本，当前只读，请升级后再编辑");
            return;
        }
        const saved = undoState.snapshot;
        clearUndoState();

        tasks = saved.tasks.map(t => ({ ...t }));
        folders = saved.folders.map(f => ({ ...f }));
        currentFolder = saved.currentFolder;
        currentFilter = saved.currentFilter;
        currentSmart = saved.currentSmart || "all";
        sortMode = saved.sortMode;
        priorityFilter.value = saved.priorityFilter;
        searchInput.value = saved.search;
        searchClear.hidden = searchInput.value.trim() === "";
        if (saved.searchOpen || searchInput.value.trim() !== "") {
            syncSearchState(true);
        } else {
            setSearchOpen(false);
        }

        clearTransientState();
        ensureValidCurrentFolder();
        updateSortSelect();
        saveAllState();
        renderFolders();
        render();
        hideToast();
    });

    undoState.timer = setTimeout(function () {
        clearUndoState();
        hideToast();
    }, duration);
}

function snapshotState() {
    return {
        version: dataVersion,
        tasks: tasks.map(t => ({ ...t })),
        folders: folders.map(f => ({ ...f })),
        currentFolder: currentFolder,
        currentFilter: currentFilter,
        currentSmart: currentSmart,
        sortMode: sortMode,
        priorityFilter: priorityFilter.value,
        search: searchInput.value,
        searchOpen: searchWrap.classList.contains("open"),
    };
}

function shorten(text) {
    return text.length > 14 ? text.slice(0, 14) + "…" : text;
}

function folderName(id) {
    if (id === "") return "";
    const folder = folders.find(f => f.id === id);
    return folder ? folder.name : "";
}

// 新建任务归属哪个文件夹：选中具体文件夹时放进去，否则放"未分类"
function activeFolderId() {
    return (currentFolder === "all" || currentFolder === "") ? "" : currentFolder;
}

function makeFolderSelect(selectedId) {
    const select = document.createElement("select");
    select.setAttribute("aria-label", "任务列表");

    const none = document.createElement("option");
    none.value = "";
    none.textContent = "未分类";
    select.appendChild(none);

    for (const folder of folders) {
        const option = document.createElement("option");
        option.value = folder.id;
        option.textContent = folder.name;
        select.appendChild(option);
    }

    select.value = folders.some(f => f.id === selectedId) ? selectedId : "";
    return select;
}

function folderLabel(value) {
    if (value === "all") return "全部任务";
    if (value === "") return "未分类";
    const folder = folders.find(f => f.id === value);
    return folder ? folder.name : "全部任务";
}

function updateFolderTitle() {
    folderTitle.textContent = folderLabel(currentFolder);
    listTitle.textContent = folderLabel(currentFolder);
}

function selectFolder(value, openTasks) {
    currentFolder = value;
    renderFolders();
    render();
    if (openTasks) setTab("tasks");
}

async function createFolder() {
    const name = await askText("新建任务列表", "", "输入名称");
    if (name === null) return;

    const trimmed = name.trim();
    if (trimmed === "") return;

    const folder = { id: newId(), name: trimmed.slice(0, 24) };
    folders.push(folder);
    currentFolder = folder.id;
    saveFolders();
    renderFolders();
    render();
    input.focus();
}

async function renameFolder(folder) {
    const name = await askText("重命名任务列表", folder.name, "输入新名称");
    if (name === null) return;

    const trimmed = name.trim();
    if (trimmed === "") return;

    folder.name = trimmed.slice(0, 24);
    saveFolders();
    renderFolders();
    render();
}

async function deleteFolder(folder) {
    const count = tasks.filter(t => t.folderId === folder.id).length;
    const message = count === 0
        ? `删除任务列表「${folder.name}」？`
        : `删除任务列表「${folder.name}」？其中 ${count} 项任务会移到未分类。`;
    const ok = await askConfirm("删除任务列表", message, "删除");
    if (!ok) return;

    const snapshot = snapshotState();
    for (const task of tasks) {
        if (task.folderId === folder.id) task.folderId = "";
    }
    folders = folders.filter(f => f.id !== folder.id);
    if (currentFolder === folder.id) currentFolder = "all";

    saveAllState();
    ensureValidCurrentFolder();
    renderFolders();
    render();
    offerUndo(snapshot, `已删除「${folder.name}」`);
}

function renderFolders() {
    folderChips.innerHTML = "";

    function makeRow(value, label, folder) {
        const row = document.createElement("div");
        row.className = "folder-row";
        if (currentFolder === value) row.classList.add("active");

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "folder-item";
        btn.dataset.folder = value;
        if (folder) btn.title = "双击重命名";
        if (value === "") btn.title = "没有归入任何任务列表的任务";

        const name = document.createElement("span");
        name.className = "folder-name";
        name.textContent = label;

        const count = document.createElement("span");
        count.className = "folder-count";
        count.dataset.folder = value;
        count.textContent = "0";

        btn.append(name, count);

        btn.addEventListener("click", function () {
            // 手机上点文件夹直接进入它的任务；桌面端只切换筛选
            selectFolder(value, window.matchMedia("(max-width: 820px)").matches);
        });
        if (folder) {
            btn.addEventListener("dblclick", function () {
                renameFolder(folder);
            });
        }

        // 任务可以拖到文件夹上完成归类（"全部"不是真实文件夹，跳过）
        if (value !== "all") {
            row.addEventListener("dragover", function (event) {
                if (!draggedTaskId) return;
                event.preventDefault();
                if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
                row.classList.add("drop-target");
            });
            row.addEventListener("dragleave", function (event) {
                if (!row.contains(event.relatedTarget)) {
                    row.classList.remove("drop-target");
                }
            });
            row.addEventListener("drop", function (event) {
                event.preventDefault();
                row.classList.remove("drop-target");
                if (!draggedTaskId) return;
                const id = draggedTaskId;
                draggedTaskId = null;
                moveTaskToFolder(id, value);
            });
        }

        row.appendChild(btn);

        if (folder) {
            const rename = document.createElement("button");
            rename.type = "button";
            rename.className = "folder-edit";
            rename.textContent = "✎";
            rename.title = `重命名「${folder.name}」`;
            rename.setAttribute("aria-label", `重命名任务列表 ${folder.name}`);
            rename.addEventListener("click", function (event) {
                event.stopPropagation();
                renameFolder(folder);
            });

            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "folder-delete";
            remove.textContent = "×";
            remove.title = `删除「${folder.name}」`;
            remove.setAttribute("aria-label", `删除任务列表 ${folder.name}`);
            remove.addEventListener("click", function (event) {
                event.stopPropagation();
                deleteFolder(folder);
            });

            row.append(rename, remove);
        }

        folderChips.appendChild(row);
    }

    makeRow("all", "全部任务", null);
    makeRow("", "未分类", null);

    // 「全部任务」和「未分类」是系统内置视图，和下面的自定义列表分开
    const sep = document.createElement("div");
    sep.className = "folder-sep";
    sep.setAttribute("aria-hidden", "true");
    folderChips.appendChild(sep);

    for (const folder of folders) {
        makeRow(folder.id, folder.name, folder);
    }

    const add = document.createElement("button");
    add.type = "button";
    add.className = "folder-item folder-new";
    add.textContent = "＋ 新建任务列表";
    add.addEventListener("click", createFolder);
    folderChips.appendChild(add);

    updateFolderTitle();
}

function updateFolderCounts() {
    // 单遍统计后按文件夹取值，避免每个列表都把全部任务扫一遍
    const byFolder = new Map();
    for (const task of tasks) {
        byFolder.set(task.folderId, (byFolder.get(task.folderId) || 0) + 1);
    }
    for (const el of folderChips.querySelectorAll(".folder-count")) {
        const value = el.dataset.folder;
        el.textContent = value === "all" ? tasks.length : (byFolder.get(value) || 0);
    }
}

function startEdit(task) {
    editingId = task.id;
    editDraft = {
        id: task.id,
        text: task.text,
        priority: task.priority,
        due: task.due,
        repeat: task.repeat,
        folderId: task.folderId,
        error: "",
        focusField: "text",
        selectionStart: task.text.length,
        selectionEnd: task.text.length,
    };
    render();
    const editInput = list.querySelector(".edit-text");
    if (editInput) {
        editInput.focus();
        editInput.setSelectionRange(editInput.value.length, editInput.value.length);
    }
}

// 行的展示指纹：决定这一行是否需要重建子节点。
// 大列表里切主题、筛选、搜索或改别的一项时，未变化的行直接复用，避免整表重排重绘。
function rowSignature(task) {
    const info = dueInfo(task);
    return JSON.stringify([
        task.text, task.done, task.priority, task.due, task.repeat,
        task.folderId, currentFolder, folderName(task.folderId),
        info ? info.text : "", info ? info.cls : "",
    ]);
}

function renderTaskRow(task, existingLi) {
    const li = existingLi || document.createElement("li");
    li.className = task.done ? "done" : "";
    li.draggable = true;
    li.dataset.id = task.id;
    // 事件监听绑定一次，但始终通过 li._task 读当前任务对象，避免复用行时抓到旧对象
    li._task = task;
    li.replaceChildren();

    // 行节点按 id 复用，拖拽监听只在首次创建时绑定，避免重复叠加
    if (!li.dataset.bound) {
    li.dataset.bound = "1";

    li.addEventListener("dragstart", function (event) {
        draggedTaskId = li._task.id;
        li.classList.add("dragging");
        if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "move";
            // Firefox 需要设置数据才会触发拖动
            event.dataTransfer.setData("text/plain", li._task.id);
        }
    });

    li.addEventListener("dragend", function () {
        draggedTaskId = null;
        li.classList.remove("dragging");
        clearDropMarks();
    });

    li.addEventListener("dragover", function (event) {
        if (!draggedTaskId || draggedTaskId === li._task.id) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";

        const rect = li.getBoundingClientRect();
        const after = event.clientY > rect.top + rect.height / 2;
        clearDropMarks();
        li.classList.add(after ? "drop-after" : "drop-before");
    });

    li.addEventListener("dragleave", function (event) {
        // 指针移到子元素上也会触发 dragleave，这里只看是否真的离开这一行
        if (!li.contains(event.relatedTarget)) {
            li.classList.remove("drop-before", "drop-after");
        }
    });

    li.addEventListener("drop", function (event) {
        if (!draggedTaskId || draggedTaskId === li._task.id) return;
        event.preventDefault();

        const rect = li.getBoundingClientRect();
        const after = event.clientY > rect.top + rect.height / 2;
        const id = draggedTaskId;
        draggedTaskId = null;
        clearDropMarks();

        reorderTask(id, li._task.id, after);
    });
    }

    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "drag-handle";
    handle.textContent = "⠿";
    handle.dataset.focus = "drag";
    handle.title = "按住拖动排序；键盘聚焦后用上下方向键移动";
    handle.setAttribute("aria-label", `调整「${task.text}」的顺序`);
    handle.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown");
    handle.setAttribute("aria-describedby", "dragKeyboardHint");
    handle.addEventListener("keydown", function (event) {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        moveTaskByKeyboard(li._task.id, event.key === "ArrowUp" ? -1 : 1);
    });

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = task.done;
    checkbox.dataset.focus = "check";
    checkbox.setAttribute("aria-label", `完成：${task.text}`);
    checkbox.addEventListener("change", function () {
        setDone(li._task, checkbox.checked);
    });

    // label 扩大可点击范围，但不改变复选框的视觉大小
    const checkWrap = document.createElement("label");
    checkWrap.className = "check-wrap";
    checkWrap.appendChild(checkbox);

    const main = document.createElement("div");
    main.className = "task-main";

    const text = document.createElement("span");
    text.className = "text";
    text.textContent = task.text;
    text.title = "双击编辑";
    text.addEventListener("dblclick", function () {
        startEdit(li._task);
    });

    const meta = document.createElement("div");
    meta.className = "task-meta";

    // "中"是默认优先级，不显示，减少每行的视觉噪音
    if (task.priority !== "medium") {
        const tag = document.createElement("span");
        tag.className = "priority " + task.priority;
        tag.textContent = PRIORITY_LABEL[task.priority] || "中";
        meta.appendChild(tag);
    }

    const info = dueInfo(task);
    if (info) {
        const due = document.createElement("span");
        due.className = "due-chip " + info.cls;
        due.textContent = info.text;
        meta.appendChild(due);
    }

    if (task.repeat !== "none") {
        const rep = document.createElement("span");
        rep.className = "repeat-chip";
        rep.textContent = "↻ " + REPEAT_LABEL[task.repeat];
        rep.title = "完成后自动生成下一次";
        meta.appendChild(rep);
    }

    // 只有在「全部任务」里才显示文件夹标签，进入具体列表后就是重复信息
    const fname = folderName(task.folderId);
    if (fname !== "" && currentFolder === "all") {
        const folderTag = document.createElement("span");
        folderTag.className = "folder-tag";
        folderTag.textContent = fname;
        meta.appendChild(folderTag);
    }

    main.append(text);
    if (meta.children.length > 0) main.append(meta);

    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "task-action";
    edit.textContent = "编辑";
    edit.addEventListener("click", function () {
        startEdit(li._task);
    });

    const del = document.createElement("button");
    del.type = "button";
    del.className = "task-action delete";
    del.textContent = "删除";
    del.addEventListener("click", function () {
        deleteTask(li._task);
    });

    // 手机端收进「⋯」：排序、编辑、删除都在这里
    const more = document.createElement("button");
    more.type = "button";
    more.className = "task-action task-more";
    more.textContent = "⋯";
    more.title = "更多操作";
    more.setAttribute("aria-label", `更多操作：${task.text}`);
    more.setAttribute("aria-haspopup", "true");
    more.setAttribute("aria-expanded", "false");

    const menu = document.createElement("div");
    menu.className = "task-menu";
    menu.setAttribute("role", "menu");

    const menuUp = document.createElement("button");
    menuUp.type = "button";
    menuUp.className = "task-menu-item";
    menuUp.setAttribute("role", "menuitem");
    menuUp.textContent = "上移";
    menuUp.addEventListener("click", function () {
        moveTaskByKeyboard(li._task.id, -1);
    });

    const menuDown = document.createElement("button");
    menuDown.type = "button";
    menuDown.className = "task-menu-item";
    menuDown.setAttribute("role", "menuitem");
    menuDown.textContent = "下移";
    menuDown.addEventListener("click", function () {
        moveTaskByKeyboard(li._task.id, 1);
    });

    const menuEdit = document.createElement("button");
    menuEdit.type = "button";
    menuEdit.className = "task-menu-item";
    menuEdit.setAttribute("role", "menuitem");
    menuEdit.textContent = "编辑";
    menuEdit.addEventListener("click", function () {
        startEdit(li._task);
    });

    const menuDelete = document.createElement("button");
    menuDelete.type = "button";
    menuDelete.className = "task-menu-item delete";
    menuDelete.setAttribute("role", "menuitem");
    menuDelete.textContent = "删除";
    menuDelete.addEventListener("click", function () {
        deleteTask(li._task);
    });

    menu.append(menuUp, menuDown, menuEdit, menuDelete);

    more.addEventListener("click", function (event) {
        event.stopPropagation();
        const willOpen = !li.classList.contains("menu-open");
        closeTaskMenus(li);
        li.classList.toggle("menu-open", willOpen);
        more.setAttribute("aria-expanded", String(willOpen));
        if (keyboardNav) {
            if (willOpen) {
                const first = menu.querySelector(".task-menu-item");
                if (first) first.focus();
            } else {
                more.focus();
            }
        }
    });

    menu.addEventListener("keydown", function (event) {
        const items = [...menu.querySelectorAll(".task-menu-item")];
        const index = items.indexOf(document.activeElement);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const delta = event.key === "ArrowDown" ? 1 : -1;
            const next = items[(index + delta + items.length) % items.length];
            if (next) next.focus();
        } else if (event.key === "Home" || event.key === "End") {
            event.preventDefault();
            const target = event.key === "Home" ? items[0] : items[items.length - 1];
            if (target) target.focus();
        } else if (event.key === "Tab") {
            closeTaskMenus(null);
        }
    });

    li.append(handle, checkWrap, main, edit, del, more, menu);
    li.dataset.sig = rowSignature(task);
    return li;
}

function renderEditRow(task, existingLi) {
    const li = existingLi || document.createElement("li");
    li.className = "editing";
    li.dataset.id = task.id;
    li.dataset.sig = "";
    li.replaceChildren();

    // 重绘时优先用草稿，避免切换筛选/搜索把用户正在输入的内容清掉
    const draft = editDraft && editDraft.id === task.id
        ? editDraft
        : {
            id: task.id,
            text: task.text,
            priority: task.priority,
            due: task.due,
            repeat: task.repeat,
            folderId: task.folderId,
            error: "",
            focusField: "text",
        };

    const form = document.createElement("div");
    form.className = "edit-form";

    const editError = document.createElement("div");
    editError.className = "edit-error";
    editError.id = "editError";
    editError.setAttribute("role", "alert");
    editError.textContent = draft.error || "";
    editError.hidden = !draft.error;

    const editText = document.createElement("input");
    editText.className = "edit-text";
    editText.dataset.editField = "text";
    editText.value = draft.text;
    editText.maxLength = MAX_TEXT_LENGTH;
    editText.setAttribute("aria-label", "编辑任务内容");
    editText.setAttribute("aria-invalid", draft.error ? "true" : "false");
    if (draft.error) editText.setAttribute("aria-describedby", "editError");

    const editPriority = document.createElement("select");
    editPriority.dataset.editField = "priority";
    editPriority.setAttribute("aria-label", "编辑优先级");
    for (const [value, label] of Object.entries(PRIORITY_LABEL)) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        editPriority.appendChild(option);
    }
    editPriority.value = draft.priority;

    const editDue = document.createElement("input");
    editDue.dataset.editField = "due";
    editDue.type = "date";
    editDue.value = draft.due;
    editDue.setAttribute("aria-label", "编辑截止日期（可选）");

    const editRepeat = document.createElement("select");
    editRepeat.dataset.editField = "repeat";
    editRepeat.setAttribute("aria-label", "编辑重复");
    for (const [value, label] of Object.entries(REPEAT_LABEL)) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value === "none" ? "不重复" : label;
        editRepeat.appendChild(option);
    }
    editRepeat.value = draft.repeat;

    const editFolder = makeFolderSelect(draft.folderId);
    editFolder.dataset.editField = "folder";

    // 四个字段一改动就写回草稿，下一次重绘才能恢复
    function syncDraft() {
        if (!editDraft || editDraft.id !== task.id) return;
        editDraft.text = editText.value;
        editDraft.priority = editPriority.value;
        editDraft.due = editDue.value;
        editDraft.repeat = editRepeat.value;
        editDraft.folderId = editFolder.value;
    }
    editText.addEventListener("input", function () {
        syncDraft();
        if (editDraft && editDraft.id === task.id) editDraft.error = "";
        editError.hidden = true;
        editError.textContent = "";
        editText.setAttribute("aria-invalid", "false");
        editText.removeAttribute("aria-describedby");
    });
    editPriority.addEventListener("change", syncDraft);
    editDue.addEventListener("input", syncDraft);
    editDue.addEventListener("change", syncDraft);
    editRepeat.addEventListener("change", syncDraft);
    editFolder.addEventListener("change", syncDraft);

    const save = document.createElement("button");
    save.type = "button";
    save.dataset.editField = "save";
    save.className = "btn-small";
    save.textContent = "保存";

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.dataset.editField = "cancel";
    cancel.className = "btn-secondary btn-small";
    cancel.textContent = "取消";

    function finish(saveChanges) {
        if (saveChanges) {
            const text = editText.value.trim().slice(0, MAX_TEXT_LENGTH);
            if (text === "") {
                if (editDraft && editDraft.id === task.id) {
                    editDraft.error = "任务内容不能为空";
                    editDraft.focusField = "text";
                }
                editError.textContent = "任务内容不能为空";
                editError.hidden = false;
                editText.setAttribute("aria-invalid", "true");
                editText.setAttribute("aria-describedby", "editError");
                editText.focus();
                return;
            }

            const previousText = task.text;
            const previousPriority = task.priority;
            const previousDue = task.due;
            const previousRepeat = task.repeat;
            const previousFolder = task.folderId;

            task.text = text;
            task.priority = editPriority.value;
            task.repeat = editRepeat.value;
            task.folderId = editFolder.value;

            if (DATE_PATTERN.test(editDue.value) && isValidDateString(editDue.value)) {
                task.due = editDue.value;
            } else {
                // 设了重复却没有日期时，用今天作为起点
                task.due = task.repeat !== "none" ? todayString() : "";
            }

            // 月度重复：用户改了日期或重复时，按新日期重设锚点
            if (task.repeat === "monthly") {
                if (task.due !== previousDue ||
                    task.repeat !== previousRepeat ||
                    !Number.isFinite(task.anchorDay)) {
                    task.anchorDay = parseDateString(task.due).getDate();
                }
            } else {
                task.anchorDay = null;
            }

            // 自动生成的下一次被用户改过，就不再算自动生成
            const changed = task.text !== previousText ||
                task.priority !== previousPriority ||
                task.due !== previousDue ||
                task.repeat !== previousRepeat ||
                task.folderId !== previousFolder;
            if (changed && task.generatedFrom) task.autoGenerated = false;

            saveTasks();
        }
        editingId = null;
        editDraft = null;
        render();

        // 保存/取消后把焦点还给这一行，键盘操作不会掉回页面开头
        const row = [...list.querySelectorAll("li[data-id]")]
            .find(li => li.dataset.id === task.id);
        const target = row && (row.querySelector(".task-action") ||
            row.querySelector(".check-wrap input"));
        if (target && typeof target.focus === "function") target.focus();
    }

    save.addEventListener("click", function () {
        finish(true);
    });
    cancel.addEventListener("click", function () {
        finish(false);
    });
    form.addEventListener("keydown", function (event) {
        if (isComposing(event)) return;
        if (event.key === "Escape") {
            event.preventDefault();
            finish(false);
        } else if (event.key === "Enter" && event.target === editText) {
            event.preventDefault();
            finish(true);
        }
    });

    form.append(editError, editText, editPriority, editDue, editRepeat, editFolder, save, cancel);
    li.appendChild(form);
    return li;
}

function matchesCurrentScope(task) {
    if (currentFolder === "" && task.folderId !== "") return false;
    if (currentFolder !== "all" && currentFolder !== "" && task.folderId !== currentFolder) return false;
    if (priorityFilter.value !== "all" && task.priority !== priorityFilter.value) return false;
    const query = searchInput.value.trim().toLowerCase();
    if (query !== "" && !task.text.toLowerCase().includes(query)) return false;
    return true;
}

function hasActiveFilters() {
    return currentFolder !== "all" || priorityFilter.value !== "all" ||
        currentFilter !== "all" || currentSmart !== "all" ||
        searchInput.value.trim() !== "";
}

function updateFilterCounts() {
    // 状态计数跟随当前文件夹/优先级/搜索范围，避免“当前列表只有 1 项”却显示全局数字
    const scoped = tasks.filter(matchesCurrentScope);
    const counts = {
        all: scoped.length,
        active: scoped.filter(t => !t.done).length,
        done: scoped.filter(t => t.done).length,
    };
    for (const span of document.querySelectorAll("[data-count]")) {
        span.textContent = counts[span.dataset.count];
    }

    // 智能视图计数沿用同一范围，但不受状态筛选影响
    const today = todayString();
    const smartCounts = { today: 0, week: 0, overdue: 0 };
    for (const task of scoped) {
        for (const view of Object.keys(smartCounts)) {
            if (window.TodoLogic.smartViewMatch(task, view, today)) smartCounts[view]++;
        }
    }
    for (const span of document.querySelectorAll("[data-smart-count]")) {
        span.textContent = smartCounts[span.dataset.smartCount];
    }
}

function syncFilterButtons() {
    for (const btn of filterBtns) {
        const active = currentSmart === "all" && btn.dataset.filter === currentFilter;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    for (const btn of smartBtns) {
        const active = btn.dataset.smart === currentSmart;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
}

function resetFilters() {
    currentFilter = "all";
    currentSmart = "all";
    currentFolder = "all";
    priorityFilter.value = "all";
    searchInput.value = "";
    searchClear.hidden = true;
    renderFolders();
    setSearchOpen(false);
}

// 提示区文案集中生成：渲染与网络状态变化共用，保证统计与离线提示同步
function hintText() {
    if (isReadOnly()) return "本地数据来自更新版本，当前只读，不会覆写它；请升级后再编辑。";
    const remaining = tasks.filter(t => !t.done).length;
    const done = tasks.length - remaining;
    const overdue = tasks.filter(
        t => !t.done && t.due !== "" && t.due < todayString()
    ).length;

    let text = tasks.length === 0
        ? "支持截止日期、重复、任务列表和搜索"
        : `未完成 ${remaining} · 已完成 ${done}`;
    if (tasks.length > 0) {
        text += ` · 本周完成 ${window.TodoLogic.completedInWeek(tasks, todayString())}`;
    }
    if (overdue > 0) text += ` · 逾期 ${overdue}`;
    if (!window.VibeStore.available) {
        text += " · 浏览器存储不可用，改动不会保存";
    }
    if (navigator.onLine === false) {
        text += " · 离线中，仍可正常编辑";
    }
    return text;
}

// 设置弹窗的数据说明：始终反映当前任务与列表数量，并明确本地存储边界
window.TodoDataSummary = function () {
    let text = `共 ${tasks.length} 项任务 · ${folders.length} 个任务列表 · 仅保存在此浏览器，导出 JSON 可备份`;
    let warning = false;
    if (isReadOnly()) {
        text = `共 ${tasks.length} 项任务（来自更新版本，当前只读，请升级后再编辑）`;
        warning = true;
    } else if (!window.VibeStore.available) {
        text += " · 浏览器存储不可用，改动不会保存";
        warning = true;
    }
    return { text: text, warning: warning };
};

// 数据指纹只取业务字段并固定顺序：addTask / makeNextOccurrence 的内存字面量与
// loadTasks 经 normalizeTask 读出的对象在键顺序、缺省字段（generatedFrom 等）上不同，
// 直接 JSON.stringify 会把同一份数据误判成「数据变了」而误清撤销、误报同步。
function dataFingerprint(taskList, folderList, mode) {
    return JSON.stringify([
        taskList.map(t => [
            t.id, t.text, t.done === true, t.priority, t.due, t.repeat,
            t.seriesId, t.folderId, Number.isFinite(t.order) ? t.order : null,
            t.generatedFrom == null ? null : t.generatedFrom,
            t.autoGenerated === true,
            t.anchorDay == null ? null : t.anchorDay,
            t.createdAt == null ? null : t.createdAt,
            t.completedAt == null ? null : t.completedAt,
        ]),
        folderList.map(f => [f.id, f.name]),
        mode,
    ]);
}

function render() {
    // 记录本页实际呈现的数据指纹与日历日，跨标签页同步和跨午夜刷新时用来判断是否要重绘
    lastRenderedData = dataFingerprint(tasks, folders, sortMode);
    lastRenderedDay = todayString();
    const active = document.activeElement;
    const activeInList = active && list.contains(active);
    const wasEditing = editingId !== null && activeInList && Boolean(active.closest("li.editing"));

    // 重建编辑行 DOM 之前先记住具体哪个控件有焦点、文字光标选区在哪，重绘后原样放回
    let editFocusField = null;
    if (wasEditing && editDraft && editDraft.id === editingId) {
        const editRow = active.closest("li.editing");
        if (editRow && editRow.dataset.id === editingId && active.dataset && active.dataset.editField) {
            editFocusField = active.dataset.editField;
            editDraft.focusField = editFocusField;
            if (editFocusField === "text" && typeof active.selectionStart === "number") {
                editDraft.selectionStart = active.selectionStart;
                editDraft.selectionEnd = active.selectionEnd;
            }
        }
    }
    const restoreFocus = (!wasEditing && activeInList)
        ? (() => {
            const row = active.closest("li[data-id]");
            if (!row) return null;
            const field = active.dataset.focus || "";
            return { id: row.dataset.id, field };
        })()
        : null;

    const activeFolder = folders.find(f => f.id === currentFolder);
    input.placeholder = activeFolder
        ? `在「${activeFolder.name}」里添加任务…`
        : "添加任务";

    const shown = visibleTasks();
    const shownIds = new Set(shown.map(t => t.id));

    // 只删掉不再显示的行；留下来的行按 id 复用，避免整表重建
    for (const row of [...list.children]) {
        if (!row.dataset.id || !shownIds.has(row.dataset.id)) {
            if (!row.dataset.empty || shown.length > 0) row.remove();
            continue;
        }
        if (row.classList.contains("editing") !== (row.dataset.id === editingId)) {
            row.remove();
            continue;
        }
        row.classList.remove("done-start");
        for (const label of row.querySelectorAll(".done-label")) label.remove();
    }

    // 先建索引，避免每个任务都线性扫描整个列表（O(n²)）
    const rowById = new Map(
        [...list.children]
            .filter(row => row.dataset.id)
            .map(row => [row.dataset.id, row])
    );

    let nextIndex = 0;
    for (const task of shown) {
        const existing = rowById.get(task.id);
        const sig = rowSignature(task);
        let row;
        if (task.id === editingId) {
            row = renderEditRow(task, existing);
        } else if (existing && existing.dataset.sig === sig) {
            // 内容没变：只同步当前任务对象、done 与瞬时样式，保留行内 DOM 与事件监听
            existing._task = task;
            existing.className = task.done ? "done" : "";
            row = existing;
        } else {
            row = renderTaskRow(task, existing);
        }
        if (list.children[nextIndex] !== row) {
            list.insertBefore(row, list.children[nextIndex] || null);
        }
        nextIndex++;
    }

    if (shown.length === 0) {
        let empty = [...list.children].find(row => row.dataset.empty === "1");
        if (!empty) {
            empty = document.createElement("li");
            empty.dataset.empty = "1";
            list.appendChild(empty);
        }
        empty.className = "empty";
        empty.replaceChildren();

        if (tasks.length === 0) {
            empty.textContent = "还没有任务，添加一个吧";
        } else {
            const msg = document.createElement("span");
            msg.textContent = "没有符合当前条件的任务";

            const reset = document.createElement("button");
            reset.type = "button";
            reset.className = "btn-secondary btn-small";
            reset.textContent = "清除筛选";
            reset.addEventListener("click", resetFilters);

            empty.append(msg, reset);
        }

        list.appendChild(empty);
    }

    const firstDone = list.querySelector("li.done");
    if (firstDone) {
        firstDone.classList.add("done-start");
        const doneLabel = document.createElement("span");
        doneLabel.className = "done-label";
        doneLabel.textContent = "已完成";
        firstDone.appendChild(doneLabel);
    }

    resetFiltersBtn.hidden = !hasActiveFilters();
    updateFilterCounts();
    syncFilterButtons();
    updateFolderCounts();
    updateFolderTitle();
    listCount.textContent = `共 ${shown.length} 项`;

    hint.textContent = hintText();
    if (window.TodoUI) window.TodoUI.refreshSettingsSummary();

    if (wasEditing) {
        const field = editFocusField || (editDraft && editDraft.focusField) || "text";
        const target = list.querySelector(`li.editing [data-edit-field="${CSS.escape(field)}"]`);
        if (target) {
            if (document.activeElement !== target) target.focus();
            if (field === "text" && typeof target.setSelectionRange === "function") {
                const len = target.value.length;
                const rawStart = editDraft && typeof editDraft.selectionStart === "number"
                    ? editDraft.selectionStart : len;
                const rawEnd = editDraft && typeof editDraft.selectionEnd === "number"
                    ? editDraft.selectionEnd : rawStart;
                const start = Math.min(rawStart, len);
                const end = Math.min(rawEnd, len);
                try { target.setSelectionRange(start, end); } catch (e) {}
            }
        }
    } else if (restoreFocus) {
        const row = [...list.querySelectorAll("li[data-id]")].find(li => li.dataset.id === restoreFocus.id);
        if (row) {
            const target =
                (restoreFocus.field && row.querySelector(`[data-focus="${CSS.escape(restoreFocus.field)}"]`)) ||
                row.querySelector(".drag-handle") ||
                row.querySelector(".check-wrap input") ||
                row.querySelector("button");
            if (target && typeof target.focus === "function") target.focus();
        }
    }
}

function addTask() {
    const text = input.value.trim().slice(0, MAX_TEXT_LENGTH);
    if (text === "") {
        input.focus();
        return;
    }

    const id = newId();
    const repeat = repeatSelect.value;
    let due = DATE_PATTERN.test(dueInput.value) && isValidDateString(dueInput.value) ? dueInput.value : "";
    // 设了重复却没有日期时，用今天作为起点
    if (repeat !== "none" && due === "") due = todayString();

    tasks.push({
        id: id,
        text: text,
        done: false,
        priority: prioritySelect.value,
        due: due,
        repeat: repeat,
        // 月度任务记住起点的"日"，跨过 2 月也不会漂移
        anchorDay: repeat === "monthly" ? parseDateString(due).getDate() : null,
        seriesId: id,
        folderId: activeFolderId(),
        order: nextOrder(),
        createdAt: new Date().toISOString(),
        completedAt: null,
    });
    input.value = "";
    dueInput.value = "";
    prioritySelect.value = "medium";
    repeatSelect.value = "none";
    saveTasks();
    render();
    input.focus();
}

function deleteTask(task) {
    const snapshot = snapshotState();
    tasks = tasks.filter(t => t.id !== task.id);
    saveTasks();
    render();
    offerUndo(snapshot, `已删除「${shorten(task.text)}」`);
}

// 回车提交；没有单独的添加按钮，保持添加区简洁
// （input 的 keydown 监听在下方统一绑定）

// 手机上把优先级/日期/重复收进"选项"，让底部添加区保持一行
function syncAddPanelHeight() {
    const rect = addPanel.getBoundingClientRect();
    const desktop = window.matchMedia("(min-width: 821px)").matches;
    let offset = 0;

    if (rect.height > 0) {
        if (desktop) {
            // 桌面一屏布局：提示条停在添加区上方，不挡输入框
            offset = Math.max(0, Math.round(window.innerHeight - rect.top));
        } else if (rect.top < window.innerHeight) {
            // 手机：添加区在视口里时，提示条始终停在它上方
            offset = Math.max(0, Math.round(window.innerHeight - rect.top));
        }
    }

    document.documentElement.style.setProperty("--add-panel-h", offset + "px");
}

function setAddOptionsOpen(open) {
    addOptionsBtn.setAttribute("aria-expanded", String(open));
    addPanel.classList.toggle("options-open", open);
    syncAddPanelHeight();
}

addOptionsBtn.addEventListener("click", function () {
    setAddOptionsOpen(addOptionsBtn.getAttribute("aria-expanded") !== "true");
});

if (window.ResizeObserver) {
    new ResizeObserver(syncAddPanelHeight).observe(addPanel);
}
window.addEventListener("resize", syncAddPanelHeight);
syncAddPanelHeight();

input.addEventListener("keydown", function (event) {
    if (event.key === "Enter" && !isComposing(event)) addTask();
});

for (const btn of filterBtns) {
    btn.addEventListener("click", function () {
        currentSmart = "all";
        currentFilter = btn.dataset.filter;
        render();
    });
}

for (const btn of smartBtns) {
    btn.addEventListener("click", function () {
        // 再点一次当前视图就回到全部，和状态筛选保持一致的简单心智模型
        currentSmart = currentSmart === btn.dataset.smart ? "all" : btn.dataset.smart;
        currentFilter = "all";
        render();
    });
}

sortModeSelect.addEventListener("change", function () {
    if (readOnlyBlocked()) return;
    sortMode = sortModeSelect.value === "manual" ? "manual" : "auto";
    saveSortMode();
    if (sortMode === "manual") {
        // 第一次切到手动时，先固定当前看到的顺序，并立刻落盘
        // 否则 sortMode 持久化了、order 没持久化，刷新后会回退到旧顺序
        freezeManualOrder();
        saveTasks();
    }
    updateSortSelect();
    render();
});

// 搜索输入防抖：连续打字时只保留最后一次，停手 250ms 后再重绘列表。
// 输入框和清除按钮仍然立刻更新，避免让人觉得"按键没反应"。
function cancelSearchRender() {
    if (searchTimer !== null) {
        clearTimeout(searchTimer);
        searchTimer = null;
    }
}

function scheduleSearchRender() {
    cancelSearchRender();
    searchTimer = setTimeout(function () {
        searchTimer = null;
        render();
    }, 250);
}

// 搜索框收缩在图标后面；打开时展开并聚焦
function syncSearchState(open) {
    searchWrap.classList.toggle("open", open);
    searchToggle.setAttribute("aria-expanded", open ? "true" : "false");
    searchToggle.classList.toggle("active", open);
    searchInput.tabIndex = open ? 0 : -1;
    searchInput.inert = !open;
    searchClear.inert = !open;
}

function setSearchOpen(open) {
    cancelSearchRender();
    syncSearchState(open);

    if (open) {
        searchInput.focus();
        searchInput.setSelectionRange(searchInput.value.length, searchInput.value.length);
    } else {
        // 收起即清空，避免列表被藏在背后的关键词过滤
        searchInput.value = "";
        searchClear.hidden = true;
        searchInput.blur();
    }
    render();
}

searchToggle.addEventListener("click", function () {
    setSearchOpen(!searchWrap.classList.contains("open"));
});

searchInput.addEventListener("input", function () {
    // 纯空格不算有效关键词，清空按钮和「清除筛选」保持一致
    searchClear.hidden = searchInput.value.trim() === "";
    scheduleSearchRender();
});

searchInput.addEventListener("keydown", function (event) {
    if (event.key === "Escape") {
        setSearchOpen(false);
        return;
    }
    // 手机搜索键 / 桌面回车立即应用，不必再等 250ms 防抖
    if (event.key === "Enter" && !isComposing(event)) {
        cancelSearchRender();
        render();
    }
});

searchClear.addEventListener("click", function () {
    cancelSearchRender();
    searchInput.value = "";
    searchClear.hidden = true;
    searchInput.focus();
    render();
});

// 不在输入框里时，按 / 直接唤出搜索
resetFiltersBtn.addEventListener("click", resetFilters);

document.addEventListener("keydown", function (event) {
    if (event.key !== "/") return;
    // 弹窗打开时不要把焦点抢到背后的搜索框；带修饰键的斜杠也不是搜索快捷键
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (!document.querySelector("#modal").hidden) return;
    const el = document.activeElement;
    const tag = el ? el.tagName : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (el && el.isContentEditable)) return;
    event.preventDefault();
    setSearchOpen(true);
});

// 非输入控件、弹窗关闭且非输入法组词时，Cmd/Ctrl+Z 触发底部撤销；输入框内保留原生文字撤销
document.addEventListener("keydown", function (event) {
    if (event.key !== "z" && event.key !== "Z") return;
    if ((!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey) return;
    if (isComposing(event)) return;
    const modalEl = document.querySelector("#modal");
    if (modalEl && !modalEl.hidden) return;
    const el = document.activeElement;
    const tag = el ? el.tagName : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (el && el.isContentEditable)) return;
    if (!undoState || !toastAction || toastAction.hidden || typeof toastAction.onclick !== "function") return;
    event.preventDefault();
    toastAction.click();
});

priorityFilter.addEventListener("change", render);

clearBtn.addEventListener("click", async function () {
    const doneTasks = tasks.filter(t => t.done);
    if (doneTasks.length === 0) return;

    // 用完成时间分出「本周完成」与「更早完成」；无完成时间的老任务归入更早
    const bounds = window.TodoLogic.weekBounds(todayString());
    const isThisWeek = task => {
        const day = window.TodoLogic.localDateOfTimestamp(task.completedAt);
        return day !== null && day >= bounds.monday && day <= bounds.sunday;
    };
    const thisWeek = doneTasks.filter(isThisWeek);
    const older = doneTasks.filter(task => !isThisWeek(task));

    let removal = doneTasks;
    if (older.length > 0 && thisWeek.length > 0) {
        const choice = await askChoice(
            "清除已完成",
            `本周完成 ${thisWeek.length} 项，更早完成 ${older.length} 项（含无完成时间的老任务）。要清除哪些？`,
            [
                {
                    name: "仅清除更早完成的",
                    desc: `清除 ${older.length} 项，保留本周完成的 ${thisWeek.length} 项`,
                    value: "old",
                },
                {
                    name: "清除全部已完成",
                    desc: `共 ${doneTasks.length} 项，包含本周完成的 ${thisWeek.length} 项`,
                    value: "all",
                },
            ],
            "清除",
            "old",
            "清除范围",
        );
        if (!choice) return;
        removal = choice === "all" ? doneTasks : older;
    }

    const removeIds = new Set(removal.map(task => task.id));
    const snapshot = snapshotState();
    tasks = tasks.filter(task => !removeIds.has(task.id));
    saveTasks();
    render();
    offerUndo(snapshot, `已清除 ${removal.length} 项已完成任务`);
});

async function exportTasks() {
    if (tasks.length === 0) {
        await showAlert("没有可导出的任务", "先添加一个任务，再导出。");
        return;
    }

    // 连同任务列表一起导出，换台电脑导入后归属不会丢
    const payload = { format: "vibe-todo", version: 2, folders: folders, tasks: tasks };
    let url = null;
    try {
        const json = JSON.stringify(payload, null, 2);
        const blob = new Blob([json], { type: "application/json" });
        url = URL.createObjectURL(blob);

        const a = document.createElement("a");
        a.href = url;
        a.download = `我的任务-${todayString()}.json`;
        // Safari 需要链接在文档里才会触发下载
        document.body.append(a);
        a.click();
        a.remove();
    } catch (error) {
        await showAlert("导出失败", "暂时无法生成备份文件，请稍后重试。");
    } finally {
        if (url) {
            // 立刻回收会让部分浏览器来不及开始下载
            setTimeout(function () {
                URL.revokeObjectURL(url);
            }, 1000);
        }
    }
}

exportBtn.addEventListener("click", exportTasks);

// 只给 items 里的任务改名；occupiedIds 是已经存在的 id，不参与重写引用。
// 改名时同步修正自引用，避免重复导入时被误认成同一个重复系列。
function ensureUniqueIds(items, occupiedIds) {
    const seen = new Set(occupiedIds || []);
    const originalIds = new Map();
    const renames = new Map();

    for (const task of items) {
        const originalId = task.id;
        originalIds.set(task, originalId);
        if (seen.has(originalId)) {
            task.id = newId();
            if (!renames.has(originalId)) renames.set(originalId, task.id);
        }
        seen.add(task.id);
    }

    for (const task of items) {
        const originalId = originalIds.get(task);
        if (task.id !== originalId) {
            if (task.seriesId === originalId) task.seriesId = task.id;
            if (task.generatedFrom === originalId) task.generatedFrom = task.id;
        }
        // 自己的旧 id 是“自引用”，保留原任务时不能把它改成重复副本的新 id
        if (task.seriesId && task.seriesId !== originalId && renames.has(task.seriesId)) {
            task.seriesId = renames.get(task.seriesId);
        }
        if (task.generatedFrom && task.generatedFrom !== originalId &&
            renames.has(task.generatedFrom)) {
            task.generatedFrom = renames.get(task.generatedFrom);
        }
    }
    return items;
}

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

function importTasks(file) {
    if (isReadOnly()) {
        showAlert("当前只读", "本地数据来自更新版本，请升级后再导入任务。");
        return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
        showAlert("文件太大", "导入文件不能超过 5MB，请换一个小一点的 JSON 文件。");
        return;
    }

    const reader = new FileReader();

    reader.onload = async function () {
        try {
            let data;
            try {
                // 兼容带 UTF-8 BOM（含 BOM 前有空白的拼接导出）的 JSON 文件
                data = JSON.parse(String(reader.result).replace(/^\s*\uFEFF/, ""));
            } catch (error) {
                throw new Error("文件不是有效的 JSON 格式，请检查内容后重新选择。");
            }

            let rawTasks;
            let rawFolders = [];
            // 只有文件明确带 folders 数组（哪怕空数组）时，替换模式才连任务列表一起替换；
            // 早期纯任务数组或仅含 tasks 的文件没有列表信息，替换时保留当前列表
            let hasFoldersField = false;
            if (Array.isArray(data)) {
                // 兼容早期只导出任务数组的格式
                rawTasks = data;
            } else if (data && Array.isArray(data.tasks)) {
                rawTasks = data.tasks;
                if (Array.isArray(data.folders)) {
                    rawFolders = data.folders;
                    hasFoldersField = true;
                }
            } else {
                throw new Error("文件里不是任务列表");
            }

            // 先在副本里合并任务列表，取消导入时不动现有数据；同 id 列表只保留第一个
            const incomingFolders = [];
            const seenFolderIds = new Set();
            for (const raw of rawFolders) {
                const folder = normalizeFolder(raw);
                if (!folder || seenFolderIds.has(folder.id)) continue;
                seenFolderIds.add(folder.id);
                incomingFolders.push(folder);
            }
            const nextFolders = folders.map(folder => ({ ...folder }));
            for (const folder of incomingFolders) {
                if (!nextFolders.some(f => f.id === folder.id)) nextFolders.push(folder);
            }

            const imported = ensureUniqueIds(rawTasks.map(normalizeTask).filter(Boolean));
            if (imported.length === 0) throw new Error("没有找到有效任务");
            migrateTaskOrder(imported);
            for (const task of imported) {
                if (task.folderId !== "" && !nextFolders.some(f => f.id === task.folderId)) {
                    task.folderId = "";
                }
            }

            const previousCount = tasks.length;
            const confirmText = hasFoldersField
                ? `文件里有 ${imported.length} 项任务，当前有 ${previousCount} 项。请选择导入方式，任务列表会一起导入。`
                : `文件里有 ${imported.length} 项任务，当前有 ${previousCount} 项。请选择导入方式（文件未包含任务列表，替换时会保留当前列表）。`;
            const mode = await askChoice(
                "导入任务",
                confirmText,
                [
                    {
                        value: "replace",
                        name: "替换当前任务",
                        desc: `注意：会清空当前 ${previousCount} 项，仅在 8 秒内可撤销；想保留请选合并`,
                        warning: true,
                    },
                    {
                        value: "merge",
                        name: "合并到当前任务",
                        desc: `保留当前任务，追加文件中的 ${imported.length} 项（推荐）`,
                    },
                ],
                "开始导入",
                "merge",
                "导入方式"
            );
            if (!mode) return;

            // 两种模式都先留快照，导入后可以整体撤销
            const snapshot = snapshotState();
            if (mode === "merge") {
                folders = nextFolders;
                // order 才是手动排序的真实顺序，tasks 数组只是存放顺序，不能直接按数组下标重编号
                const start = nextOrder();
                const existing = tasks.map(task => ({ ...task }));
                const incoming = imported.map((task, index) => ({ ...task, order: start + index }));
                // 只改写新导入任务；已有任务的 seriesId / generatedFrom 不能跟着动
                ensureUniqueIds(incoming, existing.map(task => task.id));
                tasks = [...existing, ...incoming];
            } else {
                // 文件带 folders 数组时连任务列表一起替换；旧格式没带列表则保留现有列表
                if (hasFoldersField) folders = incomingFolders;
                for (const task of imported) {
                    if (task.folderId !== "" && !folders.some(f => f.id === task.folderId)) {
                        task.folderId = "";
                    }
                }
                tasks = imported;
            }
            clearTransientState();
            ensureValidCurrentFolder();
            saveAllState();
            renderFolders();
            render();
            const message = mode === "merge"
                ? `已合并导入 ${imported.length} 项任务，当前共 ${tasks.length} 项`
                : `已导入 ${imported.length} 项任务，原 ${previousCount} 项已替换`;
            offerUndo(snapshot, message, {
                duration: 8000,
                actionLabel: "撤销导入",
            });
        } catch (error) {
            await showAlert("导入失败", error.message);
        }
    };

    const reportReadError = async function () {
        await showAlert("读取文件失败", "无法读取这个 JSON 文件，请确认文件有效后重新选择。");
    };
    reader.onerror = reportReadError;
    reader.onabort = reportReadError;

    reader.readAsText(file);
}

importBtn.addEventListener("click", function () {
    importFile.click();
});

importFile.addEventListener("change", function () {
    const file = importFile.files[0];
    if (file) importTasks(file);
    importFile.value = "";   // 允许连续导入同一个文件
});

// 手机端：文件夹列表页 -> 任务页，靠返回按钮切换
function setTab(name) {
    document.body.dataset.tab = name;
    updateFolderTitle();
}

backToFolders.addEventListener("click", function () {
    setTab("folders");
    window.scrollTo({ top: 0 });
});

// 其他标签页改动了数据时，同步到当前页面；silentToast 供存储重连合并后统一提示复用
function syncFromStorage(options) {
    const opts = options || {};
    window.VibeStore.reloadState();
    const snapMessage = takeSnapshotIssueMessage(opts.silentToast ? "" : "同步失败：");
    if (isReadOnly()) {
        tasks = [];
        folders = [];
        clearUndoState();
        updateSortSelect();
        hideToast();
        renderFolders();
        render();
        showToast("本地数据来自更新版本，当前只读，请升级后再编辑");
        return;
    }
    const issues = {};
    folders = loadFolders(issues);
    tasks = loadTasks(issues);
    baseRawFolders = window.VibeStore.getState().folders;
    baseRawTasks = window.VibeStore.getState().tasks;
    sortMode = window.VibeStore.getState().sort === "manual" ? "manual" : "auto";
    dedupeLoadedTasks();
    for (const task of tasks) {
        if (task.folderId !== "" && !folders.some(f => f.id === task.folderId)) {
            task.folderId = "";
        }
    }
    migrateTaskOrder(tasks);

    // 正在编辑的任务如果被别的标签页删掉了，就退出编辑
    if (editingId && !tasks.some(t => t.id === editingId)) {
        editingId = null;
        editDraft = null;
    }

    // 数据没变（例如别的标签页只切了主题，或降级恢复只是把本地已有改动落盘）：
    // 同步设置弹窗即可，不弹「已同步」也不误清正在倒计时的撤销提示
    const nextData = dataFingerprint(tasks, folders, sortMode);
    if (nextData === lastRenderedData) {
        settingDark.checked = window.VibeStore.getState().theme === "dark";
        if (!opts.silentToast) {
            const unchangedMsg = snapMessage || issueMessage(issues, "同步失败：");
            if (unchangedMsg) showToast(unchangedMsg);
        }
        return;
    }
    lastRenderedData = nextData;

    // 别的标签页已经改了数据，当前页面的撤销快照不再安全
    const hadUndo = Boolean(undoState);
    clearUndoState();

    ensureValidCurrentFolder();
    updateSortSelect();
    renderFolders();
    render();
    if (!opts.silentToast) {
        showToast(snapMessage || issueMessage(issues, "同步失败：") || "已同步其他标签页的改动");
    } else if (hadUndo) {
        // 静默同步（存储恢复等）若作废了正在展示的撤销，换成普通同步提示收尾；
        // 调用方 onRecover 紧接着会用「已恢复自动保存」覆盖文案，不会留下死按钮或空定时器
        showToast("已同步其他标签页的改动");
    }
}

window.addEventListener("storage", function (event) {
    // theme.js 负责页面主题；这里只同步已打开的设置弹窗，避免写回过期状态
    if (event.key === THEME_KEY || event.key === STATE_KEY || event.key === null) {
        window.VibeStore.reloadState();
        settingDark.checked = window.VibeStore.getState().theme === "dark";
    }
    if (event.key === STORAGE_KEY || event.key === FOLDERS_KEY || event.key === SORT_KEY) {
        // 别的标签页改了镜像字段：先盖到快照再同步，时机与旧版保持一致
        window.VibeStore.overrideFromLegacy(event.key, event.newValue);
    }
    if (event.key === STORAGE_KEY || event.key === FOLDERS_KEY ||
        event.key === SORT_KEY || event.key === STATE_KEY || event.key === null) {
        syncFromStorage();
    }
});

// 降级期间还有未落盘的改动时，关闭或刷新页面交给浏览器原生确认兜底；重连落盘后自动不再拦截
window.addEventListener("beforeunload", function (event) {
    if (window.VibeStore.hasUnsavedChanges) {
        event.preventDefault();
        event.returnValue = "";
    }
});

// 主题按钮的无障碍语义与浏览器主题色随深浅色同步（共享 theme.js 不改，跨标签页切换也覆盖）
const themeBtn = document.querySelector("#themeBtn");
const themeColorMeta = document.querySelector('meta[name="theme-color"]');
function syncThemeButtonA11y() {
    const dark = window.VibeTheme.isDark();
    themeBtn.setAttribute("aria-pressed", dark ? "true" : "false");
    themeBtn.setAttribute("aria-label", dark ? "切换到浅色模式" : "切换到深色模式");
    if (themeColorMeta) themeColorMeta.setAttribute("content", dark ? "#000000" : "#f5f5f7");
}
new MutationObserver(syncThemeButtonA11y)
    .observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
syncThemeButtonA11y();

// 断网/恢复联网/从前进后退缓存恢复页面时只更新提示区，不重绘任务列表
for (const eventName of ["online", "offline", "pageshow"]) {
    window.addEventListener(eventName, function () {
        hint.textContent = hintText();
    });
}

// 跨午夜不轮询空转：对齐到「下一次午夜后 1 秒」的一次性定时器，配合回到页面/窗口聚焦时兜底检查
function refreshIfDayChanged() {
    if (todayString() === lastRenderedDay) return false;
    render();
    return true;
}

let midnightTimer = null;
function scheduleMidnightRefresh() {
    if (midnightTimer !== null) clearTimeout(midnightTimer);
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0);
    const delay = Math.max(1000, nextMidnight.getTime() - now.getTime());
    midnightTimer = setTimeout(function () {
        midnightTimer = null;
        refreshIfDayChanged();
        scheduleMidnightRefresh();
    }, delay);
}

document.addEventListener("visibilitychange", function () {
    if (!document.hidden) refreshIfDayChanged();
});
window.addEventListener("focus", refreshIfDayChanged);
window.addEventListener("pageshow", refreshIfDayChanged);
scheduleMidnightRefresh();

setTab("folders");
syncSearchState(false);
updateSortSelect();
renderFolders();
render();

const startupSnapMessage = takeSnapshotIssueMessage("");
if (startupSnapMessage) {
    showToast(startupSnapMessage);
} else if (isReadOnly()) {
    showToast("本地数据来自更新版本，当前只读，请升级后再编辑");
} else if (!window.VibeStore.available) {
    showToast("浏览器存储不可用，改动只保留在当前页面");
} else {
    const message = issueMessage(startupIssues, "");
    if (message) showToast(message);
}
