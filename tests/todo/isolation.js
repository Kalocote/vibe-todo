const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];
function check(name, ok, extra) {
    results.push({ name, ok: Boolean(ok), extra });
}

const suites = [
    "layout.js",
    "features.js",
    "mobile.js",
    "improvements.js",
    "drag.js",
    "order.js",
    "design-details.js",
    "viewport-contrast.js",
    "due-labels.js",
    "edit-and-cancel.js",
    "auto-generated-move.js",
    "narrow-layout.js",
    "storage-unavailable.js",
    "import-export.js",
    "accessibility.js",
    "logic-and-css.js",
    "site-pages.js",
    "import-limits.js",
    "import-failures.js",
    "ci-config.js",
    "search-debounce.js",
    "search-shortcut.js",
    "contrast-colors.js",
    "modal-a11y.js",
    "profile-modal.js",
    "import-undo.js",
    "undo-colors.js",
    "keyed-render.js",
    "render-focus.js",
    "smart-view.js",
    "import-default.js",
    "script-order.js",
    "counts-undo.js",
    "reset-filters.js",
    "drag-invalid.js",
    "drag-unclassified.js",
    "drag-order.js",
    "order-sync.js",
    "toast-timers.js",
    "import-series-id.js",
    "corrupt-sync.js",
    "duplicate-ids.js",
    "theme-sync.js",
    "replace-folders.js",
    "atomic-state.js",
    "filter-results.js",
    "ci.js",
    "css-hygiene.js",
];

// 1. todo 专属逻辑有固定位置
const logicPath = path.join(ROOT, "todo", "logic.js");
check("todo/logic.js 存在", fs.existsSync(logicPath), logicPath);
check("根目录不再有 todo-logic.js", !fs.existsSync(path.join(ROOT, "todo-logic.js")));

let logic = null;
try {
    logic = require(logicPath);
} catch (error) {
    check("todo/logic.js 可以在 Node 里加载", false, error.message);
}
check("todo/logic.js 暴露三个纯函数", Boolean(
    logic &&
    typeof logic.normalizeTask === "function" &&
    typeof logic.nextDueInfo === "function" &&
    typeof logic.sortTasks === "function"
));

const page = fs.readFileSync(path.join(ROOT, "todo.html"), "utf8");
check("todo.html 从 todo/logic.js 加载逻辑",
    page.includes('src="todo/logic.js"') && !page.includes('src="todo-logic.js"'));
check("todo.html 从 todo/app.js 加载交互逻辑",
    page.includes('src="todo/app.js"') && !/<script>\s*\n\s*const input/.test(page));

// 2. 测试目录自带依赖和入口
const packagePath = path.join(__dirname, "package.json");
const pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"));
check("测试包有 npm test 入口", pkg.scripts && pkg.scripts.test === "node run-all.js",
    JSON.stringify(pkg.scripts));
check("测试包声明 puppeteer-core",
    pkg.dependencies && pkg.dependencies["puppeteer-core"] === "24.43.1",
    JSON.stringify(pkg.dependencies));
check("package-lock.json 已入库", fs.existsSync(path.join(__dirname, "package-lock.json")));

// 3. 所有回归套件都在仓库里
const missing = suites.filter(name => !fs.existsSync(path.join(__dirname, name)));
check(`${suites.length} 个回归套件都在 tests/todo`, missing.length === 0, missing.join(","));

const runner = fs.readFileSync(path.join(__dirname, "run-all.js"), "utf8");
const missingFromRunner = suites.filter(name => !runner.includes(`"${name}"`));
check("run-all.js 包含所有回归套件", missingFromRunner.length === 0, missingFromRunner.join(","));

// 4. 测试不绑死某台电脑的用户目录
const homePath = os.homedir();
const scripts = fs.readdirSync(__dirname).filter(name => name.endsWith(".js"));
const hardcoded = scripts.filter(name => {
    if (name === "isolation.js") return false;
    return fs.readFileSync(path.join(__dirname, name), "utf8").includes(homePath);
});
check("测试脚本没有硬编码用户目录", hardcoded.length === 0, hardcoded.join(","));

// 5. 依赖和说明文件不会漏进提交
const ignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
check(".gitignore 忽略 node_modules", /(^|\n)node_modules\/?(\n|$)/.test(ignore));
check("测试目录有说明文件", fs.existsSync(path.join(__dirname, "README.md")));

const failed = results.filter(item => !item.ok);
for (const item of results) {
    const extra = item.extra ? " → " + item.extra : "";
    console.log(`${item.ok ? "✅" : "❌"} ${item.name}${extra}`);
}
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
process.exit(failed.length === 0 ? 0 : 1);
