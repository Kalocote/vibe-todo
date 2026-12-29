# 待办清单（todo）

这是独立仓库 `vibe-todo` 的待办清单代码，从 `vibe-portfolio` 按白名单保留历史迁出。

## 目录

- `todo.html`：页面入口；仓库根目录的 `index.html` 会把 Pages 根路径转到这里。
- `todo/app.js`：页面交互，负责渲染、筛选、拖拽、导入导出与撤销。
- `todo/ui.js`：弹窗与提示条（toast），与 `todo/app.js` 共享顶层撤销状态。
- `todo/logic.js`：读档整理、重复日期、排序、智能视图等纯逻辑，浏览器和 Node 测试共用。
- `storage.js`、`theme.js`、`style.css`：从原作品站复制过来的共享实现，本仓独立维护；与作品站同源（kalocote.github.io），共享 localStorage：老数据自动继承，主题互通（保留 `vibe-theme`）。快照 `vibe-todo-state` 为 `schemaVersion: 2`，旧业务键首次读档一次性迁入并清理；配额满或存储权限异常时降级到内存、保留小主题键镜像，恢复后通过合并本地与磁盘改动自动重连写盘；任务含可空 `createdAt` / `completedAt`，旧数据读档补 `null`，不伪造时间。两仓 CI 比对 `theme.js` 防止单边漂移。
- `manifest.webmanifest`、`sw.js`、`pwa.js`、`icons/`：PWA 配置、版本化离线缓存、注册脚本与图标；修改静态资源时把 `sw.js` 的 `CACHE_NAME` 版本号 +1，旧缓存会在 activate 时清理。
- `tests/`：77 个浏览器回归套件、共享 server/Chrome 脚手架、截图脚本与说明。
- `.github/workflows/todo-tests.yml`：push / PR 到 `main` 时执行 ESLint 与全量浏览器测试。

## 线上地址

`https://kalocote.github.io/vibe-todo/`
