const http = require('http');
const fs = require('fs');
const path = require('path');
const LedgerCore = require('../js/ledger-core.js');

const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DEV_LEDGER_PATH = path.join(ROOT_DIR, '.coinflow-dev-ledger.json');
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_LOG_ENTRIES = 200;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8'
};

// ===== 开发者卡死排查遥测状态（仅存内存环形缓冲，不污染主界面） =====
const startedAt = Date.now();
const debugState = {
  requestLogs: [],
  clientEvents: [],
  lagSpikes: [],
  eventLoopLagMs: { current: 0, max: 0, samples: 0, avg: 0 }
};

function pushRing(arr, entry) {
  arr.push(entry);
  if (arr.length > MAX_LOG_ENTRIES) {
    arr.splice(0, arr.length - MAX_LOG_ENTRIES);
  }
}

// 每 500ms 监测一次主线程 Event Loop 阻塞延迟
let lastTick = process.hrtime.bigint();
const lagInterval = setInterval(() => {
  const now = process.hrtime.bigint();
  const elapsedMs = Number(now - lastTick) / 1e6;
  lastTick = now;
  const lag = Math.max(0, Number((elapsedMs - 500).toFixed(2)));
  const stats = debugState.eventLoopLagMs;
  stats.current = lag;
  stats.max = Math.max(stats.max, lag);
  stats.samples += 1;
  stats.avg = Number(((stats.avg * (stats.samples - 1) + lag) / stats.samples).toFixed(2));
  if (lag >= 50) {
    pushRing(debugState.lagSpikes, {
      ts: new Date().toISOString(),
      lagMs: lag
    });
  }
}, 500);
if (typeof lagInterval.unref === 'function') lagInterval.unref();

// ===== 本地开发 JSON 账本读写（与 Electron 主进程 schema 完全同构） =====
let devLedgerWriteChain = Promise.resolve();

async function readDevLedger() {
  try {
    const raw = await fs.promises.readFile(DEV_LEDGER_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      exists: true,
      recoveredFromBackup: false,
      recoveryFailed: false,
      warning: null,
      cloudSynced: false,
      ledgerPath: DEV_LEDGER_PATH,
      data: LedgerCore.normalizeLedger(parsed)
    };
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return {
        exists: false,
        recoveredFromBackup: false,
        recoveryFailed: false,
        warning: null,
        cloudSynced: false,
        ledgerPath: DEV_LEDGER_PATH,
        data: LedgerCore.emptyLedger()
      };
    }
    throw error;
  }
}

