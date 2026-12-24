const path = require("path");
const helpers = require("./helpers.js");

const ROOT = path.resolve(__dirname, "../..");
const logic = require(path.join(ROOT, "todo", "logic.js"));
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

// ---------- 纯逻辑：时间字段的规范化与兼容 ----------
{
    const created = "2026-12-01T09:30:00.000Z";
    const completed = "2026-12-20T08:15:00+08:00";
    const withTimes = logic.normalizeTask({
        text: "带时间戳", createdAt: created, completedAt: completed, done: true,
    }, { newId: () => "id-1" });
    check("normalizeTask：保留并规范化合法的 createdAt / completedAt",
        withTimes.createdAt === created &&
        withTimes.completedAt === "2026-12-20T00:15:00.000Z",
        JSON.stringify(withTimes));

    const legacy = logic.normalizeTask({ text: "老任务", done: true }, { newId: () => "id-2" });
    check("normalizeTask：老数据与非法时间戳补 null，不伪造完成时间",
        legacy.createdAt === null && legacy.completedAt === null, JSON.stringify(legacy));

    const invalid = logic.normalizeTask({
        text: "坏时间", createdAt: "不是时间", completedAt: 12345,
    }, { newId: () => "id-3" });
    check("normalizeTask：丢弃非法时间戳",
        invalid.createdAt === null && invalid.completedAt === null, JSON.stringify(invalid));
}

(async () => {
    const { server, port } = await helpers.startServer();
    const browser = await helpers.launchBrowser();
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

    // 老格式快照：没有 schemaVersion，任务没有时间字段；其中一条已完成
    await page.evaluate(() => {
        localStorage.clear();
        localStorage.setItem("vibe-todo-tasks", JSON.stringify([
            { id: "old-1", text: "老任务未完成", done: false, priority: "medium",
              due: "", repeat: "none", seriesId: "old-1", folderId: "", order: 0 },
            { id: "old-2", text: "老任务已完成", done: true, priority: "medium",
              due: "", repeat: "none", seriesId: "old-2", folderId: "", order: 1 },
        ]));
        localStorage.setItem("vibe-todo-folders", "[]");
        localStorage.setItem("vibe-todo-sort", "manual");
        localStorage.setItem("vibe-theme", "light");
    });
    await page.reload({ waitUntil: "load" });

    const backfilled = await page.evaluate(() => ({
        snapshot: (() => {
            try { return JSON.parse(localStorage.getItem("vibe-todo-state")); } catch { return null; }
        })(),
        legacy: JSON.parse(localStorage.getItem("vibe-todo-tasks")),
        rows: document.querySelectorAll("#taskList li[data-id]").length,
        version: window.VibeStore.schemaVersion,
    }));
    check("老格式快照读档后带 schemaVersion=1 并保留全部任务",
        Boolean(backfilled.snapshot) && backfilled.snapshot.schemaVersion === 1 &&
        backfilled.version === 1 && backfilled.rows === 2, JSON.stringify(backfilled.snapshot));
    check("老任务的时间字段 backfill 为 null（已完成也不伪造）",
        backfilled.legacy.length === 2 &&
        backfilled.legacy.every(t => t.createdAt === null && t.completedAt === null),
        JSON.stringify(backfilled.legacy));

    // 新添加的任务写入 createdAt
    await page.evaluate(() => {
        const input = document.querySelector("#taskInput");
        input.value = "带创建时间的任务";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const added = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("vibe-todo-tasks")).find(t => t.text === "带创建时间的任务"));
    const isoPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
    check("添加任务写入 ISO createdAt 且 completedAt 为 null",
        Boolean(added) && isoPattern.test(added.createdAt) && added.completedAt === null,
        JSON.stringify(added));

    // 勾选完成写 completedAt，取消完成清空
    await page.evaluate(id => {
        const checkbox = document.querySelector(`#taskList li[data-id="${id}"] input[type="checkbox"]`);
        checkbox.click();
    }, added.id);
    const doneTask = await page.evaluate(id =>
        JSON.parse(localStorage.getItem("vibe-todo-tasks")).find(t => t.id === id), added.id);
    check("勾选完成写入 ISO completedAt 并保留 createdAt",
        Boolean(doneTask) && isoPattern.test(doneTask.completedAt) && doneTask.createdAt === added.createdAt,
        JSON.stringify(doneTask));

    await page.evaluate(id => {
        document.querySelector(`#taskList li[data-id="${id}"] input[type="checkbox"]`).click();
    }, added.id);
    const undoneTask = await page.evaluate(id =>
        JSON.parse(localStorage.getItem("vibe-todo-tasks")).find(t => t.id === id), added.id);
    check("取消完成把 completedAt 清回 null 且保留 createdAt",
        undoneTask.completedAt === null && undoneTask.createdAt === added.createdAt,
        JSON.stringify(undoneTask));

    // 导入：带时间戳保留，旧格式补 null
    await page.evaluate(() => {
        const payload = {
            format: "vibe-todo", version: 2, folders: [],
            tasks: [
                { text: "导入带时间", createdAt: "2025-05-01T00:00:00.000Z",
                  completedAt: "2025-05-02T00:00:00.000Z", done: true },
                { text: "导入老格式", done: false },
            ],
        };
        window.importTasks(new File([JSON.stringify(payload)], "data-model.json", { type: "application/json" }));
    });
    await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
    await page.click("#modalOk");
    await page.waitForFunction(() => {
        const raw = localStorage.getItem("vibe-todo-tasks");
        return raw && JSON.parse(raw).some(t => t.text === "导入老格式");
    }, { timeout: 5000 });
    const importResult = await page.evaluate(() => JSON.parse(localStorage.getItem("vibe-todo-tasks")));
    const importedWith = importResult.find(t => t.text === "导入带时间");
    const importedOld = importResult.find(t => t.text === "导入老格式");
    check("导入保留合法时间戳并给旧格式补 null",
        importedWith && importedWith.createdAt === "2025-05-01T00:00:00.000Z" &&
        importedWith.completedAt === "2025-05-02T00:00:00.000Z" &&
        importedOld && importedOld.createdAt === null && importedOld.completedAt === null,
        JSON.stringify([importedWith, importedOld]));

    // 更高的 schemaVersion：拒绝降级覆写，避免丢字段
    const future = await page.evaluate(() => {
        const current = JSON.parse(localStorage.getItem("vibe-todo-state"));
        current.schemaVersion = 99;
        current.futureMarker = "do-not-lose";
        localStorage.setItem("vibe-todo-state", JSON.stringify(current));
        const ok = window.VibeStore.setState({ sort: "auto" });
        const after = JSON.parse(localStorage.getItem("vibe-todo-state"));
        return { ok, version: after.schemaVersion, marker: after.futureMarker };
    });
    check("遇到更高版本快照时拒绝覆写，保留新版本字段",
        future.ok === false && future.version === 99 && future.marker === "do-not-lose",
        JSON.stringify(future));

    check("data-model：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

    await helpers.closeBrowser(browser);
    server.close();

    const failed = results.filter(r => !r.ok);
    for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
    console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
    process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
