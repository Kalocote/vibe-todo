// 最小 lint：只抓真正的语法/引用错误，不强制改现有 Apple 风格写法。
const browserGlobals = [
    "window", "document", "localStorage", "sessionStorage", "console",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval",
    "requestAnimationFrame", "cancelAnimationFrame", "navigator", "location",
    "getComputedStyle", "alert", "URL", "File", "Blob", "crypto",
    "StorageEvent", "DragEvent", "KeyboardEvent", "MouseEvent", "DataTransfer", "Event", "Storage",
    "HTMLAnchorElement", "CSS", "ResizeObserver", "FileReader",
    "HTMLElement", "Element", "Node", "fetch", "Response", "caches",
];

const nodeGlobals = ["require", "module", "exports", "__dirname", "__filename", "process", "Buffer"];

// app.js 的内部全局只在测试页里直接引用；页面代码自己声明了这些名字，不能同时当全局注入。
const appStateGlobals = [
    "draggedTaskId", "sortMode", "currentFolder", "editingId", "undoState", "toastTimer",
    "exportTasks", "saveSortMode", "reorderTask", "moveTaskToFolder", "showToast",
];

function globalsObject(names) {
    const result = {};
    for (const name of names) result[name] = "readonly";
    return result;
}

const baseGlobals = globalsObject(browserGlobals.concat(nodeGlobals));
const testGlobals = Object.assign({}, baseGlobals, globalsObject(appStateGlobals));

module.exports = [
    {
        ignores: [".venv/**", "**/node_modules/**", "测试下载/**"],
    },
    {
        files: ["**/*.js"],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: "script",
            globals: baseGlobals,
        },
        rules: {
            "no-dupe-keys": "error",
            "no-undef": "error",
            "no-unused-vars": ["error", { args: "none", caughtErrors: "none" }],
            "no-redeclare": "error",
            "no-self-assign": "error",
        },
    },
    {
        files: ["tests/todo/**/*.js"],
        languageOptions: { globals: testGlobals },
    },
    {
        files: ["sw.js"],
        languageOptions: { globals: globalsObject(["self", "caches"]) },
    },
];