function writeDevLedger(payload) {
  const nextWrite = devLedgerWriteChain.then(async () => {
    const normalized = LedgerCore.normalizeLedger(payload);
    normalized.updatedAt = new Date().toISOString();
    const tmpPath = `${DEV_LEDGER_PATH}.tmp`;
    await fs.promises.writeFile(tmpPath, JSON.stringify(normalized, null, 2), 'utf8');
    await fs.promises.rename(tmpPath, DEV_LEDGER_PATH);
    return { ok: true, ledgerPath: DEV_LEDGER_PATH, updatedAt: normalized.updatedAt };
  });
  devLedgerWriteChain = nextWrite.catch(() => {});
  return nextWrite;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch (_err) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function resolveSafePath(requestUrl) {
  let pathname = '/';
  try {
    pathname = decodeURIComponent(new URL(requestUrl, 'http://localhost').pathname);
  } catch {
    return null;
  }

  if (pathname === '/') {
    pathname = '/index.html';
  }

  const normalized = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.resolve(ROOT_DIR, '.' + normalized);
  if (fullPath !== ROOT_DIR && !fullPath.startsWith(ROOT_DIR + path.sep)) {
    return null;
  }
  return fullPath;
}

async function getHealthPayload() {
  const mem = process.memoryUsage();
  let ledgerStats = { exists: false, transactions: 0, categories: 0, fileBytes: 0 };
  try {
    const stat = await fs.promises.stat(DEV_LEDGER_PATH);
    const ledger = await readDevLedger();
    ledgerStats = {
      exists: true,
      transactions: ledger.data.transactions.length,
      categories: ledger.data.categories.length,
      fileBytes: stat.size,
      updatedAt: ledger.data.updatedAt
    };
  } catch (_err) {
    // 尚未生成本地开发账本文件
  }

  return {
    ok: true,
    pid: process.pid,
    nodeVersion: process.version,
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    memoryMB: {
      rss: Number((mem.rss / 1048576).toFixed(1)),
      heapUsed: Number((mem.heapUsed / 1048576).toFixed(1)),
      heapTotal: Number((mem.heapTotal / 1048576).toFixed(1))
    },
    eventLoopLagMs: debugState.eventLoopLagMs,
    lagSpikesCount: debugState.lagSpikes.length,
    clientEventsCount: debugState.clientEvents.length,
    slowRequestsCount: debugState.requestLogs.filter(item => item.durationMs >= 150).length,
    ledger: ledgerStats
  };
}

function renderDebugDashboardHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>CoinFlow Dev Diagnostics</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: #0b0e14; color: #e2e8f0; padding: 24px; line-height: 1.5; }
  h1 { margin: 0 0 6px; font-size: 18px; color: #fbbf24; }
  p.sub { margin: 0 0 20px; color: #94a3b8; font-size: 12px; }
  .bar { display: flex; gap: 10px; margin-bottom: 18px; flex-wrap: wrap; }
  button { background: #1e293b; color: #f8fafc; border: 1px solid #334155; padding: 7px 14px; border-radius: 8px; cursor: pointer; font: inherit; font-size: 12px; }
  button:hover { border-color: #fbbf24; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .card { background: #121620; border: 1px solid #1e293b; border-radius: 10px; padding: 14px; }
  .label { font-size: 11px; color: #94a3b8; }
  .val { font-size: 20px; font-weight: 700; margin-top: 4px; color: #f8fafc; }
  .warn { color: #f87171; }
  .ok { color: #34d399; }
  h2 { font-size: 13px; color: #cbd5e1; margin: 18px 0 8px; }
  pre { background: #121620; border: 1px solid #1e293b; border-radius: 10px; padding: 12px; overflow: auto; max-height: 300px; font-size: 11px; margin: 0; }
</style>
</head>
<body>
  <h1>CoinFlow 开发服务器诊断面板（/debug）</h1>
  <p class="sub">用于排查页面卡顿、Long Task 阻塞、未捕获异常与慢请求；此页面独立于主应用，不会影响正式 UI。</p>
  <div class="bar">
    <button id="btn-refresh">立即刷新</button>
    <button id="btn-clear">清空日志缓冲</button>
    <button id="btn-export">下载诊断快照 JSON</button>
    <a href="/" style="color:#fbbf24; align-self:center; font-size:12px; margin-left:auto;">返回 CoinFlow 主界面 →</a>
  </div>
  <div class="grid" id="metrics"></div>
  <h2>前端上报的卡顿 / 异常事件（Long Task &gt;50ms、慢渲染、JS 报错）</h2>
  <pre id="client-events">加载中...</pre>
  <h2>服务端慢请求 &amp; 最近请求流水</h2>
  <pre id="req-logs">加载中...</pre>
  <script>
    let latestSnapshot = null;
    async function refresh() {
      const [health, logs] = await Promise.all([
        fetch('/api/debug/health').then(r => r.json()),
        fetch('/api/debug/logs').then(r => r.json())
      ]);
      latestSnapshot = { health, logs, exportedAt: new Date().toISOString() };
      const lagClass = health.eventLoopLagMs.max >= 50 ? 'warn' : 'ok';
      document.getElementById('metrics').innerHTML = [
        ['Event Loop 延迟 (当前 / 最大)', '<span class="' + lagClass + '">' + health.eventLoopLagMs.current + 'ms / ' + health.eventLoopLagMs.max + 'ms</span>'],
        ['Node 内存 (RSS / Heap)', health.memoryMB.rss + ' MB / ' + health.memoryMB.heapUsed + ' MB'],
        ['前端卡顿/报错事件', '<span class="' + (health.clientEventsCount > 0 ? 'warn' : 'ok') + '">' + health.clientEventsCount + ' 条</span>'],
        ['开发账本规模', health.ledger.transactions + ' 笔 / ' + (health.ledger.fileBytes / 1024).toFixed(1) + ' KB']
      ].map(([l, v]) => '<div class="card"><div class="label">' + l + '</div><div class="val">' + v + '</div></div>').join('');
      document.getElementById('client-events').textContent = logs.clientEvents.length
        ? JSON.stringify(logs.clientEvents.slice().reverse(), null, 2)
        : '暂无前端卡顿或异常上报（正常）';
      document.getElementById('req-logs').textContent = JSON.stringify(logs.requestLogs.slice(-40).reverse(), null, 2);
    }
    document.getElementById('btn-refresh').onclick = refresh;
    document.getElementById('btn-clear').onclick = async () => {
      await fetch('/api/debug/clear', { method: 'POST' });
      refresh();
    };
    document.getElementById('btn-export').onclick = () => {
      if (!latestSnapshot) return;
      const blob = new Blob([JSON.stringify(latestSnapshot, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'coinflow-debug-' + Date.now() + '.json';
      a.click();
    };
    refresh();
    setInterval(refresh, 3000);
  </script>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  const startHr = process.hrtime.bigint();
  const parsedUrl = new URL(req.url || '/', 'http://localhost');
  const pathname = parsedUrl.pathname;

  res.on('finish', () => {
    const durationMs = Number((Number(process.hrtime.bigint() - startHr) / 1e6).toFixed(2));
    if (!pathname.startsWith('/api/debug/')) {
      pushRing(debugState.requestLogs, {
        ts: new Date().toISOString(),
        method: req.method,
        path: pathname,
        status: res.statusCode,
        durationMs
      });
      if (durationMs >= 150) {
        console.warn(`[dev-server][SLOW ${durationMs}ms] ${req.method} ${pathname} -> ${res.statusCode}`);
      }
    }
  });

  try {
    // 1. 开发者诊断面板与接口
    if (pathname === '/debug' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(renderDebugDashboardHtml());
      return;
    }

    if (pathname === '/api/debug/health' && req.method === 'GET') {
      sendJson(res, 200, await getHealthPayload());
      return;
    }

    if (pathname === '/api/debug/logs' && req.method === 'GET') {
      sendJson(res, 200, {
        requestLogs: debugState.requestLogs,
        clientEvents: debugState.clientEvents,
        lagSpikes: debugState.lagSpikes
      });
      return;
    }

    if (pathname === '/api/debug/clear' && req.method === 'POST') {
      debugState.requestLogs.length = 0;
      debugState.clientEvents.length = 0;
      debugState.lagSpikes.length = 0;
      debugState.eventLoopLagMs.max = 0;
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/debug/client-event' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const entry = {
        ts: new Date().toISOString(),
        type: String(body.type || 'unknown').slice(0, 60),
        message: String(body.message || '').slice(0, 500),
        durationMs: Number.isFinite(Number(body.durationMs)) ? Number(body.durationMs) : undefined,
        meta: body.meta && typeof body.meta === 'object' ? body.meta : undefined
      };
      pushRing(debugState.clientEvents, entry);
      if (entry.type === 'error' || entry.type === 'unhandledrejection' || (entry.durationMs && entry.durationMs >= 100)) {
        console.warn(`[client-debug] ${entry.type}: ${entry.message}${entry.durationMs ? ` (${entry.durationMs}ms)` : ''}`);
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    // 2. 本地开发 JSON 账本 REST API（与 Electron IPC 共享同一模型）
    if (pathname === '/api/ledger' && req.method === 'GET') {
      const ledger = await readDevLedger();
      sendJson(res, 200, ledger);
      return;
    }

    if (pathname === '/api/ledger' && req.method === 'PUT') {
      const body = await readJsonBody(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, { error: 'Ledger payload must be a JSON object' });
        return;
      }
      const result = await writeDevLedger(body);
      sendJson(res, 200, result);
      return;
    }

    // 3. 静态文件服务
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    let filePath = resolveSafePath(req.url || '/');
    if (!filePath) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    let stats;
    try {
      stats = await fs.promises.stat(filePath);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    if (stats.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }

    const data = await fs.promises.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store'
    });

    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(data);
    }
  } catch (error) {
    console.error('[dev-server] Request error:', error);
    if (!res.headersSent) {
      sendJson(res, 500, { error: error && error.message ? error.message : 'Internal Server Error' });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`CoinFlow dev server listening on http://${HOST}:${PORT} (diagnostics: /debug)`);
});
