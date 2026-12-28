const path = require("path");
const helpers = require("./helpers.js");

const ROOT = path.resolve(__dirname, "..");
const logic = require(path.join(ROOT, "todo", "logic.js"));
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

// ---------- 纯逻辑：自然周边界与本周完成计数 ----------
{
    const mon = logic.weekBounds("2026-12-21");
    const wed = logic.weekBounds("2026-12-23");
    const sun = logic.weekBounds("2026-12-27");
    check("weekBounds：周一到周日任意一天都落在同一自然周",
        mon.monday === "2026-12-21" && mon.sunday === "2026-12-27" &&
        wed.monday === "2026-12-21" && wed.sunday === "2026-12-27" &&
        sun.monday === "2026-12-21" && sun.sunday === "2026-12-27",
        JSON.stringify({ mon, wed, sun }));

    // 用本地时间构造 ISO，确保跨时区也能按本地自然周计数
    const localIso = (y, m, d, hour) => new Date(y, m - 1, d, hour).toISOString();
    const items = [
        { done: true, completedAt: localIso(2026, 12, 21, 1) },   // 本周一凌晨
        { done: true, completedAt: localIso(2026, 12, 27, 23) },  // 本周日深夜
        { done: true, completedAt: localIso(2026, 12, 20, 23) },  // 上周日
        { done: true, completedAt: localIso(2026, 12, 28, 0) },   // 下周一
        { done: true, completedAt: null },                         // 老数据，不伪造
        { done: false, completedAt: localIso(2026, 12, 23, 10) }, // 未完成任务
    ];
    check("completedInWeek：只计本周内、有完成时间的已完成任务",
        logic.completedInWeek(items, "2026-12-23") === 2,
        String(logic.completedInWeek(items, "2026-12-23")));
}

