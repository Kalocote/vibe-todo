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

const pythonWorkflow = path.join(ROOT, ".github", "workflows", "tests.yml");
const pythonYaml = fs.existsSync(pythonWorkflow) ? fs.readFileSync(pythonWorkflow, "utf8") : "";
check("两个 CI 工作流都用 checkout@v7",
    /actions\/checkout@v7/.test(yaml) && /actions\/checkout@v7/.test(pythonYaml));
check("Node 与 Python 的 setup action 都用 v7",
    /actions\/setup-node@v7/.test(yaml) && /actions\/setup-python@v7/.test(pythonYaml));

// 浏览器启动已抽到 helpers.js；CI 传 --no-sandbox 只需在那里支持一次。
// 字符串拼开写，避免 ci-config 自己的源码被当成“浏览器套件”误判。
const launchCall = "helpers." + "launchBrowser";
const launchApi = "puppeteer." + "launch";
const helperRequire = 'require("./' + 'helpers.js")';

const helperText = fs.readFileSync(path.join(__dirname, "helpers.js"), "utf8");
check("helpers.js 支持 PUPPETEER_ARGS", helperText.includes("PUPPETEER_ARGS"));

const browserTests = fs.readdirSync(__dirname)
    .filter(name => name.endsWith(".js") && name !== "helpers.js")
    .filter(name => {
        const text = fs.readFileSync(path.join(__dirname, name), "utf8");
        return text.includes(launchCall);
    });
check("浏览器测试统一走 helpers.js",
    browserTests.length > 0 &&
    browserTests.every(name => {
        const text = fs.readFileSync(path.join(__dirname, name), "utf8");
        return text.includes(helperRequire) && !text.includes(launchApi);
    }),
    `共 ${browserTests.length} 个`);

const readme = fs.readFileSync(path.join(__dirname, "README.md"), "utf8");
check("README 提到 GitHub Actions 自动测试", /GitHub Actions|CI/.test(readme));

const failed = results.filter(item => !item.ok);
for (const item of results) {
    const extra = item.extra ? " → " + item.extra : "";
    console.log(`${item.ok ? "✅" : "❌"} ${item.name}${extra}`);
}
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
process.exit(failed.length === 0 ? 0 : 1);
