const http = require("http");
const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer-core");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_VIEWPORT = { width: 1200, height: 900, deviceScaleFactor: 1 };

// 测试读取状态统一走单一快照，旧键仅作回退；与 storage.js 的读取优先级一致。
const STATE_PROBE = `(() => {
  const SNAPSHOT = "vibe-todo-state";
  const LEGACY = {
    tasks: "vibe-todo-tasks", folders: "vibe-todo-folders",
    sort: "vibe-todo-sort", theme: "vibe-theme",
  };
  function snapshot() {
    try { return JSON.parse(localStorage.getItem(SNAPSHOT)) || {}; } catch { return {}; }
  }
  window.VibeTestState = {
    raw(field) {
      const legacy = LEGACY[field];
      const fromLegacy = legacy ? localStorage.getItem(legacy) : null;
      if (fromLegacy !== null) return fromLegacy;
      const s = snapshot();
      return Object.prototype.hasOwnProperty.call(s, field) ? s[field] : null;
    },
    parsed(field) {
      const value = this.raw(field);
      return value === null || value === undefined ? null : JSON.parse(value);
    },
    tasks() { return this.parsed("tasks"); },
    folders() { return this.parsed("folders"); },
    sort() { return this.raw("sort"); },
    theme() { return this.raw("theme"); },
  };
})();`;

async function installProbe(page) {
  await page.evaluateOnNewDocument(STATE_PROBE);
}

function createServer(rootFile) {
  return http.createServer((req, res) => {
    const urlPath = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(ROOT, urlPath === "/" ? (rootFile || "todo.html") : urlPath);
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end("not found"); return; }
      const mime = {
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8",
        ".png": "image/png",
        ".svg": "image/svg+xml",
      };
      res.writeHead(200, { "Content-Type": mime[path.extname(file).toLowerCase()] || "application/octet-stream" });
      res.end(data);
    });
  });
}

// 单独跑套件时自己起 server；被 run-all 调用时复用父进程已经起好的那一个。
async function startServer(options) {
  const opts = options || {};
  if (process.env.VIBE_TEST_SERVER_URL) {
    return {
      server: { close() {} },
      port: new URL(process.env.VIBE_TEST_SERVER_URL).port,
      url: process.env.VIBE_TEST_SERVER_URL,
    };
  }

  const server = createServer(opts.rootFile);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return { server, port, url: `http://127.0.0.1:${port}` };
}

// 单独跑套件时自己起 Chrome；被 run-all 调用时连接父进程共享的浏览器。
// 共享模式给每个套件独立上下文，localStorage 不会串到下一个套件。
async function launchBrowser() {
  if (process.env.VIBE_TEST_BROWSER_WS) {
    const browser = await puppeteer.connect({
      browserWSEndpoint: process.env.VIBE_TEST_BROWSER_WS,
      defaultViewport: DEFAULT_VIEWPORT,
    });
    const context = await browser.createBrowserContext();
    return {
      newPage: async () => {
        const page = await context.newPage();
        await installProbe(page);
        return page;
      },
      pages: () => context.pages(),
      close: async () => {
        await context.close();
        await browser.disconnect();
      },
    };
  }

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    defaultViewport: DEFAULT_VIEWPORT,
    args: process.env.PUPPETEER_ARGS ? process.env.PUPPETEER_ARGS.split(/\s+/).filter(Boolean) : [],
  });
  return {
    newPage: async () => {
      const page = await browser.newPage();
      await installProbe(page);
      return page;
    },
    pages: () => browser.pages(),
    wsEndpoint: () => browser.wsEndpoint(),
    close: () => browser.close(),
  };
}

async function closeBrowser(browser) {
  await browser.close();
}

module.exports = { ROOT, startServer, launchBrowser, closeBrowser };
