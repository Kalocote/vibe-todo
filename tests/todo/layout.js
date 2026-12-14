const puppeteer = require("puppeteer-core");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];

function check(name, ok, extra) {
  results.push({ name, ok, extra });
}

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

  const date = offset => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  const enterTasks = () => page.evaluate(() => {
    const btn = [...document.querySelectorAll("#folderChips .folder-item")]
      .find(b => (b.querySelector(".folder-name") || b).textContent === "全部任务");
    if (!btn) throw new Error("找不到「全部」任务列表");
    btn.click();
  });

  await page.goto(`http://127.0.0.1:${port}/todo.html`, { waitUntil: "load" });
  await page.evaluate(tasks => {
    localStorage.setItem("vibe-todo-tasks", JSON.stringify(tasks));
    localStorage.setItem("vibe-theme", "light");
  }, [
    { id: "1", text: "交季度报告", done: false, priority: "high", due: date(-1) },
    { id: "2", text: "给妈妈打电话", done: false, priority: "medium", due: date(0) },
    { id: "3", text: "整理下载文件夹", done: false, priority: "low", due: "" },
    { id: "4", text: "看完设计系统文档", done: false, priority: "high", due: date(3) },
    { id: "5", text: "买牛奶", done: true, priority: "medium", due: "" },
  ]);

  for (const viewport of [{ width: 1200, height: 900, name: "桌面" }, { width: 390, height: 844, name: "手机" }]) {
    await page.setViewport({ width: viewport.width, height: viewport.height, deviceScaleFactor: 2 });
    await page.reload({ waitUntil: "load" });
    if (viewport.name === "手机") {
      await enterTasks();
    }

    const layout = await page.evaluate(() => {
      const doc = document.documentElement;
      const row = document.querySelector(".add-row");
      const firstLi = document.querySelector("#taskList li");
      return {
        overflow: doc.scrollWidth - window.innerWidth,
        addRowRight: row.getBoundingClientRect().right,
        viewportRight: window.innerWidth,
        rowFits: row.scrollWidth <= row.clientWidth + 1,
        liFits: firstLi.scrollWidth <= firstLi.clientWidth + 1,
        listWidth: firstLi.getBoundingClientRect().width,
      };
    });

    check(`${viewport.name}：页面没有横向滚动`, layout.overflow <= 0, `溢出 ${layout.overflow}px`);
    check(`${viewport.name}：添加行没有溢出`, layout.rowFits);
    check(`${viewport.name}：任务行没有溢出`, layout.liFits);
    check(`${viewport.name}：任务行占满卡片宽度`, layout.listWidth > (viewport.width === 390 ? 250 : 500));
  }

  // 搜索展开后：桌面与手机都不溢出、控件不重叠
  for (const viewport of [{ width: 1200, height: 900, name: "桌面" }, { width: 390, height: 844, name: "手机" }]) {
    await page.setViewport({ width: viewport.width, height: viewport.height, deviceScaleFactor: 2 });
    await page.reload({ waitUntil: "load" });
    if (viewport.name === "手机") {
      await enterTasks();
    }
    await page.click("#searchToggle");
    await new Promise(resolve => setTimeout(resolve, 450));

    const s = await page.evaluate(() => {
      const doc = document.documentElement;
      const input = document.querySelector("#searchInput").getBoundingClientRect();
      const icon = document.querySelector("#searchToggle").getBoundingClientRect();
      const sel = document.querySelector("#priorityFilter").getBoundingClientRect();
      const panel = document.querySelector(".add-panel").getBoundingClientRect();
      return {
        overflow: doc.scrollWidth - window.innerWidth,
        inputWidth: input.width,
        inputVisible: getComputedStyle(document.querySelector("#searchInput")).opacity === "1",
        selectVisible: sel.width > 0 && sel.right <= window.innerWidth,
        iconBeforeInput: icon.right <= input.left + 1,
        panelVisible: panel.width > 0 && panel.top < window.innerHeight,
        tabbarGone: !document.querySelector(".tabbar"),
      };
    });

    check(`${viewport.name}：搜索展开后没有横向滚动`, s.overflow <= 0, `溢出 ${s.overflow}px`);
    check(`${viewport.name}：搜索框可见且足够宽`, s.inputVisible && s.inputWidth > 80, `${Math.round(s.inputWidth)}px`);
    check(`${viewport.name}：图标与输入框不重叠`, s.iconBeforeInput);
    check(`${viewport.name}：底部导航已移除`, s.tabbarGone);
    if (viewport.name === "桌面") {
      check("桌面：优先级筛选仍可见", s.selectVisible);
    } else {
      check("手机：添加任务区可见", s.panelVisible);
    }
  }

  // 深色模式
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 2 });
  await page.evaluate(() => localStorage.setItem("vibe-theme", "dark"));
  await page.reload({ waitUntil: "load" });
  const dark = await page.evaluate(() => ({
    bodyDark: document.body.classList.contains("dark"),
    bg: getComputedStyle(document.body).backgroundColor,
  }));
  check("深色模式生效", dark.bodyDark && dark.bg === "rgb(0, 0, 0)", dark.bg);

  // 逾期颜色
  await page.evaluate(() => localStorage.setItem("vibe-theme", "light"));
  await page.reload({ waitUntil: "load" });
  const colors = await page.evaluate(() => {
    const chip = document.querySelector(".due-chip.overdue");
    return {
      hasOverdue: Boolean(chip),
      color: chip ? getComputedStyle(chip).color : "",
      fontWeight: chip ? getComputedStyle(chip).fontWeight : "",
    };
  });
  check("逾期日期显示为红色", colors.hasOverdue && colors.color === "rgb(255, 59, 48)", colors.color);
  check("逾期日期加粗", colors.fontWeight === "600" || colors.fontWeight === "bold", colors.fontWeight);

  // 撤销提示条不超出屏幕
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.reload({ waitUntil: "load" });
  await enterTasks();
  await page.evaluate(() => {
    const li = [...document.querySelectorAll("#taskList li")]
      .find(el => el.textContent.includes("整理下载文件夹"));
    [...li.querySelectorAll("button")].find(b => b.textContent === "删除").click();
  });
  const toast = await page.evaluate(() => {
    const el = document.querySelector("#toast");
    const rect = el.getBoundingClientRect();
    const panel = document.querySelector(".add-panel").getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      viewport: window.innerWidth,
      visible: !el.hidden,
      panelTop: panel.top,
      panelBottom: panel.bottom,
      panelHeight: Math.round(panel.height),
    };
  });
  check("手机上撤销提示完整可见",
    toast.visible && toast.left >= 0 && toast.right <= toast.viewport,
    `${Math.round(toast.left)}–${Math.round(toast.right)} / ${toast.viewport}`);
  check("手机上撤销提示不遮挡添加区",
    toast.bottom <= toast.panelTop - 4 || toast.top >= toast.panelBottom + 4,
    `提示 ${Math.round(toast.top)}–${Math.round(toast.bottom)} / 添加区 ${Math.round(toast.panelTop)}–${Math.round(toast.panelBottom)}`);
  check("手机添加区收起时只有一行",
    toast.panelHeight < 110,
    `高度 ${toast.panelHeight}px`);

  // 手机端：默认文件夹列表，进入任务后靠返回切换
  await page.evaluate(() => {
    localStorage.setItem("vibe-todo-folders", JSON.stringify([
      { id: "f1", name: "工作" },
      { id: "f2", name: "生活" },
      { id: "f3", name: "一个很长很长的任务列表名字" },
    ]));
  });
  await page.reload({ waitUntil: "load" });

  const defaultTab = await page.evaluate(() => ({
    tab: document.body.dataset.tab,
    mainVisible: getComputedStyle(document.querySelector(".todo-main")).display !== "none",
    sideVisible: getComputedStyle(document.querySelector(".sidebar")).display !== "none",
    tabbarGone: !document.querySelector(".tabbar"),
  }));
  check("手机：默认进入任务列表",
    defaultTab.tab === "folders" && defaultTab.sideVisible && !defaultTab.mainVisible,
    `${defaultTab.tab} / 任务区 ${defaultTab.mainVisible} / 侧栏 ${defaultTab.sideVisible}`);
  check("手机：底部导航已移除", defaultTab.tabbarGone);

  const titleMargin = await page.evaluate(() => {
    const h1 = document.querySelector(".todo-head h1").getBoundingClientRect();
    return { left: h1.left, right: window.innerWidth - h1.right };
  });
  check("手机：大标题左右有页边距",
    titleMargin.left >= 20 && titleMargin.right >= 20,
    `左 ${Math.round(titleMargin.left)} / 右 ${Math.round(titleMargin.right)}`);

  const folderLayout = await page.evaluate(() => {
    const doc = document.documentElement;
    const nav = document.querySelector(".folder-nav");
    return {
      overflow: doc.scrollWidth - window.innerWidth,
      barFits: nav.scrollWidth <= nav.clientWidth + 1,
      chipRows: nav.getBoundingClientRect().height,
    };
  });
  check("手机：多个文件夹不横向溢出",
    folderLayout.overflow <= 0 && folderLayout.barFits,
    `溢出 ${folderLayout.overflow}px`);

  // 手机上每行直接给重命名和删除按钮，不用先选中
  const folderButtons = await page.evaluate(() => {
    const row = [...document.querySelectorAll("#folderChips .folder-row")]
      .find(r => r.querySelector(".folder-name").textContent === "工作");
    const edit = row.querySelector(".folder-edit");
    const remove = row.querySelector(".folder-delete");
    return {
      editVisible: getComputedStyle(edit).display !== "none",
      deleteVisible: getComputedStyle(remove).opacity !== "0",
    };
  });
  check("手机：文件夹行有重命名和删除按钮",
    folderButtons.editVisible && folderButtons.deleteVisible,
    `重命名 ${folderButtons.editVisible} / 删除 ${folderButtons.deleteVisible}`);

  // 点文件夹进入任务页
  await page.evaluate(() => {
    [...document.querySelectorAll("#folderChips .folder-item")]
      .find(b => (b.querySelector(".folder-name") || b).textContent === "工作").click();
  });
  const taskPage = await page.evaluate(() => {
    const crumbs = document.querySelector(".mobile-crumbs");
    return {
      tab: document.body.dataset.tab,
      mainVisible: getComputedStyle(document.querySelector(".todo-main")).display !== "none",
      sideVisible: getComputedStyle(document.querySelector(".sidebar")).display !== "none",
      title: document.querySelector("#folderTitle").textContent,
      backVisible: getComputedStyle(crumbs).display !== "none" &&
        document.querySelector("#backToFolders").getBoundingClientRect().width > 0,
    };
  });
  check("手机：点文件夹进入对应任务",
    taskPage.tab === "tasks" && taskPage.mainVisible &&
    !taskPage.sideVisible && taskPage.title === "工作",
    `${taskPage.tab} / 标题 ${taskPage.title} / 侧栏 ${taskPage.sideVisible}`);
  check("手机：任务页显示返回和文件夹名", taskPage.backVisible);

  // 返回文件夹列表
  await page.click("#backToFolders");
  check("手机：返回按钮回到任务列表", await page.evaluate(() =>
    document.body.dataset.tab === "folders" &&
    getComputedStyle(document.querySelector(".sidebar")).display !== "none" &&
    getComputedStyle(document.querySelector(".todo-main")).display === "none"));

  // 任务很多时，添加区仍然吸在屏幕底部
  await page.evaluate(() => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      id: "many-" + i,
      text: "批量任务 " + i,
      done: false,
      priority: "medium",
      due: "",
      repeat: "none",
      seriesId: "many-" + i,
      folderId: "f1",
      order: i,
    }));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify(many));
  });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => {
    [...document.querySelectorAll("#folderChips .folder-item")]
      .find(b => (b.querySelector(".folder-name") || b).textContent === "工作").click();
  });
  const sticky = await page.evaluate(() => {
    const panel = document.querySelector(".add-panel");
    const rect = panel.getBoundingClientRect();
    return {
      position: getComputedStyle(panel).position,
      bottom: rect.bottom,
      viewport: window.innerHeight,
      scrollHeight: document.documentElement.scrollHeight,
    };
  });
  check("手机：任务很多时添加区吸在底部",
    sticky.position === "sticky" &&
    Math.abs(sticky.bottom - sticky.viewport) < 2 &&
    sticky.scrollHeight > sticky.viewport,
    `${sticky.position} / 底 ${Math.round(sticky.bottom)} / 视口 ${sticky.viewport}`);

  // 中间宽度：641 / 768 / 820 应该走单栏，821 回到双栏
  for (const width of [641, 768, 820]) {
    await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => {
      const all = [...document.querySelectorAll("#folderChips .folder-item")]
        .find(b => (b.querySelector(".folder-name") || b).textContent === "全部任务");
      if (all) all.click();
    });
    const narrow = await page.evaluate(() => {
      const q = s => document.querySelector(s);
      const rect = s => q(s).getBoundingClientRect();
      const main = rect(".todo-main");
      const row = rect(".add-row");
      const options = q("#addOptions");
      const panel = rect(".add-panel");
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        headHidden: getComputedStyle(q(".page-head")).display === "none",
        mainWidth: Math.round(main.width),
        addRowHeight: Math.round(row.height),
        optionsHidden: getComputedStyle(options).display === "none",
        panelHeight: Math.round(panel.height),
        firstTop: Math.round(rect("#taskList li").top),
        h1: getComputedStyle(q(".page-head h1")).fontSize,
      };
    });
    check(`${width}px：单栏且没有横向滚动`,
      narrow.overflow <= 0 && narrow.mainWidth > width - 100,
      `主区 ${narrow.mainWidth} / 溢出 ${narrow.overflow}`);
    check(`${width}px：任务页隐藏大标题`,
      narrow.headHidden && narrow.firstTop < 260,
      `隐藏 ${narrow.headHidden} / 首条 ${narrow.firstTop}`);
    check(`${width}px：添加区默认收起成一行`,
      narrow.addRowHeight < 60 && narrow.optionsHidden && narrow.panelHeight < 110,
      `行 ${narrow.addRowHeight} / 面板 ${narrow.panelHeight}`);
  }

  await page.setViewport({ width: 821, height: 900, deviceScaleFactor: 1 });
  await page.reload({ waitUntil: "load" });
  const wide = await page.evaluate(() => {
    const side = document.querySelector(".sidebar").getBoundingClientRect();
    const main = document.querySelector(".todo-main").getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      sideWidth: Math.round(side.width),
      gap: Math.round(main.left - side.right),
      mainWidth: Math.round(main.width),
      twoColumns: main.left > side.right,
    };
  });
  check("821px：回到左右双栏",
    wide.overflow <= 0 && wide.twoColumns && wide.sideWidth === 240 && wide.gap > 10,
    `侧栏 ${wide.sideWidth} / 间距 ${wide.gap} / 主区 ${wide.mainWidth}`);

  // 手机"选项"展开后，添加区变高但仍不溢出，提示条自动上移
  await page.setViewport({ width: 768, height: 900, deviceScaleFactor: 1 });
  await page.reload({ waitUntil: "load" });
  await page.evaluate(() => {
    const all = [...document.querySelectorAll("#folderChips .folder-item")]
      .find(b => (b.querySelector(".folder-name") || b).textContent === "全部任务");
    if (all) all.click();
  });
  await page.click("#addOptionsBtn");
  await new Promise(resolve => setTimeout(resolve, 100));
  const opened = await page.evaluate(() => {
    const q = s => document.querySelector(s);
    const panel = q(".add-panel").getBoundingClientRect();
    const options = q("#addOptions");
    const ids = ["#prioritySelect", "#dueInput", "#repeatSelect"];
    showToast("展开选项测试", "撤销", () => {});
    const toast = q("#toast").getBoundingClientRect();
    return {
      expanded: q("#addOptionsBtn").getAttribute("aria-expanded"),
      optionsVisible: getComputedStyle(options).display === "flex",
      controlsVisible: ids.every(id => q(id).getBoundingClientRect().width > 40),
      panelHeight: Math.round(panel.height),
      toastBottom: toast.bottom,
      panelTop: panel.top,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  check("768px：选项能展开并显示三个控件",
    opened.expanded === "true" && opened.optionsVisible && opened.controlsVisible,
    `展开 ${opened.expanded} / 控件可见 ${opened.controlsVisible}`);
  check("选项展开后高度可控且不溢出",
    opened.panelHeight < 180 && opened.overflow <= 0,
    `面板 ${opened.panelHeight} / 溢出 ${opened.overflow}`);
  check("选项展开后提示条仍在添加区上方",
    opened.toastBottom <= opened.panelTop - 4,
    `提示底 ${Math.round(opened.toastBottom)} / 添加区顶 ${Math.round(opened.panelTop)}`);

  // 桌面端是左右布局：侧栏在左，任务区在右
  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 2 });
  await page.reload({ waitUntil: "load" });
  const desktopTabs = await page.evaluate(() => ({
    tabbarGone: !document.querySelector(".tabbar"),
    mainVisible: getComputedStyle(document.querySelector(".todo-main")).display !== "none",
    sideVisible: getComputedStyle(document.querySelector(".sidebar")).display !== "none",
  }));
  check("桌面：没有底部导航且两块都显示",
    desktopTabs.tabbarGone && desktopTabs.mainVisible && desktopTabs.sideVisible,
    `导航 ${desktopTabs.tabbarGone} / 任务区 ${desktopTabs.mainVisible} / 侧栏 ${desktopTabs.sideVisible}`);
  const desktopSplit = await page.evaluate(() => {
    const side = document.querySelector(".sidebar").getBoundingClientRect();
    const main = document.querySelector(".todo-main").getBoundingClientRect();
    return {
      sideRight: side.right, mainLeft: main.left,
      sideTop: side.top, mainTop: main.top,
      sideHeight: side.height, mainHeight: main.height,
    };
  });
  check("桌面：侧栏在左、任务区在右",
    desktopSplit.sideRight <= desktopSplit.mainLeft + 2 &&
    Math.abs(desktopSplit.sideTop - desktopSplit.mainTop) < 2,
    `侧栏右 ${Math.round(desktopSplit.sideRight)} / 任务左 ${Math.round(desktopSplit.mainLeft)}`);
  check("桌面：左右卡片等高",
    Math.abs(desktopSplit.sideHeight - desktopSplit.mainHeight) < 2,
    `侧栏 ${Math.round(desktopSplit.sideHeight)} / 任务 ${Math.round(desktopSplit.mainHeight)}`);

  const folderOrder = await page.evaluate(() => {
    const kids = [...document.querySelector("#folderChips").children];
    return {
      first: kids[0] ? kids[0].textContent : "",
      second: kids[1] ? kids[1].textContent : "",
      thirdIsSep: Boolean(kids[2] && kids[2].classList.contains("folder-sep")),
      labels: kids.filter(el => el.classList.contains("folder-row"))
        .map(el => (el.querySelector(".folder-name") || el).textContent),
    };
  });
  check("桌面：全部任务和未分类是平级内置视图",
    folderOrder.first.includes("全部任务") &&
    folderOrder.second.includes("未分类") &&
    folderOrder.thirdIsSep,
    folderOrder.labels.join(" / "));

  // 桌面一屏布局：任务列表再长，输入框和左栏底部入口也要保持可见
  await page.evaluate(() => {
    const tasks = Array.from({ length: 20 }, (_, i) => ({
      id: String(i + 1), text: "任务 " + (i + 1), done: i > 17,
      priority: "medium", due: "", folderId: "", repeat: "none", seriesId: String(i + 1),
    }));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify(tasks));
  });
  await page.reload({ waitUntil: "load" });

  const fixed = await page.evaluate(() => {
    const rect = s => {
      const b = document.querySelector(s).getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, height: b.height };
    };
    const list = document.querySelector("#taskList");
    const inner = document.querySelector(".sidebar-inner");
    showToast("固定高度测试", "撤销", () => {});
    const toast = document.querySelector("#toast").getBoundingClientRect();
    return {
      viewport: window.innerHeight,
      docHeight: document.documentElement.scrollHeight,
      list: rect("#taskList"),
      listScroll: list.scrollHeight,
      listClient: list.clientHeight,
      listOverflow: getComputedStyle(list).overflowY,
      add: rect(".add-panel"),
      head: rect(".list-head"),
      footer: rect(".todo-footer"),
      clearInFooter: document.querySelector(".todo-footer").contains(document.querySelector("#clearDone")),
      side: rect(".sidebar"),
      foot: rect(".sidebar-foot"),
      footPosition: getComputedStyle(document.querySelector(".sidebar-foot")).position,
      innerOverflow: getComputedStyle(inner).overflowY,
      innerScroll: inner.scrollHeight,
      innerClient: inner.clientHeight,
      toast: { top: toast.top, bottom: toast.bottom },
    };
  });
  check("桌面：页面固定一屏，不出现整页滚动",
    fixed.docHeight <= fixed.viewport + 1,
    `页面 ${fixed.docHeight} / 视口 ${fixed.viewport}`);
  check("桌面：任务列表在卡片内部滚动",
    fixed.listOverflow === "auto" && fixed.listScroll > fixed.listClient + 50,
    `${fixed.listOverflow} / 内容 ${fixed.listScroll} / 可视 ${fixed.listClient}`);
  check("桌面：任务很多时输入框仍然可见",
    fixed.add.top > 0 && fixed.add.bottom < fixed.viewport,
    `添加区 ${Math.round(fixed.add.top)}–${Math.round(fixed.add.bottom)} / 视口 ${fixed.viewport}`);
  check("桌面：统计和清除已完成并进标题行右侧",
    fixed.clearInFooter &&
    fixed.footer.top >= fixed.head.top - 2 &&
    fixed.footer.bottom <= fixed.list.top &&
    fixed.footer.left > fixed.head.left + 80,
    `标题行 ${Math.round(fixed.head.top)}–${Math.round(fixed.head.bottom)} / 统计区 ${Math.round(fixed.footer.top)}–${Math.round(fixed.footer.bottom)} / 列表顶 ${Math.round(fixed.list.top)}`);
  check("桌面：列表底部和添加区之间留出间距",
    fixed.add.top - fixed.list.bottom >= 12,
    `列表底 ${Math.round(fixed.list.bottom)} / 添加区顶 ${Math.round(fixed.add.top)} / 间距 ${Math.round(fixed.add.top - fixed.list.bottom)}px`);
  check("桌面：左栏筛选内部滚动",
    fixed.innerOverflow === "auto" && fixed.innerScroll > fixed.innerClient,
    `${fixed.innerOverflow} / 内容 ${fixed.innerScroll} / 可视 ${fixed.innerClient}`);
  check("桌面：用户和设置入口固定在左栏底部",
    Math.abs(fixed.side.bottom - fixed.foot.bottom - 22) < 2 &&
    fixed.foot.bottom <= fixed.viewport,
    `距卡片底 ${Math.round(fixed.side.bottom - fixed.foot.bottom)}px`);
  check("桌面：提示条停在添加区上方",
    fixed.toast.bottom <= fixed.add.top - 4,
    `提示底 ${Math.round(fixed.toast.bottom)} / 添加区顶 ${Math.round(fixed.add.top)}`);

  // 不同桌面窗口高度 + 长列表：输入框和左栏底部入口都要在视口内
  for (const vp of [
    { width: 1200, height: 900 },
    { width: 1024, height: 768 },
    { width: 1280, height: 600 },
  ]) {
    await page.setViewport({ ...vp, deviceScaleFactor: 1 });
    await page.reload({ waitUntil: "load" });
    const size = `${vp.width}×${vp.height}`;
    const state = await page.evaluate(() => {
      const rect = s => {
        const b = document.querySelector(s).getBoundingClientRect();
        return { top: b.top, bottom: b.bottom };
      };
      const list = document.querySelector("#taskList");
      return {
        vh: window.innerHeight,
        docH: document.documentElement.scrollHeight,
        add: rect(".add-panel"),
        foot: rect(".sidebar-foot"),
        listOverflow: getComputedStyle(list).overflowY,
        listScroll: list.scrollHeight,
        listClient: list.clientHeight,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    check(`桌面 ${size}：整页固定，输入框在视口内`,
      state.docH <= state.vh + 1 &&
      state.add.top > 0 && state.add.bottom < state.vh &&
      state.overflowX <= 0,
      `页面 ${state.docH}/${state.vh} / 输入 ${Math.round(state.add.top)}–${Math.round(state.add.bottom)} / 横向 ${state.overflowX}`);
    check(`桌面 ${size}：左栏底部入口在视口内`,
      state.foot.bottom <= state.vh &&
      state.listOverflow === "auto" && state.listScroll > state.listClient,
      `入口底 ${Math.round(state.foot.bottom)} / 视口 ${state.vh}`);

    const afterScroll = await page.evaluate(() => {
      const list = document.querySelector("#taskList");
      list.scrollTop = list.scrollHeight;
      const b = document.querySelector(".add-panel").getBoundingClientRect();
      return {
        top: b.top,
        bottom: b.bottom,
        scrollTop: list.scrollTop,
        vh: window.innerHeight,
      };
    });
    check(`桌面 ${size}：列表滚到底后输入框仍可见`,
      afterScroll.scrollTop > 0 &&
      afterScroll.top > 0 && afterScroll.bottom < afterScroll.vh,
      `滚动 ${Math.round(afterScroll.scrollTop)} / 输入 ${Math.round(afterScroll.top)}–${Math.round(afterScroll.bottom)}`);
  }

  // 窄屏/手机 + 长列表：整页会滚动，但左下入口要一直可见
  await page.evaluate(() => {
    localStorage.setItem("vibe-todo-folders", JSON.stringify(
      Array.from({ length: 14 }, (_, i) => ({ id: "nf" + (i + 1), name: "任务列表 " + (i + 1) }))
    ));
    localStorage.setItem("vibe-todo-tasks", JSON.stringify(
      Array.from({ length: 20 }, (_, i) => ({
        id: "nt" + (i + 1), text: "窄屏任务 " + (i + 1), done: false,
        priority: "medium", due: "", folderId: "", repeat: "none", seriesId: "nt" + (i + 1),
      }))
    ));
  });
  for (const vp of [
    { width: 820, height: 700, name: "窄屏 820×700" },
    { width: 768, height: 600, name: "窄屏 768×600" },
    { width: 390, height: 844, name: "手机 390×844" },
  ]) {
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.width < 500 });
    await page.reload({ waitUntil: "load" });
    const before = await page.evaluate(() => {
      const f = document.querySelector(".sidebar-foot").getBoundingClientRect();
      const inner = document.querySelector(".sidebar-inner");
      return {
        vh: window.innerHeight,
        docH: document.documentElement.scrollHeight,
        footTop: f.top, footBottom: f.bottom,
        footPosition: getComputedStyle(document.querySelector(".sidebar-foot")).position,
        sidebarShown: document.querySelector(".sidebar").getBoundingClientRect().height > 0,
        innerOverflow: getComputedStyle(inner).overflowY,
      };
    });
    check(`${vp.name}：列表超过一屏时整页可滚动`,
      before.docH > before.vh + 20 && before.sidebarShown,
      `页面 ${before.docH} / 视口 ${before.vh}`);
    check(`${vp.name}：进入页面时左下入口已固定在视口底部`,
      before.footPosition === "sticky" &&
      before.footTop >= 0 && before.footBottom <= before.vh + 1 &&
      before.footBottom > before.vh - 130,
      `${before.footPosition} / 入口 ${Math.round(before.footTop)}–${Math.round(before.footBottom)} / 视口 ${before.vh}`);

    const after = await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      const f = document.querySelector(".sidebar-foot").getBoundingClientRect();
      return { scrollY: window.scrollY, vh: window.innerHeight, footTop: f.top, footBottom: f.bottom };
    });
    check(`${vp.name}：滚到页面底部后左下入口仍在视口内`,
      after.scrollY > 0 && after.footTop >= 0 && after.footBottom <= after.vh + 1,
      `滚动 ${Math.round(after.scrollY)} / 入口 ${Math.round(after.footTop)}–${Math.round(after.footBottom)} / 视口 ${after.vh}`);
  }

  // 桌面宽度稳定：不能因为任务文字长短而变宽变窄，导航和内容左右对齐
  const widths = [];
  for (const vw of [1200, 1440, 1920]) {
    await page.setViewport({ width: vw, height: 900, deviceScaleFactor: 1 });
    for (const long of [false, true]) {
      await page.evaluate(flag => {
        localStorage.setItem("vibe-todo-tasks", JSON.stringify([{
          id: "w" + (flag ? "l" : "s"),
          text: flag ? "这是一条特别长的任务名字，用来确认主栏宽度不会被文字撑开，也不会把右边操作按钮挤出卡片" : "短任务",
          done: false, priority: "high", due: "2026-12-20", folderId: "", repeat: "weekly", seriesId: "w",
        }]));
      }, long);
      await page.reload({ waitUntil: "load" });
      widths.push(await page.evaluate(() => {
        const wrap = document.querySelector(".wrap").getBoundingClientRect();
        const top = document.querySelector(".topbar-inner").getBoundingClientRect();
        return {
          wrapW: Math.round(wrap.width), wrapL: Math.round(wrap.left),
          topW: Math.round(top.width), topL: Math.round(top.left),
          overflowX: document.documentElement.scrollWidth - window.innerWidth,
        };
      }));
    }
  }
  check("桌面：页面宽度不随任务文字长短变化",
    widths.length === 6 &&
    widths[0].wrapW === widths[1].wrapW &&
    widths[2].wrapW === widths[3].wrapW &&
    widths[4].wrapW === widths[5].wrapW,
    widths.map(w => w.wrapW).join(" "));
  check("桌面：页面随窗口变宽，但最宽 1240px",
    widths.every((w, i) => w.wrapW === [1080, 1080, 1240, 1240, 1240, 1240][i]),
    widths.map(w => `${w.wrapW}`).join(" / "));
  check("桌面：导航和内容同宽且左右对齐",
    widths.every(w => w.topW === w.wrapW && Math.abs(w.topL - w.wrapL) <= 1 && w.overflowX <= 0),
    widths.map(w => `${w.wrapW}|${w.topW}`).join(" "));

  await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 2 });
  await page.reload({ waitUntil: "load" });

  // 添加区在列表之后，且各控件圆角一致
  const addRow = await page.evaluate(() => {
    const list = document.querySelector("#taskList");
    const panel = document.querySelector(".add-panel").getBoundingClientRect();
    const ids = ["#taskInput", "#prioritySelect", "#dueInput", "#repeatSelect"];
    const radii = ids.map(id => getComputedStyle(document.querySelector(id)).borderRadius);
    const heights = ids.map(id => Math.round(document.querySelector(id).getBoundingClientRect().height));
    const afterList = list.nextElementSibling;
    return {
      panelAfterList: Boolean(afterList) &&
        ((afterList.classList.contains("add-panel")) ||
         (afterList.classList.contains("todo-footer") &&
          afterList.nextElementSibling &&
          afterList.nextElementSibling.classList.contains("add-panel"))),
      panelVisible: panel.width > 0 && panel.top < window.innerHeight,
      placeholder: document.querySelector("#taskInput").placeholder,
      hasAddButton: Boolean(document.querySelector("#addBtn")),
      radii,
      heights,
    };
  });
  check("添加区紧跟任务列表",
    addRow.panelAfterList && addRow.panelVisible,
    `列表后 ${addRow.panelAfterList} / 可见 ${addRow.panelVisible}`);
  check("添加区没有单独按钮，回车即可添加",
    !addRow.hasAddButton && addRow.placeholder === "添加任务",
    `按钮 ${addRow.hasAddButton} / 文案 ${addRow.placeholder}`);
  check("添加区各控件圆角一致",
    new Set(addRow.radii).size === 1, addRow.radii.join(" / "));
  check("添加区各控件高度一致",
    new Set(addRow.heights).size === 1, addRow.heights.join(" / "));

  await browser.close();
  server.close();

  for (const r of results) {
    console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
  }
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} 项通过`);
  process.exit(failed === 0 ? 0 : 1);
})();
