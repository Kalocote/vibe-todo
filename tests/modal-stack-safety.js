const helpers = require("./helpers.js");

const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  const { server, port } = await helpers.startServer();
  const browser = await helpers.launchBrowser();
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });

    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-folders", JSON.stringify([
        { id: "fOld", name: "原有列表" },
      ]));
      localStorage.setItem("vibe-todo-tasks", JSON.stringify([
        { id: "old1", text: "原有任务一", done: false, priority: "medium", due: "", repeat: "none",
          seriesId: "old1", folderId: "fOld", order: 0 },
        { id: "old2", text: "原有任务二", done: false, priority: "high", due: "2027-03-01", repeat: "none",
          seriesId: "old2", folderId: "", order: 1 },
      ]));
      localStorage.setItem("vibe-todo-sort", "manual");
      localStorage.setItem("vibe-theme", "light");
    });
    await page.reload({ waitUntil: "load" });

    const modalSnapshot = () => page.evaluate(() => {
      const checked = document.querySelector('#modalChoices input[type="radio"]:checked');
      return {
        open: !document.querySelector("#modal").hidden,
        title: document.querySelector("#modalTitle").textContent,
        checked: checked ? checked.value : null,
        focusedValue: document.activeElement && document.activeElement.tagName === "INPUT"
          ? document.activeElement.value : null,
        focusedChecked: Boolean(document.activeElement && document.activeElement.checked),
      };
    });

    // 1) 真实导入确认框：默认是「合并」，叠一个上层提示再关掉后仍是合并，直接点开始导入必须走合并
    await page.evaluate(() => {
      const payload = {
        format: "vibe-portfolio",
        version: 2,
        folders: [{ id: "fImp", name: "导入列表" }],
        tasks: [{ id: "impNew", text: "导入的新任务", done: false, priority: "low",
          due: "", repeat: "none", seriesId: "impNew", folderId: "fImp", order: 0 }],
      };
      window.importTasks(new File([JSON.stringify(payload)], "fake-import.json", { type: "application/json" }));
    });
    await sleep(200);

    const before = await modalSnapshot();
    check("前置：导入确认弹窗打开且默认选中「合并」",
      before.open && before.title === "导入任务" && before.checked === "merge",
      JSON.stringify(before));

    await page.evaluate(() => { window.TodoUI.showAlert("上层提示", "用来压栈的假提示"); });
    await sleep(60);
    await page.click("#modalOk");
    await sleep(80);

    const afterAlert = await modalSnapshot();
    check("叠放上层提示并确定关闭后，导入方式仍选中「合并」",
      afterAlert.open && afterAlert.title === "导入任务" && afterAlert.checked === "merge",
      JSON.stringify(afterAlert));
    check("弹窗恢复后焦点回到选中的「合并」单选框，不漂到第一项「替换」",
      afterAlert.focusedValue === "merge" && afterAlert.focusedChecked,
      JSON.stringify(afterAlert));

    await page.click("#modalOk");
    await sleep(200);
    const afterImport = await page.evaluate(() => {
      const tasks = JSON.parse(window.VibeStore.getState().tasks || "[]");
      const folders = JSON.parse(window.VibeStore.getState().folders || "[]");
      return {
        modalHidden: document.querySelector("#modal").hidden,
        taskIds: tasks.map(t => t.id).sort(),
        folderIds: folders.map(f => f.id).sort(),
      };
    });
    check("弹窗压栈后点「开始导入」实际执行合并：原任务与原列表保留、新任务追加",
      afterImport.modalHidden &&
      afterImport.taskIds.join(",") === "impNew,old1,old2" &&
      afterImport.folderIds.join(",") === "fImp,fOld",
      JSON.stringify(afterImport));

    // 2) 用户手动改选非默认项：压栈恢复不能退回代码里的默认值
    await page.evaluate(() => {
      window.__choiceResult = "pending";
      window.TodoUI.askChoice(
        "测试选择",
        "请选择一项",
        [
          { value: "opt-a", name: "甲方案", desc: "默认项" },
          { value: "opt-b", name: "乙方案", desc: "手动改选" },
        ],
        "确定",
        "opt-a",
        "测试选项"
      ).then(value => { window.__choiceResult = value; });
    });
    await sleep(60);
    await page.click('#modalChoices input[type="radio"][value="opt-b"]');
    await page.evaluate(() => { window.TodoUI.showAlert("第二层提示", "Escape 关闭"); });
    await sleep(60);
    await page.keyboard.press("Escape");
    await sleep(80);

    const restoredCustom = await modalSnapshot();
    check("手动改选「乙方案」后经 Escape 关闭上层弹窗，仍保留手动选择与焦点",
      restoredCustom.open && restoredCustom.title === "测试选择" &&
      restoredCustom.checked === "opt-b" && restoredCustom.focusedValue === "opt-b",
      JSON.stringify(restoredCustom));

    await page.click("#modalCancel");
    await sleep(80);
    const cancelState = await page.evaluate(() => ({
      modalHidden: document.querySelector("#modal").hidden,
      result: window.__choiceResult,
    }));
    check("下层弹窗点「取消」仍按取消语义返回 false 并关闭弹窗",
      cancelState.modalHidden && cancelState.result === false,
      JSON.stringify(cancelState));

    // 3) 文本输入弹窗：压栈恢复保留草稿文字与光标选区
    await page.evaluate(() => { window.TodoUI.askText("修改名称", "abcdef", ""); });
    await sleep(60);
    await page.evaluate(() => {
      const input = document.querySelector("#modalInput");
      input.focus();
      input.value = "abXYZcd";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.setSelectionRange(5, 5);
      window.TodoUI.showAlert("第三层提示", "检查输入草稿");
    });
    await sleep(60);
    await page.click("#modalOk");
    await sleep(80);
    const inputRestored = await page.evaluate(() => {
      const input = document.querySelector("#modalInput");
      return {
        title: document.querySelector("#modalTitle").textContent,
        value: input.value,
        focused: document.activeElement === input,
        start: input.selectionStart,
        end: input.selectionEnd,
      };
    });
    check("输入弹窗压栈恢复后草稿文字、光标位置与焦点一起保留",
      inputRestored.title === "修改名称" && inputRestored.value === "abXYZcd" &&
      inputRestored.focused && inputRestored.start === 5 && inputRestored.end === 5,
      JSON.stringify(inputRestored));
    await page.click("#modalCancel");
    await sleep(60);

    check("modal-stack-safety：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
  } finally {
    await helpers.closeBrowser(browser);
    server.close();
  }

  const failed = results.filter(r => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length) process.exitCode = 1;
})().catch(e => { console.error(e); process.exit(2); });