(async () => {
    const { server, port } = await helpers.startServer();
    const browser = await helpers.launchBrowser();
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

    // 造本地 ISO：本周两件、上周一件、无完成时间的老已完成任务一件、未完成一件
    const seed = await page.evaluate(() => {
        localStorage.clear();
        // 相对本周一（而非「昨天/今天」偏移）构造，保证周一到周日任意一天运行都不跨自然周
        const now = new Date();
        const daysFromMonday = (now.getDay() + 6) % 7;
        const iso = (offsetFromMonday, hour) => new Date(
            now.getFullYear(), now.getMonth(), now.getDate() - daysFromMonday + offsetFromMonday, hour
        ).toISOString();
        const make = (id, text, done, completedAt) => ({
            id, text, done, completedAt, createdAt: null,
            priority: "medium", due: "", repeat: "none",
            seriesId: id, folderId: "", order: 0,
        });
        const tasks = [
            make("w1", "本周完成甲", true, iso(0, 10)),
            make("w2", "本周完成乙", true, iso(0, 12)),
            make("old1", "上周完成", true, iso(-1, 10)),
            make("legacy", "老任务无完成时间", true, null),
            make("active", "未完成", false, null),
        ];
        localStorage.setItem("vibe-todo-tasks", JSON.stringify(tasks));
        localStorage.setItem("vibe-todo-folders", "[]");
        localStorage.setItem("vibe-todo-sort", "manual");
        localStorage.setItem("vibe-theme", "light");
        return tasks;
    });
    void seed;
    await page.reload({ waitUntil: "load" });

    const hint = () => page.$eval("#hint", el => el.textContent);
    check("提示区显示本周完成 2 项（不含上周与无时间戳老任务）",
        (await hint()).includes("本周完成 2"),
        await hint());

    // 勾选当前任务：本周完成即时 +1；取消后回到 2
    await page.evaluate(() => {
        document.querySelector('#taskList li[data-id="active"] input[type="checkbox"]').click();
    });
    check("勾选完成时本周完成计数即时 +1", (await hint()).includes("本周完成 3"), await hint());
    await page.evaluate(() => {
        document.querySelector('#taskList li[data-id="active"] input[type="checkbox"]').click();
    });
    check("取消完成时本周完成计数即时回落", (await hint()).includes("本周完成 2"), await hint());

    // 有更早完成的任务时，清除已完成给出归档式二选一
    await page.click("#clearDone");
    await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 3000 });
    const choices = await page.evaluate(() => ({
        title: document.querySelector("#modalTitle").textContent,
        values: [...document.querySelectorAll('#modalChoices input[type="radio"]')].map(r => r.value),
        checked: [...document.querySelectorAll('#modalChoices input[type="radio"]')]
            .filter(r => r.checked).map(r => r.value),
    }));
    check("清除已完成提供「仅清除更早」与「全部清除」二选一，默认更早",
        choices.title === "清除已完成" &&
        choices.values.join(",") === "old,all" && choices.checked.join(",") === "old",
        JSON.stringify(choices));

    // 取消弹窗不改变数据
    await page.click("#modalCancel");
    const afterCancel = await page.evaluate(() => window.VibeTestState.tasks().map(t => t.id));
    check("取消清除弹窗不改动任何任务",
        afterCancel.sort().join(",") === "active,legacy,old1,w1,w2",
        JSON.stringify(afterCancel));

    // 仅清除更早完成（含无完成时间老任务），保留本周完成与未完成
    await page.click("#clearDone");
    await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 3000 });
    await page.click("#modalOk");
    const afterOld = await page.evaluate(() => ({
        ids: window.VibeTestState.tasks().map(t => t.id).sort().join(","),
        toast: document.querySelector("#toastText").textContent,
    }));
    check("仅清除更早完成：保留本周完成与未完成任务，提示清除 2 项",
        afterOld.ids === "active,w1,w2" && afterOld.toast.includes("已清除 2 项"),
        JSON.stringify(afterOld));
    check("清除后本周完成仍为 2", (await hint()).includes("本周完成 2"), await hint());

    // 8 秒撤销恢复被清除的更早完成任务
    await page.click("#toastAction");
    const afterUndo = await page.evaluate(() => window.VibeTestState.tasks().map(t => t.id).sort().join(","));
    check("归档式清除同样支持撤销恢复",
        afterUndo === "active,legacy,old1,w1,w2", afterUndo);

    // 全部清除：选 all 后连本周完成一起清掉
    await page.click("#clearDone");
    await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 3000 });
    await page.click('#modalChoices input[value="all"]');
    await page.click("#modalOk");
    const afterAll = await page.evaluate(() => ({
        ids: window.VibeTestState.tasks().map(t => t.id).sort().join(","),
        toast: document.querySelector("#toastText").textContent,
    }));
    check("全部清除：清掉所有已完成任务，保留未完成",
        afterAll.ids === "active" && afterAll.toast.includes("已清除 4 项"),
        JSON.stringify(afterAll));
    check("全部清除后本周完成归零", (await hint()).includes("本周完成 0"), await hint());

    // 没有更早完成的任务时，一键直清、不弹窗
    await page.evaluate(() => {
        const now = new Date();
        const iso = now.toISOString();
        localStorage.setItem("vibe-todo-tasks", JSON.stringify([
            { id: "w3", text: "本周完成", done: true, completedAt: iso, createdAt: null,
              priority: "medium", due: "", repeat: "none", seriesId: "w3", folderId: "", order: 0 },
        ]));
        localStorage.setItem("vibe-todo-state", "{}");
        window.VibeStore.reloadState();
    });
    await page.reload({ waitUntil: "load" });
    await page.click("#clearDone");
    const direct = await page.evaluate(() => ({
        modalHidden: document.querySelector("#modal").hidden,
        ids: window.VibeTestState.tasks().map(t => t.id),
        toast: document.querySelector("#toastText").textContent,
    }));
    check("没有更早完成任务时保持一键直清、不打扰",
        direct.modalHidden === true && direct.ids.length === 0 &&
        direct.toast.includes("已清除 1 项"),
        JSON.stringify(direct));

    check("timeline：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

    await helpers.closeBrowser(browser);
    server.close();

    const failed = results.filter(r => !r.ok);
    for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
    console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
    process.exit(failed.length === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
