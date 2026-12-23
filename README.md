# vibe-todo

[![Todo tests](https://github.com/Kalocote/vibe-todo/actions/workflows/todo-tests.yml/badge.svg)](https://github.com/Kalocote/vibe-todo/actions/workflows/todo-tests.yml)

从 `vibe-portfolio` 拆出的 Apple 风格待办清单，保留完整提交历史，独立部署、独立维护。

在线预览：https://kalocote.github.io/vibe-todo/

## 目录

- `index.html`：Pages 根路径，自动跳到 `todo.html`
- `todo.html`：待办清单页面；主题按钮放在页面标题行右侧，不设回作品站的链接
- `todo/app.js` / `todo/logic.js`：页面交互与纯逻辑（排序、筛选、重复任务、智能视图等）
- `storage.js`：本地存储单一快照 `vibe-todo-state`，旧存储键作为兼容镜像
- `theme.js`：深浅色切换与跨标签同步
- `style.css`：本仓独立维护的样式
- `tests/todo/`：浏览器回归测试、截图脚本与说明
- `.github/workflows/todo-tests.yml`：push / PR 到 `main` 时运行 ESLint 与全量浏览器测试

## 本地运行

在项目根目录起一个静态服务，再打开 `http://localhost:8000/`：

```bash
python3 -m http.server 8000
```

任务、文件夹、排序和主题都存在浏览器本地存储里，不会读写真实下载文件夹；导入导出使用 JSON 文件。

## 测试

```bash
cd tests/todo
npm ci
npm test          # 49 个套件，全部使用假数据与临时目录
npm run lint      # ESLint
npm run shot      # 重新生成预览截图到「测试下载/待办预览/」
```

CI 会设置 `CHROME_PATH=/usr/bin/google-chrome-stable` 与 `PUPPETEER_ARGS="--no-sandbox --disable-dev-shm-usage"`；本地 macOS 不需要额外设置。
