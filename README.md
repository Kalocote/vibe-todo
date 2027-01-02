# vibe-todo

[![Todo tests](https://github.com/Kalocote/vibe-todo/actions/workflows/todo-tests.yml/badge.svg)](https://github.com/Kalocote/vibe-todo/actions/workflows/todo-tests.yml)

从 `vibe-portfolio` 拆出的 Apple 风格待办清单，保留完整提交历史，独立部署、独立维护。

在线预览：https://kalocote.github.io/vibe-todo/

## 目录

- `index.html`：Pages 根路径，自动跳到 `todo.html`
- `todo.html`：待办清单页面；主题按钮放在页面标题行右侧，不设回作品站的链接
- `todo/logic.js` / `todo/ui.js` / `todo/app.js`：纯逻辑（排序、筛选、重复任务）、弹窗与提示条、页面交互
- `storage.js`：本地存储单一快照 `vibe-todo-state`（`schemaVersion: 2`）；旧业务键首次读档时一次性迁入并清理，只保留与作品站共享的 `vibe-theme`；存储满或权限受限时降级到内存，恢复后自动三方合并重连写盘；任务时间字段 `createdAt` / `completedAt` 为可空 ISO 字符串
- `theme.js`：深浅色切换与跨标签同步
- `style.css`：本仓独立维护的样式
- `manifest.webmanifest`、`sw.js`、`pwa.js`、`icons/`：PWA 应用名片、版本化离线缓存、注册脚本与图标（可装到主屏、断网可用）
- `tests/`：浏览器回归测试、截图脚本与说明
- `MANUAL-CHECKLIST.md`：真实浏览器人工走查清单（双窗口并发、深浅色、PWA 安装/离线/换版、键盘与 VoiceOver），大版本上线后或定期验收用
- `.github/workflows/todo-tests.yml`：push / PR 到 `main` 时运行 ESLint、同源 `theme.js` 漂移检查与全量浏览器测试
- `.github/workflows/pages.yml`：自有 Pages 部署 workflow（Node 24 系列 action，避免平台的 Node 20 弃用告警）

## 本地运行

在项目根目录起一个静态服务，再打开 `http://localhost:8000/`：

```bash
python3 -m http.server 8000
```

任务、文件夹、排序和主题都存在浏览器本地存储里，不会读写真实下载文件夹；导入导出使用 JSON 文件。
提示区按 `completedAt` 显示「本周完成 N 项」（老数据补 `null`，不伪造历史），断网时追加「离线中，仍可正常编辑」；任意筛选条件生效时工具栏出现「清除筛选」可一键复位；点击「清除已完成」时，若同时有本周与更早完成的任务，会先询问「仅清除更早完成的」或「清除全部已完成」，两者都支持 8 秒撤销。
页面静态骨架由 Service Worker 缓存，断网也能打开；任务数据始终来自同源 localStorage。检测到新版本缓存替换旧版时，页面会提示「已更新到新版本」并提供刷新按钮。改动 `style.css` 或脚本后上线时，记得把 `sw.js` 里的 `CACHE_NAME` 版本号 +1。

## 测试

```bash
cd tests
npm ci
npm test          # 80 个套件，全部使用假数据与临时目录
npm run lint      # ESLint
npm run shot      # 重新生成预览截图到「测试下载/待办预览/」
```

CI 会设置 `CHROME_PATH=/usr/bin/google-chrome-stable` 与 `PUPPETEER_ARGS="--no-sandbox --disable-dev-shm-usage"`；本地 macOS 不需要额外设置。
