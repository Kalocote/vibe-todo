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
    "pwa.js",
    "data-model.js",
    "storage-migration.js",
    "timeline.js",
    "polish.js",
    "filter-combo.js",
    "repeat-edges.js",
    "sync-polish.js",
    "future-schema.js",
    "theme-polish.js",
    "edit-row-polish.js",
    "import-errors.js",
    "menu-keyboard.js",
    "import-undo-edges.js",
    "keyboard-sort.js",
    "pwa-offline-details.js",
    "search-smart-polish.js",
    "settings-data-summary.js",
    "large-list-perf.js",
    "drag-category-boundaries.js",
    "repeat-date-details.js",
    "import-export-compat.js",
    "modal-stack-safety.js",
    "edit-draft-sync.js",
    "day-undo-update.js",
    "storage-recovery.js",
    "data-safety.js",
    "field-recovery.js",
    "concurrent-tabs.js",
    "undo-toast-safety.js",
    "pwa-reload-e2e.js",
];

if (require.main === module) {
    (async () => {
        // 所有套件共用一次 Chrome 和一个本地 server；单独的套件仍可自己启动。
        // 根路径给 index.html，site-pages 会验证它跳到 todo.html；其他套件都显式访问 /todo.html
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
}

module.exports = { suites };
