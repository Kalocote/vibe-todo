const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];

function check(name, condition, extra) {
  results.push({ name, ok: Boolean(condition), extra });
}

function shiftDays(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function main() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(ROOT, urlPath === "/" ? "todo.html" : urlPath);
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      const type = file.endsWith(".html") ? "text/html; charset=utf-8"
        : file.endsWith(".css") ? "text/css; charset=utf-8"
        : "application/javascript; charset=utf-8";
      res.writeHead(200, { "Content-Type": type });
      res.end(data);
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: process.env.PUPPETEER_ARGS ? process.env.PUPPETEER_ARGS.split(/\s+/).filter(Boolean) : [],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));

  const url = `http://127.0.0.1:${port}/todo.html`;
  const stored = () => page.evaluate(() => ({
    tasks: JSON.parse(localStorage.getItem("vibe-todo-tasks") || "[]"),
    folders: JSON.parse(localStorage.getItem("vibe-todo-folders") || "[]"),
  }));

  const addTask = (text, { priority = "medium", due = "", repeat = "none" } = {}) =>
    page.evaluate(({ text, priority, due, repeat }) => {
      document.querySelector("#taskInput").value = text;
      document.querySelector("#prioritySelect").value = priority;
      document.querySelector("#dueInput").value = due;
      document.querySelector("#repeatSelect").value = repeat;
      document.querySelector("#taskInput").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    }, { text, priority, due, repeat });

  const toggle = (text, currentlyDone) =>
    page.evaluate(({ text, currentlyDone }) => {
      const li = [...document.querySelectorAll("#taskList li")].find(el => {
        const cb = el.querySelector('input[type="checkbox"]');
        return el.textContent.includes(text) && cb && cb.checked === currentlyDone;
      });
      if (!li) throw new Error("找不到任务：" + text);
      li.querySelector('input[type="checkbox"]').click();
    }, { text, currentlyDone });

  const clickTaskButton = (text, label) =>
    page.evaluate(({ text, label }) => {
      const li = [...document.querySelectorAll("#taskList li")]
        .find(el => el.textContent.includes(text));
      if (!li) throw new Error("找不到任务：" + text);
      [...li.querySelectorAll("button")].find(b => b.textContent === label).click();
    }, { text, label });

  const clickFolder = name =>
    page.evaluate(name => {
      const btn = [...document.querySelectorAll("#folderChips .folder-item")]
        .find(b => (b.querySelector(".folder-name") || b).textContent === name);
      if (!btn) throw new Error("找不到文件夹：" + name);
      btn.click();
    }, name);

  const clickNewFolder = () =>
    page.evaluate(() => document.querySelector("#folderChips .folder-new").click());

  const waitModal = () =>
    page.waitForFunction(() => !document.querySelector("#modal").hidden);

  const fillModal = async value => {
    await waitModal();
    await page.evaluate(value => {
      const input = document.querySelector("#modalInput");
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#modalOk").click();
    }, value);
  };

  const confirmModal = async () => {
    await waitModal();
    await page.click("#modalOk");
  };

  const activeFolderName = () =>
    page.evaluate(() => {
      const row = document.querySelector("#folderChips .folder-row.active .folder-name");
      return row ? row.textContent : "";
    });

  const rows = () => page.$$eval("#taskList li", els =>
    els.map(el => ({
      text: el.textContent.replace(/\s+/g, " ").trim(),
      done: el.classList.contains("done"),
    })));

  await page.goto(url, { waitUntil: "load" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "load" });

  // ========== 重复任务 ==========
  const today = shiftDays(0);
  const tomorrow = shiftDays(1);

  await addTask("每日打卡", { due: today, repeat: "daily" });
  let data = await stored();
  check("重复任务保存 repeat 与 seriesId",
    data.tasks.length === 1 && data.tasks[0].repeat === "daily" && data.tasks[0].seriesId === data.tasks[0].id,
    JSON.stringify(data.tasks[0] && { repeat: data.tasks[0].repeat, same: data.tasks[0].seriesId === data.tasks[0].id }));
  check("任务行显示重复标签", (await rows())[0].text.includes("每天"));

  const originalId = data.tasks[0].id;
  await toggle("每日打卡", false);
  data = await stored();
  const generated = data.tasks.find(t => t.id !== originalId);
  check("完成重复任务后保留历史", data.tasks.find(t => t.id === originalId).done === true);
  check("完成重复任务自动生成下一次",
    Boolean(generated) && generated.done === false && generated.text === "每日打卡");
  check("下一次日期往后推一天", generated && generated.due === tomorrow, generated && generated.due);
  check("同一条重复任务只生成一条待办",
    data.tasks.filter(t => !t.done).length === 1);

  // 再完成一次，仍然只保留一条待办
  await toggle("每日打卡", false);
  data = await stored();
  check("连续完成不会堆积多条待办", data.tasks.filter(t => !t.done).length === 1);
  check("重复任务历史保留两条", data.tasks.filter(t => t.done).length === 2);

  // 取消最早那条的完成，应把自动生成的下一次收回
  await toggle("每日打卡", true);
  data = await stored();
  check("取消完成会收回自动生成的下一次",
    data.tasks.length === 2 && data.tasks.filter(t => !t.done).length === 1);
  check("取消完成后原任务回到未完成",
    data.tasks.find(t => t.id === originalId).done === false);

  // 每月重复：1 月 31 日应推到 2 月最后一天
  await addTask("月度检查", { due: "2027-01-31", repeat: "monthly" });
  await toggle("月度检查", false);
  data = await stored();
  const monthlyNext = data.tasks.find(t => t.text === "月度检查" && !t.done);
  check("每月重复处理月末边界", monthlyNext && monthlyNext.due === "2027-02-28", monthlyNext && monthlyNext.due);

  // 已逾期很久的每日任务，下一次应是明天，而不是补一串历史
  await addTask("逾期打卡", { due: shiftDays(-3), repeat: "daily" });
  await toggle("逾期打卡", false);
  data = await stored();
  const overdueNext = data.tasks.find(t => t.text === "逾期打卡" && !t.done);
  check("逾期重复任务只生成一次下一次", overdueNext && overdueNext.due === tomorrow, overdueNext && overdueNext.due);

  // ========== 文件夹 ==========
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "load" });

  await clickNewFolder();
  await fillModal("工作");
  data = await stored();
  check("能新建文件夹", data.folders.length === 1 && data.folders[0].name === "工作");
  check("新建后自动选中", (await activeFolderName()) === "工作", await activeFolderName());
  check("新建后提示在哪个文件夹添加", await page.evaluate(() =>
    document.querySelector("#taskInput").placeholder.includes("工作")));

  const workId = data.folders[0].id;
  await addTask("写方案");
  data = await stored();
  check("新任务进入当前文件夹", data.tasks[0].folderId === workId);

  await clickNewFolder();
  await fillModal("生活");
  data = await stored();
  const lifeId = data.folders.find(f => f.name === "生活").id;
  await addTask("买菜");
  data = await stored();
  check("第二个文件夹的任务归属正确", data.tasks.find(t => t.text === "买菜").folderId === lifeId);

  await clickFolder("工作");
  let shown = await rows();
  check("按文件夹筛选（工作）", shown.length === 1 && shown[0].text.includes("写方案"));

  await clickFolder("生活");
  shown = await rows();
  check("按文件夹筛选（生活）", shown.length === 1 && shown[0].text.includes("买菜"));

  await clickFolder("全部任务");
  shown = await rows();
  check("文件夹切回全部显示所有任务", shown.length === 2);

  await clickFolder("未分类");
  shown = await rows();
  check("未分类下没有任务时给空状态", shown.length === 1 && shown[0].text.includes("没有符合当前条件"));

  // 编辑任务，移动文件夹
  await clickFolder("全部任务");
  await clickTaskButton("写方案", "编辑");
  await page.select('.edit-form select[aria-label="任务列表"]', lifeId);
  await page.evaluate(() => {
    [...document.querySelectorAll(".edit-form button")]
      .find(b => b.textContent === "保存").click();
  });
  data = await stored();
  check("编辑时能移动任务到另一个文件夹",
    data.tasks.find(t => t.text === "写方案").folderId === lifeId);

  // 重命名文件夹
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("#folderChips .folder-item")]
      .find(b => (b.querySelector(".folder-name") || b).textContent === "生活");
    btn.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  await fillModal("日常");
  data = await stored();
  check("双击能重命名文件夹", data.folders.some(f => f.id === lifeId && f.name === "日常"),
    JSON.stringify(data.folders.map(f => f.name)));
  check("重命名后标签同步更新", await page.evaluate(() =>
    [...document.querySelectorAll("#folderChips .folder-name")].some(n => n.textContent === "日常")));

  // 删除文件夹：任务回到未分类
  await clickFolder("日常");
  await page.evaluate(() => {
    const row = [...document.querySelectorAll("#folderChips .folder-row")]
      .find(r => r.querySelector(".folder-name").textContent === "日常");
    row.querySelector(".folder-delete").click();
  });
  await confirmModal();
  data = await stored();
  check("删除文件夹后文件夹消失", !data.folders.some(f => f.id === lifeId));
  check("删除文件夹后任务回到未分类",
    data.tasks.filter(t => t.folderId === "").length === 2,
    JSON.stringify(data.tasks.map(t => t.folderId)));
  check("删除当前文件夹后回到全部", (await activeFolderName()) === "全部任务", await activeFolderName());

  // 持久化：在「工作」里再加一条，刷新后归属仍在
  await clickFolder("工作");
  await addTask("工作方案");
  await page.reload({ waitUntil: "load" });
  data = await stored();
  check("刷新后文件夹仍在", data.folders.some(f => f.name === "工作"));
  check("刷新后任务归属仍在", data.tasks.find(t => t.text === "工作方案").folderId === workId);

  // 导入带文件夹的新格式
  await page.evaluate(() => {
    const payload = {
      format: "vibe-todo",
      version: 2,
      folders: [{ id: "f-import", name: "导入夹" }],
      tasks: [{
        text: "导入的重复",
        done: false,
        priority: "high",
        repeat: "weekly",
        seriesId: "s-import",
        folderId: "f-import",
      }],
    };
    window.importTasks(new File([JSON.stringify(payload)], "tasks.json", { type: "application/json" }));
  });
  await waitModal();
  await page.click('#modalChoices input[value="replace"]');
  await confirmModal();
  await page.waitForFunction(() =>
    document.querySelector("#toastText").textContent.includes("已导入"));
  data = await stored();
  check("导入时合并文件夹", data.folders.some(f => f.id === "f-import" && f.name === "导入夹"));
  check("导入时保留重复与文件夹",
    data.tasks.length === 1 &&
    data.tasks[0].repeat === "weekly" &&
    data.tasks[0].folderId === "f-import");

  // 文件夹数据损坏不白屏，并备份
  await page.evaluate(() => localStorage.setItem("vibe-todo-folders", "{坏数据"));
  await page.reload({ waitUntil: "load" });
  const broken = await page.evaluate(() => ({
    backup: localStorage.getItem("vibe-todo-folders-broken"),
    hasList: Boolean(document.querySelector("#taskList")),
    rowCount: document.querySelectorAll("#folderChips .folder-row").length,
  }));
  check("文件夹数据损坏时页面仍可用", broken.hasList && broken.rowCount >= 2);
  check("损坏的文件夹数据已备份", broken.backup === "{坏数据");

  check("没有未捕获的 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));

  await browser.close();
  server.close();

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch(error => {
  console.error("测试脚本出错：", error);
  process.exit(2);
});
