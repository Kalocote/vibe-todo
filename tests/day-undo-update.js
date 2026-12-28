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

    // 可控假时钟：页面启动在本地 2027-01-10（周日）23:59:58.5，午夜刷新定时器约 2.5 秒后触发
    await page.evaluateOnNewDocument(() => {
      const RealDate = Date;
      const realStart = RealDate.now();
      const fakeStart = new RealDate(2027, 0, 10, 23, 59, 58, 500).getTime();
      window.__fakeAdvanceMs = 0;
      function nowFakeMs() {
        return fakeStart + (RealDate.now() - realStart) + window.__fakeAdvanceMs;
      }
      function FakeDate(...args) {
        if (new.target) {
          return args.length === 0 ? new RealDate(nowFakeMs()) : new RealDate(...args);
        }
        return RealDate.apply(this, args);
      }
      FakeDate.prototype = RealDate.prototype;
      FakeDate.now = nowFakeMs;
      FakeDate.UTC = RealDate.UTC;
      FakeDate.parse = RealDate.parse;
      window.Date = FakeDate;
    });

    await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem("vibe-todo-folders", "[]");
      localStorage.setItem("vibe-todo-tasks", JSON.stringify([
        { id: "t1", text: "周日到期任务", done: false, priority: "medium", due: "2027-01-10", repeat: "none",
          seriesId: "t1", folderId: "", order: 0 },
        { id: "t2", text: "周一到期任务", done: false, priority: "medium", due: "2027-01-11", repeat: "none",
          seriesId: "t2", folderId: "", order: 1 },
        { id: "t3", text: "周六逾期任务", done: false, priority: "medium", due: "2027-01-09", repeat: "none",
          seriesId: "t3", folderId: "", order: 2 },
        { id: "t4", text: "周二到期任务", done: false, priority: "medium", due: "2027-01-12", repeat: "none",
          seriesId: "t4", folderId: "", order: 3 },
        { id: "t5", text: "周三到期任务", done: false, priority: "medium", due: "2027-01-13", repeat: "none",
          seriesId: "t5", folderId: "", order: 4 },
      ]));
      localStorage.setItem("vibe-todo-sort", "manual");
      localStorage.setItem("vibe-theme", "light");
    });
    await page.reload({ waitUntil: "load" });

    const dayState = () => page.evaluate(() => {
      const chip = id => {
        const el = document.querySelector(`li[data-id="${id}"] .due-chip`);
        return el ? { text: el.textContent, cls: el.className } : null;
      };
      const count = name => {
        const el = document.querySelector(`[data-smart-count="${name}"]`);
        return el ? el.textContent : null;
      };
      return {
        today: window.TodoLogic.todayString(),
        hint: document.querySelector("#hint").textContent,
        todayCount: count("today"),
        weekCount: count("week"),
        c1: chip("t1"), c2: chip("t2"), c4: chip("t4"), c5: chip("t5"),
      };
    });

    const initial = await dayState();
    check("午夜前口径正确：今天 1 项、本周 2 项、逾期 1 项、t1 显示「今天到期」",
      initial.today === "2027-01-10" && initial.todayCount === "1" &&
      initial.weekCount === "2" && initial.hint.includes("逾期 1") &&
      initial.c1 && initial.c1.text === "今天到期",
      JSON.stringify(initial));

    // 推进假时钟到 2027-01-11 凌晨，不做任何点击/重绘，等页面自己的午夜定时器触发
    await page.evaluate(() => { window.__fakeAdvanceMs += 10000; });
    await sleep(3200);
    const afterMidnightTimer = await dayState();
    check("跨午夜定时器自动刷新：t2 变「今天到期」、t1 变逾期、本周计数与提示区一起更新",
      afterMidnightTimer.today === "2027-01-11" &&
      afterMidnightTimer.c2 && afterMidnightTimer.c2.text === "今天到期" &&
      afterMidnightTimer.c1 && afterMidnightTimer.c1.text === "逾期 01/10" &&
      afterMidnightTimer.c1.cls.includes("overdue") &&
      afterMidnightTimer.hint.includes("逾期 2") &&
      afterMidnightTimer.todayCount === "1" &&
      afterMidnightTimer.weekCount === "3",
      JSON.stringify(afterMidnightTimer));

    // 页面隐藏期间又过一天，重新可见（visibilitychange）时刷新
    await page.evaluate(() => {
      window.__fakeAdvanceMs += 24 * 60 * 60 * 1000;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await sleep(60);
    const afterVisibility = await dayState();
    check("跨天后重新可见（visibilitychange）自动刷新：t4 变「今天到期」",
      afterVisibility.today === "2027-01-12" &&
      afterVisibility.c4 && afterVisibility.c4.text === "今天到期",
      JSON.stringify(afterVisibility));

    // 合盖睡眠后窗口重新获得焦点（focus）时也检查跨天
    await page.evaluate(() => {
      window.__fakeAdvanceMs += 24 * 60 * 60 * 1000;
      window.dispatchEvent(new Event("focus"));
    });
    await sleep(60);
    const afterFocus = await dayState();
    check("跨天后窗口重新聚焦（focus）自动刷新：t5 变「今天到期」",
      afterFocus.today === "2027-01-13" &&
      afterFocus.c5 && afterFocus.c5.text === "今天到期",
      JSON.stringify(afterFocus));

    // 前进后退缓存恢复（pageshow）且跨天时同样刷新
    await page.evaluate(() => {
      window.__fakeAdvanceMs += 24 * 60 * 60 * 1000;
      window.dispatchEvent(new Event("pageshow"));
    });
    await sleep(60);
    const afterPageShow = await dayState();
    check("跨天后 pageshow 恢复页面时重绘行内徽章与提示区",
      afterPageShow.today === "2027-01-14" &&
      afterPageShow.c5 && afterPageShow.c5.text === "逾期 01/13" &&
      afterPageShow.hint.includes("逾期 5"),
      JSON.stringify(afterPageShow));

    // ---------- Cmd/Ctrl+Z 撤销快捷键 ----------
    const undoKeyState = () => page.evaluate(() => ({
      storedIds: JSON.parse(window.VibeStore.getState().tasks || "[]").map(t => t.id).sort(),
      hasUndo: typeof undoState !== "undefined" && undoState !== null,
      toastHidden: document.querySelector("#toast").hidden,
    }));

    function pressZ(init, selector) {
      return page.evaluate((opts, sel) => {
        const target = sel ? document.querySelector(sel) : (document.activeElement || document.body);
        if (!target) return { prevented: false, missingTarget: true };
        const ev = new KeyboardEvent("keydown", Object.assign({
          key: "z", bubbles: true, cancelable: true,
        }, opts));
        target.dispatchEvent(ev);
        return { prevented: ev.defaultPrevented };
      }, init, selector || null);
    }

    // 删除 t2，再用 Cmd+Z 撤销
    await page.evaluate(() => {
      document.activeElement && document.activeElement.blur();
      document.querySelector('li[data-id="t2"] .task-action.delete').click();
    });
    await sleep(50);
    const deletedForCmd = await undoKeyState();
    const cmdRes = await pressZ({ metaKey: true });
    await sleep(60);
    const afterCmdZ = await undoKeyState();
    afterCmdZ.prevented = cmdRes.prevented;
    check("非输入区按 Cmd+Z：拦截默认行为并撤销刚才的删除、收起撤销提示",
      !deletedForCmd.storedIds.includes("t2") && deletedForCmd.hasUndo &&
      afterCmdZ.prevented && afterCmdZ.storedIds.includes("t2") &&
      !afterCmdZ.hasUndo && afterCmdZ.toastHidden,
      JSON.stringify({ deletedForCmd, afterCmdZ }));

    // 输入框 / 弹窗 / Shift / 输入法组词时绝不抢撤销
    await page.evaluate(() => {
      document.activeElement && document.activeElement.blur();
      document.querySelector('li[data-id="t3"] .task-action.delete').click();
    });
    await sleep(50);

    await page.focus("#taskInput");
    const inInput = await pressZ({ ctrlKey: true }, "#taskInput");
    await page.evaluate(() => {
      document.querySelector("#taskInput").value = "abc";
      document.querySelector("#taskInput").focus();
    });
    const inInputWithText = await pressZ({ metaKey: true }, "#taskInput");

    await page.click("#settingsBtn");
    await sleep(60);
    const inModal = await pressZ({ ctrlKey: true }, "#modalOk");
    await page.click("#modalOk");
    await sleep(60);

    const withShift = await pressZ({ metaKey: true, shiftKey: true, key: "Z" }, "#settingsBtn");
    const composing = await pressZ({ ctrlKey: true, isComposing: true }, "#settingsBtn");
    await sleep(60);
    const guarded = await undoKeyState();
    check("输入框、下拉框、弹窗、Shift+Z 与输入法组词时不触发全局撤销快捷键",
      !inInput.prevented && !inInputWithText.prevented && !inModal.prevented &&
      !withShift.prevented && !composing.prevented &&
      !guarded.storedIds.includes("t3") && guarded.hasUndo,
      JSON.stringify({ inInput, inInputWithText, inModal, withShift, composing, guarded }));

    // 普通按钮聚焦（非输入控件）时 Ctrl+Z 可以撤销
    const ctrlRes = await pressZ({ ctrlKey: true }, "#settingsBtn");
    await sleep(60);
    const afterCtrlZ = await undoKeyState();
    afterCtrlZ.prevented = ctrlRes.prevented;
    check("普通按钮聚焦时按 Ctrl+Z 同样能撤销删除",
      afterCtrlZ.prevented && afterCtrlZ.storedIds.includes("t3") && !afterCtrlZ.hasUndo,
      JSON.stringify(afterCtrlZ));

    // ---------- PWA 更新提示不抢撤销 ----------
    await page.evaluate(() => {
      window.TodoUI.hideToast();
      document.activeElement && document.activeElement.blur();
      document.querySelector('li[data-id="t1"] .task-action.delete').click();
    });
    await sleep(50);
    const duringUndo = await page.evaluate(() => {
      const msg = new MessageEvent("message", { data: { type: "VIBE_UPDATE_READY" } });
      navigator.serviceWorker.dispatchEvent(msg);
      navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "VIBE_UPDATE_READY" } }));
      return {
        hasUndo: undoState !== null,
        toastHidden: document.querySelector("#toast").hidden,
        toastText: document.querySelector("#toastText").textContent,
        actionText: document.querySelector("#toastAction").textContent,
        actionHidden: document.querySelector("#toastAction").hidden,
        t1Present: JSON.parse(window.VibeStore.getState().tasks).some(t => t.id === "t1"),
      };
    });
    check("撤销倒计时中收到 PWA 更新消息：不清撤销、不覆盖「撤销」按钮",
      duringUndo.hasUndo && !duringUndo.toastHidden &&
      duringUndo.toastText.includes("已删除") && duringUndo.actionText === "撤销" &&
      !duringUndo.actionHidden && !duringUndo.t1Present,
      JSON.stringify(duringUndo));

    const clickResult = await page.evaluate(() => {
      const btn = document.querySelector("#toastAction");
      if (!btn || btn.hidden || btn.textContent !== "撤销") return { clicked: false };
      btn.click();
      return {
        clicked: true,
        t1Restored: JSON.parse(window.VibeStore.getState().tasks).some(t => t.id === "t1"),
        hasUndo: undoState !== null,
        toastHidden: document.querySelector("#toast").hidden,
        toastText: document.querySelector("#toastText").textContent,
        actionText: document.querySelector("#toastAction").textContent,
      };
    });
    check("点击撤销恢复任务后，排队的 PWA 更新提示自动补上",
      clickResult.clicked && clickResult.t1Restored && !clickResult.hasUndo &&
      !clickResult.toastHidden && clickResult.toastText === "已更新到新版本" &&
      clickResult.actionText === "刷新页面",
      JSON.stringify(clickResult));

    // 自然等到撤销倒计时结束，更新提示也应补上
    await page.evaluate(() => {
      window.TodoUI.hideToast();
      document.querySelector('li[data-id="t4"] .task-action.delete').click();
      navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "VIBE_UPDATE_READY" } }));
    });
    await sleep(60);
    const beforeExpire = await page.evaluate(() => ({
      hasUndo: undoState !== null,
      toastText: document.querySelector("#toastText").textContent,
    }));
    await sleep(5600);
    const afterExpire = await page.evaluate(() => ({
      hasUndo: undoState !== null,
      toastHidden: document.querySelector("#toast").hidden,
      toastText: document.querySelector("#toastText").textContent,
      actionText: document.querySelector("#toastAction").textContent,
      t4Deleted: !JSON.parse(window.VibeStore.getState().tasks).some(t => t.id === "t4"),
    }));
    check("撤销倒计时自然结束后，排队的更新提示自动补上且不自动回滚任务",
      beforeExpire.hasUndo && beforeExpire.toastText.includes("已删除") &&
      !afterExpire.hasUndo && afterExpire.t4Deleted &&
      !afterExpire.toastHidden && afterExpire.toastText === "已更新到新版本" &&
      afterExpire.actionText === "刷新页面",
      JSON.stringify({ beforeExpire, afterExpire }));

    // 无撤销占用时收到更新消息，立即给出刷新入口（既有契约不变）
    await page.evaluate(() => {
      window.TodoUI.hideToast();
      navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "VIBE_UPDATE_READY" } }));
    });
    await sleep(40);
    const idleNotice = await page.evaluate(() => ({
      toastHidden: document.querySelector("#toast").hidden,
      toastText: document.querySelector("#toastText").textContent,
      actionText: document.querySelector("#toastAction").textContent,
      actionHidden: document.querySelector("#toastAction").hidden,
    }));
    check("无撤销占用时收到更新消息：立即显示「已更新到新版本 / 刷新页面」",
      !idleNotice.toastHidden && idleNotice.toastText === "已更新到新版本" &&
      idleNotice.actionText === "刷新页面" && !idleNotice.actionHidden,
      JSON.stringify(idleNotice));

    check("day-undo-update：没有未捕获 JS 错误", pageErrors.length === 0, pageErrors.join(" | "));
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
