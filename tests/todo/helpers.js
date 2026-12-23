const http = require("http");
const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer-core");

const ROOT = path.resolve(__dirname, "../..");
const DEFAULT_VIEWPORT = { width: 1200, height: 900, deviceScaleFactor: 1 };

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
      newPage: () => context.newPage(),
      pages: () => context.pages(),
      close: async () => {
        await context.close();
        await browser.disconnect();
      },
    };
  }

  return puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    defaultViewport: DEFAULT_VIEWPORT,
    args: process.env.PUPPETEER_ARGS ? process.env.PUPPETEER_ARGS.split(/\s+/).filter(Boolean) : [],
  });
}

async function closeBrowser(browser) {
  await browser.close();
}

module.exports = { ROOT, startServer, launchBrowser, closeBrowser };
