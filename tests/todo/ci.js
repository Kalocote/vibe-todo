const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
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

// 3. 依赖桌面 hover/pointer 媒体特性的测试，要显式模拟桌面环境
//    headless Chrome 在 CI 上不一定默认是 hover:hover + pointer:fine
const needsDesktopMedia = ["design-details.js"];
for (const name of needsDesktopMedia) {
  const text = fs.readFileSync(path.join(__dirname, name), "utf8");
  check(`${name} 显式模拟桌面 hover/pointer 媒体特性`,
    text.includes("Emulation.setEmulatedMedia") && text.includes('"hover"') && text.includes('"pointer"'),
    "避免 CI 默认无 hover 导致样式断言误报");
  check(`${name} 设置 media: screen（避免无媒体类型导致查询不匹配）`,
    /Emulation\.setEmulatedMedia[\s\S]*media:\s*["']screen["']/.test(text),
    "CI 的 headless Chrome 需要显式声明 screen");
}

const failed = results.filter(r => !r.ok);
for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.extra ? " → " + r.extra : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
process.exit(failed.length === 0 ? 0 : 1);
