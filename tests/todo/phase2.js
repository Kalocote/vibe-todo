const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];

function check(name, ok, extra) {
  results.push({ name, ok: Boolean(ok), extra });
}

function dateOffset(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const today = dateOffset(0);
const tomorrow = dateOffset(1);

const importFileA = path.join(__dirname, "phase2-import-a.json");
const importFileB = path.join(__dirname, "phase2-import-b.json");
fs.writeFileSync(importFileA, JSON.stringify({
  tasks: [
    { text: "导入任务一", priority: "medium" },
    { text: "导入任务二", priority: "medium" },
    { text: "导入任务三", priority: "medium" },
  ],
}));
fs.writeFileSync(importFileB, JSON.stringify({
  tasks: [
    { text: "保留任务 A", order: 5, priority: "medium" },
    { text: "保留任务 B", order: 9, priority: "medium" },
  ],
}));

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(ROOT, urlPath === "/" ? "todo.html" : urlPath);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end("not found"); return; }
    const type = file.endsWith(".html") ? "text/html; charset=utf-8"
      : file.endsWith(".css") ? "text/css; charset=utf-8"
      : "application/javascript; charset=utf-8";
    res.writeHead(200, { "Content-Type": type });
    res.end(data);
  });
});

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: process.env.PUPPETEER_ARGS ? process.env.PUPPETEER_ARGS.split(/\s+/).filter(Boolean) : [],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));

  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(payload => {
    localStorage.setItem("vibe-todo-tasks", JSON.stringify(payload.tasks));
    localStorage.setItem("vibe-todo-folders", JSON.stringify([]));
    localStorage.setItem("vibe-todo-sort", "auto");
    localStorage.setItem("vibe-theme", "light");
  }, { tasks: [
      { id: "edit-1", text: "任务A", done: false, priority: "medium", due: "", repeat: "none", seriesId: "edit-1", folderId: "", order: 0 },
      { id: "edit-2", text: "任务B", done: false, priority: "medium", due: "", repeat: "none", seriesId: "edit-2", folderId: "", order: 1 },
      { id: "x1", text: "每周复盘", done: false, priority: "medium", due: today, repeat: "weekly", seriesId: "sx", folderId: "", order: 2 },
      { id: "y1", text: "每天喝水", done: false, priority: "medium", due: today, repeat: "daily", seriesId: "sy", folderId: "", order: 3 },
      { id: "z1", text: "老重复任务", done: true, priority: "medium", due: today, repeat: "weekly", seriesId: "sz", folderId: "", order: 4 },
      { id: "z2", text: "老重复任务", done: false, priority: "medium", due: tomorrow, repeat: "weekly", seriesId: "sz", folderId: "", order: 5 },
      { id: "m1", text: "月报", done: false, priority: "medium", due: "2027-01-31", repeat: "monthly", seriesId: "sm", folderId: "", order: 6 },
      { id: "m4", text: "闰年月报", done: false, priority: "medium", due: "2028-01-31", repeat: "monthly", seriesId: "sm2", folderId: "", order: 7 },
      { id: "m5", text: "月末月报", done: false, priority: "medium", due: "2027-04-30", repeat: "monthly", seriesId: "sm3", folderId: "", order: 8 },
    ],
  });
  await page.reload({ waitUntil: "load" });

  // ---------- 6. 编辑草稿 ----------
  const draft = await page.evaluate(() => {
    document.querySelector('li[data-id="edit-1"] .text')
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));

    const text = document.querySelector("#taskList .edit-text");
    text.value = "草稿文字";
    text.dispatchEvent(new Event("input", { bubbles: true }));

    const priority = document.querySelector('#taskList select[aria-label="编辑优先级"]');
    priority.value = "high";
    priority.dispatchEvent(new Event("change", { bubbles: true }));

    const due = document.querySelector('#taskList input[type="date"]');
    due.value = "2027-05-20";
    due.dispatchEvent(new Event("input", { bubbles: true }));
    due.dispatchEvent(new Event("change", { bubbles: true }));

    const repeat = document.querySelector('#taskList select[aria-label="编辑重复"]');
    repeat.value = "weekly";
    repeat.dispatchEvent(new Event("change", { bubbles: true }));

    // 搜索输入会触发 render()，以前这一步会把草稿重置回任务原值
    const search = document.querySelector("#searchInput");
    search.value = "任务";
    search.dispatchEvent(new Event("input", { bubbles: true }));

    return {
      text: document.querySelector("#taskList .edit-text")?.value,
      priority: document.querySelector('#taskList select[aria-label="编辑优先级"]')?.value,
      due: document.querySelector('#taskList input[type="date"]')?.value,
      repeat: document.querySelector('#taskList select[aria-label="编辑重复"]')?.value,
    };
  });
  check("编辑草稿：重绘后文字还在", draft.text === "草稿文字", JSON.stringify(draft));
  check("编辑草稿：重绘后优先级还在", draft.priority === "high", draft.priority);
  check("编辑草稿：重绘后日期还在", draft.due === "2027-05-20", draft.due);
  check("编辑草稿：重绘后重复还在", draft.repeat === "weekly", draft.repeat);

  const cancelled = await page.evaluate(() => {
    document.querySelector("#taskList .edit-text")
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const search = document.querySelector("#searchInput");
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const li = document.querySelector('li[data-id="edit-1"]');
    return { text: li.querySelector(".text").textContent, editing: Boolean(document.querySelector("#taskList .edit-text")) };
  });
  check("编辑取消后不写回任务", cancelled.text === "任务A" && !cancelled.editing, JSON.stringify(cancelled));

  const saved = await page.evaluate(() => {
    document.querySelector('li[data-id="edit-1"] .text')
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const text = document.querySelector("#taskList .edit-text");
    text.value = "任务A改";
    text.dispatchEvent(new Event("input", { bubbles: true }));
    text.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return document.querySelector('li[data-id="edit-1"] .text').textContent;
  });
  check("编辑保存后写回任务", saved === "任务A改", saved);

  const reopened = await page.evaluate(() => {
    document.querySelector('li[data-id="edit-1"] .text')
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const value = document.querySelector("#taskList .edit-text").value;
    document.querySelector("#taskList .edit-text")
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return value;
  });
  check("再次编辑显示已保存内容，不带旧草稿", reopened === "任务A改", reopened);

  // ---------- 7. 取消完成不误删 ----------
  const xDone = await page.evaluate(() => {
    document.querySelector('li[data-id="x1"] input[type="checkbox"]').click();
    const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    const next = tasks.find(t => t.seriesId === "sx" && !t.done);
    return { hasNext: Boolean(next), id: next && next.id, from: next && next.generatedFrom, auto: next && next.autoGenerated };
  });
  check("完成重复任务生成下一次", xDone.hasNext, JSON.stringify(xDone));
  check("下一次记录来源任务", xDone.from === "x1", String(xDone.from));
  check("下一次默认标记为自动生成", xDone.auto === true, String(xDone.auto));

  const editedNext = await page.evaluate(id => {
    document.querySelector(`li[data-id="${id}"] .text`)
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const input = document.querySelector("#taskList .edit-text");
    input.value = "每周复盘（改过）";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const task = JSON.parse(localStorage.getItem("vibe-todo-tasks")).find(t => t.id === id);
    return { auto: task.autoGenerated, text: task.text };
  }, xDone.id);
  check("改过自动生成的下一次后转为用户任务",
    editedNext.auto === false && editedNext.text === "每周复盘（改过）",
    JSON.stringify(editedNext));

  const keepEdited = await page.evaluate(id => {
    document.querySelector('li[data-id="x1"] input[type="checkbox"]').click();
    const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    return { kept: tasks.some(t => t.id === id), x1Done: tasks.find(t => t.id === "x1").done };
  }, xDone.id);
  check("取消完成保留改过的下一次", keepEdited.kept && keepEdited.x1Done === false, JSON.stringify(keepEdited));

  const recycle = await page.evaluate(() => {
    document.querySelector('li[data-id="y1"] input[type="checkbox"]').click();
    let tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    const next = tasks.find(t => t.seriesId === "sy" && !t.done);
    const generated = Boolean(next);
    document.querySelector('li[data-id="y1"] input[type="checkbox"]').click();
    tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    return { generated, removed: !tasks.some(t => t.id === next.id) };
  });
  check("取消完成回收未编辑的下一次", recycle.generated && recycle.removed, JSON.stringify(recycle));

  const legacy = await page.evaluate(() => {
    document.querySelector('li[data-id="z1"] input[type="checkbox"]').click();
    const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    return { kept: tasks.some(t => t.id === "z2") };
  });
  check("老数据取消完成不误删同系列任务", legacy.kept, JSON.stringify(legacy));

  // ---------- 8. 月度重复锚点 ----------
  const monthly = await page.evaluate(() => {
    const snapshot = () => JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    document.querySelector('li[data-id="m1"] input[type="checkbox"]').click();
    let tasks = snapshot();
    const m2 = tasks.find(t => t.seriesId === "sm" && !t.done);
    document.querySelector(`li[data-id="${m2.id}"] input[type="checkbox"]`).click();
    tasks = snapshot();
    const m3 = tasks.find(t => t.seriesId === "sm" && !t.done);
    return {
      m2: { id: m2.id, due: m2.due, anchor: m2.anchorDay },
      m3: { id: m3.id, due: m3.due, anchor: m3.anchorDay },
    };
  });
  check("月度重复 1/31 后是 2/28", monthly.m2.due === "2027-02-28", monthly.m2.due);
  check("月度重复跨过 2 月后回到 3/31", monthly.m3.due === "2027-03-31", monthly.m3.due);
  check("下一次继承锚点日 31", monthly.m2.anchor === 31 && monthly.m3.anchor === 31,
    JSON.stringify(monthly));

  const anchorReset = await page.evaluate(id => {
    document.querySelector(`li[data-id="${id}"] .text`)
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const due = document.querySelector('#taskList input[type="date"]');
    due.value = "2027-04-15";
    due.dispatchEvent(new Event("input", { bubbles: true }));
    due.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector("#taskList .edit-text")
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    document.querySelector(`li[data-id="${id}"] input[type="checkbox"]`).click();
    const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    const next = tasks.find(t => t.seriesId === "sm" && !t.done);
    return { due: next.due, anchor: next.anchorDay };
  }, monthly.m3.id);
  check("手动改日期后按新日期继续", anchorReset.due === "2027-05-15", anchorReset.due);
  check("手动改日期后锚点重置为 15", anchorReset.anchor === 15, String(anchorReset.anchor));

  const leap = await page.evaluate(() => {
    const snapshot = () => JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    // 2028 是闰年：1/31 -> 2/29 -> 3/31
    document.querySelector('li[data-id="m4"] input[type="checkbox"]').click();
    let tasks = snapshot();
    const m4b = tasks.find(t => t.seriesId === "sm2" && !t.done);
    document.querySelector(`li[data-id="${m4b.id}"] input[type="checkbox"]`).click();
    tasks = snapshot();
    const m4c = tasks.find(t => t.seriesId === "sm2" && !t.done);

    // 4/30 -> 5/30，不跳到 5/31
    document.querySelector('li[data-id="m5"] input[type="checkbox"]').click();
    tasks = snapshot();
    const m5b = tasks.find(t => t.seriesId === "sm3" && !t.done);

    return {
      leapFeb: m4b.due,
      leapMar: m4c.due,
      april: m5b.due,
    };
  });
  check("闰年 1/31 后是 2/29", leap.leapFeb === "2028-02-29", leap.leapFeb);
  check("闰年 2/29 后回到 3/31", leap.leapMar === "2028-03-31", leap.leapMar);
  check("4/30 后仍是 5/30", leap.april === "2027-05-30", leap.april);

  // ---------- 9. 导入后顺序 ----------
  async function importAndWait(file, expectedCount) {
    const input = await page.$("#importFile");
    await input.uploadFile(file);
    await page.waitForFunction(() => !document.querySelector("#modal").hidden, { timeout: 5000 });
    await page.click('#modalChoices input[value="replace"]');
    await page.click("#modalOk");
    await page.waitForFunction(count => {
      const raw = localStorage.getItem("vibe-todo-tasks");
      if (!raw) return false;
      try {
        return JSON.parse(raw).length === count;
      } catch (error) {
        return false;
      }
    }, { timeout: 5000 }, expectedCount);
    await new Promise(r => setTimeout(r, 60));
  }

  await importAndWait(importFileA, 3);
  const importedA = await page.evaluate(() => {
    const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    return { orders: tasks.map(t => t.order), texts: tasks.map(t => t.text) };
  });
  check("导入缺 order 时按文件顺序补全",
    JSON.stringify(importedA.orders) === JSON.stringify([0, 1, 2]),
    JSON.stringify(importedA));
  check("导入后任务顺序保持不变",
    JSON.stringify(importedA.texts) === JSON.stringify(["导入任务一", "导入任务二", "导入任务三"]),
    JSON.stringify(importedA.texts));

  await importAndWait(importFileB, 2);
  const importedB = await page.evaluate(() => {
    const tasks = JSON.parse(localStorage.getItem("vibe-todo-tasks"));
    return tasks.map(t => t.order);
  });
  check("导入自带 order 时原样保留",
    JSON.stringify(importedB) === JSON.stringify([5, 9]),
    JSON.stringify(importedB));

  check("没有未捕获的 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch(error => {
  console.error("测试脚本出错：", error);
  process.exit(2);
});
