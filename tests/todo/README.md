# 待办清单测试

这些测试之前放在系统临时目录，目录被清理后丢过文件，所以现在搬进仓库。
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
cd tests/todo
npm install
```

## 跑全部测试

```bash
npm test
```

它会依次跑：

- `isolation.js`：检查目录隔离是否完整
- `layout.js`、`features.js`、`mobile.js`、`improvements.js`
- `drag.js`、`order.js`、`design-details.js`
- `phase1.js` 到 `phase7.js`、`phase9.js` 到 `phase22.js`，以及 `phase25.js`、`phase26.js`、`phase27.js`
- `ci.js`：CI 环境容易踩坑的检查（比如锁文件、桌面媒体特性模拟）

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
GitHub 会在干净的 Linux 环境里自动执行 `npm ci` 和 `npm test`。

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
