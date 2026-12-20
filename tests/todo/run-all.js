const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const helpers = require("./helpers.js");

const suites = [
    "isolation.js",
    "layout.js",
    "features.js",
    "mobile.js",
    "improvements.js",
    "drag.js",
    "order.js",
    "design-details.js",
    "phase1.js",
    "phase2.js",
    "phase3.js",
    "phase4.js",
    "phase5.js",
    "phase6.js",
    "phase7.js",
    "phase9.js",
    "phase10.js",
    "phase11.js",
    "phase12.js",
    "phase13.js",
    "phase14.js",
    "phase15.js",
    "phase16.js",
    "phase17.js",
    "phase18.js",
    "phase19.js",
    "phase20.js",
    "phase21.js",
    "phase22.js",
    "phase25.js",
    "phase26.js",
    "phase27.js",
    "phase33.js",
    "phase35.js",
    "phase36.js",
    "phase37.js",
    "phase38.js",
    "ci.js",
];

(async () => {
    // 所有套件共用一次 Chrome 和一个本地 server；单独的套件仍可自己启动。
    // 根路径给 index.html，phase9 会验证它跳到 home.html；其他套件都显式访问 /todo.html
    const { server, url } = await helpers.startServer({ rootFile: "index.html" });
    const browser = await helpers.launchBrowser();
    process.env.VIBE_TEST_SERVER_URL = url;
    process.env.VIBE_TEST_BROWSER_WS = browser.wsEndpoint();

    let failed = 0;

    for (const suite of suites) {
        const file = path.join(__dirname, suite);
        console.log(`\n=== ${suite} ===`);

        if (!fs.existsSync(file)) {
            console.error(`缺少测试文件：${suite}`);
            failed++;
            continue;
        }

        // 必须异步等待：同步阻塞会让父进程无法处理子套件与共享 Chrome 的 CDP 消息
        const status = await new Promise(resolve => {
            const child = spawn(process.execPath, [file], {
                cwd: __dirname,
                stdio: "inherit",
            });
            child.on("exit", code => resolve(code));
        });

        if (status !== 0) failed++;
    }

    await helpers.closeBrowser(browser);
    server.close();

    console.log(`\n${suites.length - failed}/${suites.length} 个测试文件通过`);

    if (failed > 0) {
        console.error(`有 ${failed} 个测试文件失败`);
        process.exit(1);
    }
})();
