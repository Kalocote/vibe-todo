const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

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

let failed = 0;

for (const suite of suites) {
    const file = path.join(__dirname, suite);
    console.log(`\n=== ${suite} ===`);

    if (!fs.existsSync(file)) {
        console.error(`缺少测试文件：${suite}`);
        failed++;
        continue;
    }

    const result = spawnSync(process.execPath, [file], {
        cwd: __dirname,
        stdio: "inherit",
    });

    if (result.status !== 0) failed++;
}

console.log(`\n${suites.length - failed}/${suites.length} 个测试文件通过`);

if (failed > 0) {
    console.error(`有 ${failed} 个测试文件失败`);
    process.exit(1);
}
