const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];

function check(name, condition, extra) {
  results.push({ name, ok: Boolean(condition), extra });
}

async function main() {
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

  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  const url = `http://127.0.0.1:${port}/todo.html`;
  const stored = () => page.evaluate(() => ({
    tasks: JSON.parse(localStorage.getItem("vibe-todo-tasks") || "[]"),
    folders: JSON.parse(localStorage.getItem("vibe-todo-folders") || "[]"),
  }));

  const clickFolder = name => page.evaluate(name => {
    const btn = [...document.querySelectorAll("#folderChips .folder-item")]
      .find(b => (b.querySelector(".folder-name") || b).textContent === name);
    if (!btn) throw new Error("找不到文件夹：" + name);
    btn.click();
  }, name);

  const clickFolderButton = (name, selector) => page.evaluate(({ name, selector }) => {
    const row = [...document.querySelectorAll("#folderChips .folder-row")]
      .find(r => r.querySelector(".folder-name").textContent === name);
    if (!row) throw new Error("找不到文件夹：" + name);
    row.querySelector(selector).click();
  }, { name, selector });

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

  const addTask = text => page.evaluate(text => {
    const input = document.querySelector("#taskInput");
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }, text);

  const activeFolder = () => page.evaluate(() => {
    const el = document.querySelector("#folderChips .folder-row.active .folder-name");
    return el ? el.textContent : "";
  });

  const tab = () => page.evaluate(() => document.body.dataset.tab);

  const visibleTasks = () => page.$$eval("#taskList li", els =>
    els.map(el => el.textContent.replace(/\s+/g, " ").trim()));

  await page.goto(url, { waitUntil: "load" });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", JSON.stringify([
      { id: "f-work", name: "工作" },
      { id: "f-life", name: "生活" },
    ]));
  });
  await page.reload({ waitUntil: "load" });

  // 默认进入任务列表，没有底部导航
  check("打开默认在任务列表页", (await tab()) === "folders");
  check("页面没有底部导航", await page.evaluate(() => !document.querySelector(".tabbar")));
  check("任务列表页显示列表，不显示任务区", await page.evaluate(() =>
    getComputedStyle(document.querySelector(".sidebar")).display !== "none" &&
    getComputedStyle(document.querySelector(".todo-main")).display === "none"));
  check("任务列表页显示两个列表和数量", await page.evaluate(() => {
    const names = [...document.querySelectorAll("#folderChips .folder-name")].map(n => n.textContent);
    return names.includes("工作") && names.includes("生活") && names.includes("未分类");
  }));
  check("文案使用「任务列表」", await page.evaluate(() =>
    document.querySelector(".side-label").textContent === "任务列表" &&
    document.querySelector(".folder-new").textContent.includes("新建任务列表")));

  // 每行直接有重命名和删除按钮
  check("文件夹行显示重命名按钮", await page.evaluate(() => {
    const row = [...document.querySelectorAll("#folderChips .folder-row")]
      .find(r => r.querySelector(".folder-name").textContent === "工作");
    return getComputedStyle(row.querySelector(".folder-edit")).display !== "none";
  }));
  check("文件夹行显示删除按钮", await page.evaluate(() => {
    const row = [...document.querySelectorAll("#folderChips .folder-row")]
      .find(r => r.querySelector(".folder-name").textContent === "工作");
    return getComputedStyle(row.querySelector(".folder-delete")).opacity !== "0";
  }));

  // 点文件夹进入任务页
  await clickFolder("工作");
  check("点文件夹进入任务页", (await tab()) === "tasks");
  check("任务页隐藏文件夹列表", await page.evaluate(() =>
    getComputedStyle(document.querySelector(".sidebar")).display === "none"));
  check("任务页标题显示当前文件夹", await page.evaluate(() =>
    document.querySelector("#folderTitle").textContent === "工作"));
  check("任务页顶部显示返回按钮", await page.evaluate(() =>
    getComputedStyle(document.querySelector(".mobile-crumbs")).display !== "none" &&
    document.querySelector("#backToFolders").getBoundingClientRect().width > 0));
  check("当前文件夹保持选中", (await activeFolder()) === "工作");

  // 在文件夹的任务页里添加任务
  await addTask("写周报");
  let data = await stored();
  const workId = data.folders.find(f => f.name === "工作").id;
  check("在文件夹任务页添加的任务归入该文件夹",
    data.tasks.find(t => t.text === "写周报").folderId === workId);

  // 返回文件夹列表
  await page.click("#backToFolders");
  check("返回按钮回到文件夹页", (await tab()) === "folders");
  check("回到文件夹页后列表可见", await page.evaluate(() =>
    getComputedStyle(document.querySelector(".sidebar")).display !== "none"));

  // 行内重命名，不应跳走
  await clickFolderButton("工作", ".folder-edit");
  await fillModal("工作2");
  data = await stored();
  check("行内按钮能重命名文件夹",
    data.folders.some(f => f.id === workId && f.name === "工作2"),
    JSON.stringify(data.folders.map(f => f.name)));
  check("重命名不会离开文件夹页", (await tab()) === "folders");
  check("重命名后仍保持选中", (await activeFolder()) === "工作2");

  // 再次点文件夹进入，确认新名字生效
  await clickFolder("工作2");
  check("重命名后能进入新名字的文件夹", (await tab()) === "tasks" &&
    await page.evaluate(() => document.querySelector("#folderTitle").textContent === "工作2"));
  check("任务页仍只显示该文件夹的任务",
    (await visibleTasks()).length === 1 && (await visibleTasks())[0].includes("写周报"),
    (await visibleTasks()).join(" | "));

  // 返回后行内删除，不应跳走
  await page.click("#backToFolders");
  await clickFolderButton("工作2", ".folder-delete");
  await confirmModal();
  data = await stored();
  check("行内按钮能删除文件夹", !data.folders.some(f => f.id === workId));
  check("删除不会离开文件夹页", (await tab()) === "folders");
  check("删除后任务回到未分类",
    data.tasks.find(t => t.text === "写周报").folderId === "",
    data.tasks.find(t => t.text === "写周报").folderId);

  // 未分类可以进入并看到任务
  await clickFolder("未分类");
  check("进入未分类能看到原任务", (await tab()) === "tasks" &&
    (await visibleTasks()).some(t => t.includes("写周报")),
    (await visibleTasks()).join(" | "));

  // 返回按钮是唯一需要的页面切换
  await page.click("#backToFolders");
  check("返回按钮回到任务列表页", (await tab()) === "folders");
  await clickFolder("未分类");
  check("再次进入任务页仍然可用", (await tab()) === "tasks");

  // 刷新后回到任务列表页
  await page.reload({ waitUntil: "load" });
  check("刷新后回到任务列表页", (await tab()) === "folders");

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
