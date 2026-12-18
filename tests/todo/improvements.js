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
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));

  const url = `http://127.0.0.1:${port}/todo.html`;
  const stored = () => page.evaluate(() => ({
    tasks: JSON.parse(localStorage.getItem("vibe-todo-tasks") || "[]"),
    folders: JSON.parse(localStorage.getItem("vibe-todo-folders") || "[]"),
  }));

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

  const seed = () => page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("vibe-todo-folders", JSON.stringify([
      { id: "f-work", name: "工作" },
      { id: "f-life", name: "生活" },
    ]));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify([
      { id: "t1", text: "任务一", done: false, priority: "medium", due: "", repeat: "none", seriesId: "t1", order: 0, folderId: "f-work" },
      { id: "t2", text: "任务二", done: false, priority: "medium", due: "", repeat: "none", seriesId: "t2", order: 1, folderId: "f-work" },
      { id: "t3", text: "任务三", done: true, priority: "medium", due: "", repeat: "none", seriesId: "t3", order: 2, folderId: "" },
    ]));
  });

  await page.goto(url, { waitUntil: "load" });
  await seed();
  await page.reload({ waitUntil: "load" });

  // ========== 自定义弹窗 ==========
  await page.click("#folderChips .folder-new");
  await waitModal();
  check("新建任务列表用页面内弹窗", await page.evaluate(() =>
    !document.querySelector("#modal").hidden &&
    document.querySelector("#modalInput") !== null));
  check("弹窗打开时输入框自动聚焦", await page.evaluate(() =>
    document.activeElement === document.querySelector("#modalInput")));
  await page.keyboard.press("Escape");
  check("Esc 能关闭弹窗", await page.evaluate(() =>
    document.querySelector("#modal").hidden));
  check("取消后不会新建任务列表", (await stored()).folders.length === 2);

  await page.click("#folderChips .folder-new");
  await fillModal("新列表");
  let data = await stored();
  check("弹窗确定后能新建任务列表", data.folders.some(f => f.name === "新列表"));

  // 改名时输入框预填旧名字
  await page.evaluate(() => {
    const row = [...document.querySelectorAll("#folderChips .folder-row")]
      .find(r => r.querySelector(".folder-name").textContent === "工作");
    row.querySelector(".folder-edit").click();
  });
  await waitModal();
  check("重命名弹窗预填原名", await page.evaluate(() =>
    document.querySelector("#modalInput").value === "工作"));
  await page.keyboard.press("Escape");

  // 新建会选中新列表，切回全部再测任务操作
  await page.evaluate(() => {
    [...document.querySelectorAll("#folderChips .folder-item")]
      .find(b => (b.querySelector(".folder-name") || b).textContent === "全部任务").click();
  });

  // ========== 撤销恢复完整状态 ==========
  await page.evaluate(() => {
    const row = [...document.querySelectorAll("#taskList li")]
      .find(li => li.textContent.includes("任务一"));
    [...row.querySelectorAll("button")].find(b => b.textContent === "删除").click();
  });
  await page.waitForFunction(() => !document.querySelector("#toast").hidden);
  check("删除后任务消失", (await stored()).tasks.length === 2);
  await page.click("#toastAction");
  data = await stored();
  check("撤销删除后任务回来", data.tasks.length === 3 && data.tasks.some(t => t.id === "t1"));
  check("撤销删除后顺序没乱", data.tasks.map(t => t.id).join(",") === "t1,t2,t3",
    data.tasks.map(t => t.id).join(","));

  await page.evaluate(() => {
    const row = [...document.querySelectorAll("#folderChips .folder-row")]
      .find(r => r.querySelector(".folder-name").textContent === "工作");
    row.querySelector(".folder-delete").click();
  });
  await waitModal();
  await page.click("#modalOk");
  data = await stored();
  check("删除任务列表后任务回到未分类",
    !data.folders.some(f => f.id === "f-work") &&
    data.tasks.filter(t => t.folderId === "").length === 3);
  await page.click("#toastAction");
  data = await stored();
  check("撤销删除后任务列表回来", data.folders.some(f => f.id === "f-work"));
  check("撤销删除后任务归属回来",
    data.tasks.find(t => t.id === "t1").folderId === "f-work");

  // 清除已完成 + 搜索条件，一起恢复
  await page.evaluate(() => {
    document.querySelector("#searchInput").value = "任务";
    document.querySelector("#searchInput").dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("#clearDone").click();
  });
  await page.waitForFunction(() => !document.querySelector("#toast").hidden);
  check("清除已完成生效", (await stored()).tasks.length === 2);
  await page.click("#toastAction");
  data = await stored();
  check("撤销清除后已完成任务回来", data.tasks.length === 3);
  check("撤销后搜索关键词仍在", await page.evaluate(() =>
    document.querySelector("#searchInput").value === "任务"));

  // 导入确认框取消时，不改动现有数据
  const beforeCancel = (await stored()).tasks.length;
  await page.evaluate(() => {
    const payload = {
      format: "vibe-todo",
      version: 2,
      folders: [],
      tasks: [{ text: "不该导入", done: false, priority: "low" }],
    };
    window.importTasks(new File([JSON.stringify(payload)], "cancel.json", { type: "application/json" }));
  });
  await waitModal();
  check("导入前会先确认", await page.evaluate(() =>
    document.querySelector("#modalMessage").textContent.includes("导入")));
  await page.click("#modalCancel");
  check("取消导入不改动任务", (await stored()).tasks.length === beforeCancel);

  // ========== 导入后重置临时状态 ==========
  await page.evaluate(() => {
    currentFolder = "f-gone";
    sortMode = "manual";
    editingId = "t1";
    draggedTaskId = "t1";
    document.querySelector("#taskList li").classList.add("drop-before");
  });
  await page.evaluate(() => {
    const payload = {
      format: "vibe-todo",
      version: 2,
      folders: [{ id: "f-new", name: "新导入" }],
      tasks: [{ text: "导入任务", done: false, priority: "high", folderId: "f-new" }],
    };
    window.importTasks(new File([JSON.stringify(payload)], "tasks.json", { type: "application/json" }));
  });
  await waitModal();
  await page.click('#modalChoices input[value="replace"]');
  await page.click("#modalOk");
  await page.waitForFunction(() =>
    document.querySelector("#toastText").textContent.includes("已导入"));
  check("导入后清掉编辑状态", await page.evaluate(() => editingId === null));
  check("导入后清掉拖拽状态", await page.evaluate(() => draggedTaskId === null));
  check("导入后清掉旧的撤销快照，换成导入撤销", await page.evaluate(() =>
    undoState !== null && !undoState.snapshot.tasks.some(t => t.text === "导入任务")));
  check("导入后当前列表失效回到全部", await page.evaluate(() => currentFolder === "all"),
    await page.evaluate(() => currentFolder));
  check("导入后页面没有残留拖拽标记", await page.evaluate(() =>
    document.querySelectorAll(".drop-before, .drop-after, .drop-target").length === 0));
  check("导入后没有残留编辑表单", await page.evaluate(() =>
    document.querySelectorAll(".edit-form").length === 0));

  // ========== 顺序紧凑 & 移动列表 ==========
  await seed();
  await page.evaluate(() => {
    sortMode = "manual";
    saveSortMode();
  });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => {
    for (let i = 0; i < 80; i++) reorderTask("t1", "t2", i % 2 === 0);
  });
  data = await stored();
  const orders = data.tasks.map(t => t.order).sort((a, b) => a - b);
  check("多次拖动后 order 仍是整数", orders.every(Number.isInteger), JSON.stringify(orders));
  check("多次拖动后 order 重新编号", orders.join(",") === "0,1,2", JSON.stringify(orders));

  await page.evaluate(() => moveTaskToFolder("t1", "f-life"));
  data = await stored();
  const moved = data.tasks.find(t => t.id === "t1");
  check("移到其他列表后归属正确", moved.folderId === "f-life");
  const unfinished = data.tasks.filter(t => !t.done).sort((a, b) => a.order - b.order);
  check("移到其他列表后排在未完成末尾",
    unfinished[unfinished.length - 1].id === "t1",
    unfinished.map(t => t.id).join(","));
  check("移动后 order 仍紧凑", data.tasks.map(t => t.order).sort((a, b) => a - b).join(",") === "0,1,2");

  // ========== 键盘调整顺序 ==========
  await seed();
  await page.reload({ waitUntil: "load" });
  check("拖拽手柄是可聚焦按钮", await page.evaluate(() => {
    const handle = document.querySelector('#taskList li[data-id="t1"] .drag-handle');
    return handle && handle.tagName === "BUTTON" &&
      handle.getAttribute("aria-label").includes("调整") &&
      handle.getAttribute("aria-hidden") === null;
  }));
  await page.focus('#taskList li[data-id="t1"] .drag-handle');
  await page.keyboard.press("ArrowDown");
  data = await stored();
  check("方向键能调整任务顺序",
    data.tasks.slice().sort((a, b) => a.order - b.order).map(t => t.id).join(",") === "t2,t1,t3",
    data.tasks.slice().sort((a, b) => a.order - b.order).map(t => t.id).join(","));
  check("方向键调整后自动切手动", await page.evaluate(() =>
    localStorage.getItem("vibe-todo-sort") === "manual"));
  check("调整后焦点仍在手柄上", await page.evaluate(() => {
    const active = document.activeElement;
    return active && active.classList.contains("drag-handle") &&
      active.closest("li").dataset.id === "t1";
  }));
  await page.keyboard.press("ArrowUp");
  data = await stored();
  check("方向键能往回调整",
    data.tasks.slice().sort((a, b) => a.order - b.order).map(t => t.id).join(",") === "t1,t2,t3");

  // ========== 导入导出收进设置 ==========
  await page.click("#settingsBtn");
  await waitModal();
  const dataActions = await page.evaluate(() => {
    const settings = document.querySelector("#modalSettings");
    const importBtn = document.querySelector("#importBtn");
    const exportBtn = document.querySelector("#exportBtn");
    const clearBtn = document.querySelector("#clearDone");
    const footer = document.querySelector(".todo-footer");
    const list = document.querySelector("#taskList");
    return {
      visible: !settings.hidden,
      importInside: settings.contains(importBtn) && importBtn.getBoundingClientRect().width > 0,
      exportInside: settings.contains(exportBtn) && exportBtn.getBoundingClientRect().width > 0,
      clearOutside: !settings.contains(clearBtn) && clearBtn.getBoundingClientRect().width > 0,
      clearInFooter: footer.contains(clearBtn),
      footerAboveList: footer.getBoundingClientRect().bottom <= list.getBoundingClientRect().top + 1,
      footerButtons: [...footer.querySelectorAll("button")].map(b => b.id),
    };
  });
  check("导入和导出收进设置弹窗",
    dataActions.visible && dataActions.importInside && dataActions.exportInside,
    JSON.stringify(dataActions));
  check("清除已完成在标题行，不再在列表下方单独占一行",
    dataActions.clearOutside && dataActions.clearInFooter &&
    dataActions.footerAboveList && dataActions.footerButtons.join(",") === "clearDone",
    JSON.stringify(dataActions));
  await page.click("#modalOk");

  // ========== 空导出提示（从设置里导出） ==========
  await page.evaluate(() => localStorage.setItem("vibe-todo-tasks", "[]"));
  await page.reload({ waitUntil: "load" });
  await page.click("#settingsBtn");
  await waitModal();
  await page.click("#exportBtn");
  await page.waitForFunction(() => document.querySelector("#modalTitle").textContent === "没有可导出的任务");
  check("没有任务时导出给出提示", await page.evaluate(() =>
    document.querySelector("#modalTitle").textContent === "没有可导出的任务"));
  check("提示弹窗没有取消按钮", await page.evaluate(() =>
    document.querySelector("#modalCancel").hidden));
  await page.click("#modalOk");
  check("关闭提示后回到设置弹窗", await page.evaluate(() =>
    !document.querySelector("#modal").hidden &&
    document.querySelector("#modalTitle").textContent === "设置"));
  await page.click("#modalOk");
  check("关闭设置后弹窗消失", await page.evaluate(() =>
    document.querySelector("#modal").hidden));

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
  console.error(error);
  process.exit(1);
});
