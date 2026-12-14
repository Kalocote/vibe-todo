const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const results = [];
function check(name, ok, extra) { results.push({ name, ok: Boolean(ok), extra }); }

const workflow = path.join(ROOT, ".github", "workflows", "todo-tests.yml");
check("GitHub Actions 工作流文件存在", fs.existsSync(workflow), workflow);

let yaml = "";
if (fs.existsSync(workflow)) {
    yaml = fs.readFileSync(workflow, "utf8");
}

check("工作流会在 push 时运行", /\bpush\b/.test(yaml));
check("工作流会在 pull_request 时运行", /pull_request/.test(yaml));
check("工作流会安装 Node 依赖", /npm ci/.test(yaml), "应使用 npm ci 保证依赖一致");
check("工作流会运行 npm test", /npm test/.test(yaml));
check("工作流指定 tests/todo 目录", /tests\/todo/.test(yaml));
check("工作流设置 CHROME_PATH", /CHROME_PATH/.test(yaml));
check("工作流设置 PUPPETEER_ARGS（CI 需要 no-sandbox）", /PUPPETEER_ARGS/.test(yaml));

// 所有会启动浏览器的测试，都要支持 PUPPETEER_ARGS，
// 这样 CI 可以传 --no-sandbox，本地不传也不影响。
const browserTests = fs.readdirSync(__dirname)
    .filter(name => name.endsWith(".js"))
    .filter(name => {
        const text = fs.readFileSync(path.join(__dirname, name), "utf8");
        return text.includes("puppeteer.launch");
    });

const missingArgs = browserTests.filter(name => {
    const text = fs.readFileSync(path.join(__dirname, name), "utf8");
    return !text.includes("PUPPETEER_ARGS");
});
check("启动浏览器的测试都支持 PUPPETEER_ARGS",
    browserTests.length > 0 && missingArgs.length === 0,
    missingArgs.length ? `缺少: ${missingArgs.join(", ")}` : `共 ${browserTests.length} 个`);

const readme = fs.readFileSync(path.join(__dirname, "README.md"), "utf8");
check("README 提到 GitHub Actions 自动测试", /GitHub Actions|CI/.test(readme));

const failed = results.filter(item => !item.ok);
for (const item of results) {
    const extra = item.extra ? " → " + item.extra : "";
    console.log(`${item.ok ? "✅" : "❌"} ${item.name}${extra}`);
}
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
process.exit(failed.length === 0 ? 0 : 1);
