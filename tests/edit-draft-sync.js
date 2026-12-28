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
        { id: "f1", name: "列表甲" },
      ]));
      localStorage.setItem("vibe-todo-tasks", JSON.stringify([
        { id: "e1", text: "abcdefghij", done: false, priority: "medium", due: "2027-04-10", repeat: "none",
          seriesId: "e1", folderId: "f1", order: 0 },
        { id: "e2", text: "另一条任务", done: false, priority: "low", due: "", repeat: "none",
          seriesId: "e2", folderId: "", order: 1 },
      ]));
      localStorage.setItem("vibe-todo-sort", "manual");
      localStorage.setItem("vibe-theme", "light");
    });
    await page.reload({ waitUntil: "load" });

    async function pushRemoteTask(id, text, order) {
      await page.evaluate((rid, rtext, rorder) => {
        const mutate = (ts) => {
          ts.push({
            id: rid, text: rtext, done: false, priority: "low", due: "", repeat: "none",
            seriesId: rid, folderId: "", order: rorder,
          });
        };
        const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
        const tasks = JSON.parse(snap.tasks || "[]");
        mutate(tasks);
        snap.tasks = JSON.stringify(tasks);
        const next = JSON.stringify(snap);
        localStorage.setItem("vibe-todo-state", next);
        window.dispatchEvent(new StorageEvent("storage", {
          key: "vibe-todo-state", newValue: next, storageArea: localStorage,
        }));
      }, id, text, order);
      await sleep(60);
    }

    // 进入 e1 行内编辑：改文字并把光标放在中间（索引 3）
    await page.evaluate(() => {
      document.querySelector('li[data-id="e1"] .text')
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await sleep(40);
    await page.evaluate(() => {
      const input = document.querySelector('li[data-id="e1"] .edit-text');
      input.value = "abXcdefghij";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      input.setSelectionRange(3, 3);
    });

    await pushRemoteTask("r1", "远端任务一", 51);
    const afterTextSync = await page.evaluate(() => {
      const li = document.querySelector('li[data-id="e1"]');
      const input = li && li.querySelector(".edit-text");
      return {
        editing: Boolean(li && li.classList.contains("editing")),
        value: input ? input.value : null,
        focused: document.activeElement === input,
        start: input ? input.selectionStart : null,
        end: input ? input.selectionEnd : null,
      };
    });
    check("跨标签页同步后行内编辑不退出、未保存草稿文字保留",
      afterTextSync.editing && afterTextSync.value === "abXcdefghij" && afterTextSync.focused,
      JSON.stringify(afterTextSync));
    check("跨标签页同步后文字光标仍在原位置（3），不被强制跳到末尾",
      afterTextSync.start === 3 && afterTextSync.end === 3,
      JSON.stringify(afterTextSync));

    // 焦点放在优先级下拉框并改值，同步后焦点应留在优先级而不是被抢回文字框
    await page.evaluate(() => {
      const select = document.querySelector('li[data-id="e1"] select[aria-label="编辑优先级"]');
      select.value = "high";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      select.focus();
    });
    await pushRemoteTask("r2", "远端任务二", 52);
    const afterSelectSync = await page.evaluate(() => {
      const active = document.activeElement;
      const row = document.querySelector('li[data-id="e1"]');
      return {
        label: active && active.getAttribute("aria-label"),
        value: active && active.value,
        textDraft: row.querySelector(".edit-text").value,
      };
    });
    check("焦点在优先级下拉框时同步：焦点留在优先级且草稿优先级保留",
      afterSelectSync.label === "编辑优先级" && afterSelectSync.value === "high" &&
      afterSelectSync.textDraft === "abXcdefghij",
      JSON.stringify(afterSelectSync));

    // 焦点放在「保存」按钮上同步，焦点不应被抢回文字框
    await page.evaluate(() => {
      const saveBtn = [...document.querySelectorAll('li[data-id="e1"] .edit-form button')]
        .find(b => b.textContent === "保存");
      saveBtn.focus();
    });
    await pushRemoteTask("r3", "远端任务三", 53);
    const afterBtnSync = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        isSaveButton: Boolean(active && active.tagName === "BUTTON" && active.textContent === "保存"),
        activeText: active ? active.textContent || active.value : null,
      };
    });
    check("焦点在编辑行「保存」按钮时同步：焦点不被抢回文字输入框",
      afterBtnSync.isSaveButton, JSON.stringify(afterBtnSync));

    // 触发「内容不能为空」校验错误后同步：报错与 aria 关联不丢
    await page.evaluate(() => {
      const input = document.querySelector('li[data-id="e1"] .edit-text');
      input.value = "   ";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await sleep(30);
    await pushRemoteTask("r4", "远端任务四", 54);
    const afterErrorSync = await page.evaluate(() => {
      const li = document.querySelector('li[data-id="e1"]');
      const input = li.querySelector(".edit-text");
      const err = li.querySelector(".edit-error");
      return {
        editing: li.classList.contains("editing"),
        errorHidden: err.hidden,
        errorText: err.textContent,
        invalid: input.getAttribute("aria-invalid"),
        describedBy: input.getAttribute("aria-describedby"),
        focused: document.activeElement === input,
        value: input.value,
      };
    });
    check("空内容报错后发生跨标签页同步：红字提示、aria-invalid 与焦点全部保留",
      afterErrorSync.editing && !afterErrorSync.errorHidden &&
      afterErrorSync.errorText.includes("不能为空") &&
      afterErrorSync.invalid === "true" && afterErrorSync.describedBy === "editError" &&
      afterErrorSync.focused && afterErrorSync.value === "   ",
      JSON.stringify(afterErrorSync));

    // 重新输入有效内容 -> 错误立即清掉；再同步错误不复活；保存后文字与优先级一起落盘
    await page.evaluate(() => {
      const input = document.querySelector('li[data-id="e1"] .edit-text');
      input.value = "ab恢复cd";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await pushRemoteTask("r5", "远端任务五", 55);
    const recovered = await page.evaluate(() => {
      const li = document.querySelector('li[data-id="e1"]');
      const input = li.querySelector(".edit-text");
      return {
        errorHidden: li.querySelector(".edit-error").hidden,
        invalid: input.getAttribute("aria-invalid"),
        value: input.value,
      };
    });
    check("重新输入有效文字后再次同步：错误不复活、草稿不丢",
      recovered.errorHidden === true && recovered.invalid === "false" &&
      recovered.value === "ab恢复cd",
      JSON.stringify(recovered));

    await page.evaluate(() => {
      const saveBtn = [...document.querySelectorAll('li[data-id="e1"] .edit-form button')]
        .find(b => b.textContent === "保存");
      saveBtn.click();
    });
    await sleep(80);
    const saved = await page.evaluate(() => {
      const t1 = JSON.parse(window.VibeStore.getState().tasks).find(t => t.id === "e1");
      return { text: t1.text, priority: t1.priority, editing: Boolean(document.querySelector("#taskList .editing")) };
    });
    check("同步后保存编辑：新文字与之前改选的优先级一起写入存储并退出编辑",
      saved.text === "ab恢复cd" && saved.priority === "high" && !saved.editing,
      JSON.stringify(saved));

    // 既有契约：正在编辑的任务被别的标签页删除时，退出编辑
    await page.evaluate(() => {
      document.querySelector('li[data-id="e2"] .text')
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      const input = document.querySelector('li[data-id="e2"] .edit-text');
      input.value = "会被打断的草稿";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.evaluate(() => {
      const snap = JSON.parse(localStorage.getItem("vibe-todo-state"));
      const tasks = JSON.parse(snap.tasks).filter(t => t.id !== "e2");
      snap.tasks = JSON.stringify(tasks);
      const next = JSON.stringify(snap);
      localStorage.setItem("vibe-todo-state", next);
      window.dispatchEvent(new StorageEvent("storage", {
        key: "vibe-todo-state", newValue: next, storageArea: localStorage,
      }));
    });
    await sleep(80);
    const deletedRemote = await page.evaluate(() => ({
      editingRow: Boolean(document.querySelector('li[data-id="e2"].editing')),
      anyEditor: Boolean(document.querySelector("#taskList .edit-text")),
    }));
    check("正在编辑的任务被其他标签页删除时仍正常退出编辑",
      !deletedRemote.editingRow && !deletedRemote.anyEditor, JSON.stringify(deletedRemote));

    check("edit-draft-sync：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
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
