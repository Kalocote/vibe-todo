# 待办清单测试

这是独立仓库 `vibe-todo` 的浏览器回归测试；之前放在系统临时目录，目录被清理后丢过文件，所以搬进仓库。
测试用假数据启动本地页面，不会碰真实的下载文件夹。

## 准备

- Node.js 20 或更新
- Google Chrome

如果 Chrome 不在 macOS 默认路径，先设置环境变量：

```bash
export CHROME_PATH="/path/to/Google Chrome"
```

## 安装依赖

```bash
cd tests
npm install
```

## 跑全部测试

```bash
npm test
```

它会依次跑 79 个套件，按用途分组：

- 目录与 CI：`isolation.js`、`ci-config.js`、`ci.js`、`pwa.js`、`pwa-offline-details.js`（含离线缓存与 manifest 验证）
- 布局与视觉：`layout.js`、`mobile.js`、`narrow-layout.js`、`design-details.js`、`viewport-contrast.js`、`due-labels.js`、`contrast-colors.js`、`undo-colors.js`、`theme-polish.js`、`site-pages.js`
- 交互与编辑：`features.js`、`improvements.js`、`edit-and-cancel.js`、`edit-row-polish.js`、`menu-keyboard.js`、`auto-generated-move.js`、`repeat-edges.js`、`drag.js`、`drag-invalid.js`、`drag-unclassified.js`、`drag-order.js`、`order.js`、`order-sync.js`、`keyed-render.js`、`render-focus.js`、`accessibility.js`、`modal-a11y.js`、`profile-modal.js`、`keyboard-sort.js`、`large-list-perf.js`、`drag-category-boundaries.js`、`repeat-date-details.js`、`modal-stack-safety.js`、`edit-draft-sync.js`、`day-undo-update.js`、`script-order.js`
- 搜索与视图：`search-debounce.js`、`search-shortcut.js`、`smart-view.js`、`filter-results.js`、`reset-filters.js`、`filter-combo.js`、`counts-undo.js`、`toast-timers.js`、`search-smart-polish.js`
- 数据与导入导出：`storage-unavailable.js`、`sync-polish.js`、`future-schema.js`、`import-export.js`、`import-limits.js`、`import-failures.js`、`import-errors.js`、`import-undo-edges.js`、`import-default.js`、`settings-data-summary.js`、`import-export-compat.js`、`import-undo.js`、`import-series-id.js`、`replace-folders.js`、`atomic-state.js`、`logic-and-css.js`、`corrupt-sync.js`、`duplicate-ids.js`、`theme-sync.js`、`data-model.js`、`storage-migration.js`、`timeline.js`、`polish.js`、`storage-recovery.js`、`data-safety.js`、`field-recovery.js`、`concurrent-tabs.js`、`undo-toast-safety.js`

全部套件共用一次 Chrome 启动和一个本地 server；单独跑某个套件时仍会自己启动。

## 只跑一个套件

```bash
npm run test:one -- drag.js
```

## 重新生成截图

```bash
npm run shot
```

截图输出到：

```text
测试下载/待办预览/
```

## 自动测试（GitHub Actions）

仓库里有 `.github/workflows/todo-tests.yml`：push / PR 到 `main` 时，
GitHub 会在干净的 Linux 环境里自动执行 `npm ci`、`npm run lint` 和 `npm test`。
线上独立站地址：`https://kalocote.github.io/vibe-todo/`。

CI 里会设置：

```bash
CHROME_PATH=/usr/bin/google-chrome-stable
PUPPETEER_ARGS="--no-sandbox --disable-dev-shm-usage"
```

本地 macOS 不需要设置 `PUPPETEER_ARGS`。

## 约定

- 测试只使用假任务和假任务列表。
- 本地 HTTP server 指向仓库根目录，不读写真实 `~/Downloads`。
- 测试脚本不再硬编码某台电脑的用户目录。
- `node_modules/` 不入库，但 `package.json` 和 `package-lock.json` 要入库。
