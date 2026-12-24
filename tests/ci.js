const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

// 1. package.json / package-lock.json 名称必须一致，否则 npm ci 会报错
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
const lock = JSON.parse(fs.readFileSync(path.join(__dirname, "package-lock.json"), "utf8"));
const lockRootName = lock.packages && lock.packages[""] && lock.packages[""].name;
check("package.json 与 package-lock.json 名称一致",
  pkg.name === lock.name && pkg.name === lockRootName,
  `${pkg.name} / ${lock.name} / ${lockRootName}`);

// 2. 工作流里的 Chrome 路径要和 Linux runner 实际安装位置兼容
const workflowPath = path.join(ROOT, ".github", "workflows", "todo-tests.yml");
const yaml = fs.readFileSync(workflowPath, "utf8");
check("CI 使用 google-chrome-stable 路径",
  yaml.includes("/usr/bin/google-chrome-stable"), "CHROME_PATH 应指向 ubuntu runner 自带的 Chrome");

// 2b. site-pages 会检查独立站入口，CI 的 push/PR 触发路径也要跟着覆盖
const pathBlocks = [...yaml.matchAll(/^ {4}paths:\n((?: {6}- .+\n?)+)/gm)].map(m => m[1]);
const requiredPaths = [
  "todo.html", "index.html", "style.css", "theme.js", "storage.js",
  "manifest.webmanifest", "sw.js", "pwa.js", "icons/**",
  "todo/**", "tests/**", ".github/workflows/**",
];
check("工作流里有两个 paths 清单（push 与 pull_request）",
  pathBlocks.length === 2, String(pathBlocks.length));
for (const block of pathBlocks) {
  const missing = requiredPaths.filter(p =>
    !block.includes(`- "${p}"`) && !block.includes(`- ${p}`));
  check("CI paths 覆盖独立站入口与待办文件",
    missing.length === 0, missing.join(","));
}

// 3. 依赖桌面 hover/pointer 媒体特性的测试，要显式模拟桌面环境
//    headless Chrome 在 CI 上不一定默认是 hover:hover + pointer:fine
const needsDesktopMedia = ["design-details.js"];
for (const name of needsDesktopMedia) {
  const text = fs.readFileSync(path.join(__dirname, name), "utf8");
  check(`${name} 覆盖桌面 hover 环境（CI 回退样式）`,
    text.includes("addStyleTag") && text.includes(".task-action") && text.includes("opacity: 0 !important"),
    "headless CI 可能不支持 hover/pointer 媒体特性，需要回退样式保证可测");
}

const failed = results.filter(r => !r.ok);
for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
process.exit(failed.length === 0 ? 0 : 1);
