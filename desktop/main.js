const { app, BrowserWindow, dialog, ipcMain, net, protocol, session, shell } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { autoUpdater } = require('electron-updater');
const LedgerCore = require('../js/ledger-core.js');
const { migrateLegacyLedger } = require('./ledger-migrate');

const APP_SCHEME = 'coinflow';
// 冒烟测试模块只在未打包环境加载：安装包不携带 smoke.js，且打包后 COINFLOW_SMOKE_* 环境变量一律无效。
let IS_SMOKE_TEST = false;
let setupSmokeEnvironment = () => {};
let runSmokeTest = () => {};
if (!app.isPackaged) {
  try {
    ({ IS_SMOKE_TEST, setupSmokeEnvironment, runSmokeTest } = require('./smoke'));
  } catch (error) {
    console.warn('[Smoke] Failed to load smoke module:', error);
  }
}

setupSmokeEnvironment();
app.setName('CoinFlow');
// Windows 开始菜单 / 任务栏 / 搜索 用 AppUserModelID 关联正确的应用身份与图标。
if (process.platform === 'win32') {
  app.setAppUserModelId('com.lingcang.coinflow');
}
// 真实账本不再放在 Electron/Chromium profile 中。
// 渲染层通过 coinflow:ledger-* IPC 读写 Documents\CoinFlow\Ledger\coinflow-ledger.json；
// userData 只保留窗口状态、WebView 缓存、旧 IndexedDB 迁移源等非权威数据。

let activeMainWindow = null;

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: false,
      allowServiceWorkers: false
    }
  }
]);

function resolveAppFile(requestUrl) {
  const appRoot = app.getAppPath();
  const parsedUrl = new URL(requestUrl);
  const pathname = decodeURIComponent(parsedUrl.pathname || '/index.html');
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const targetPath = path.normalize(path.join(appRoot, relativePath));
  const rootWithSeparator = appRoot.endsWith(path.sep) ? appRoot : `${appRoot}${path.sep}`;

  if (targetPath !== appRoot && !targetPath.startsWith(rootWithSeparator)) {
    return null;
  }

  return targetPath;
}

async function registerLocalProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const targetPath = resolveAppFile(request.url);

      if (!targetPath || !fs.existsSync(targetPath)) {
        return new Response('Not found', { status: 404 });
      }

      return await net.fetch(pathToFileURL(targetPath).toString());
    } catch (error) {
      return new Response('Bad request', { status: 400 });
    }
  });
}

function createMainWindow() {
  const mainWindow = new BrowserWindow({
    width: 1180,
    height: 720,
    minWidth: 1180,
    minHeight: 720,
    title: 'CoinFlow',
    backgroundColor: '#0a0a0f',
    autoHideMenuBar: true,
    icon: path.join(app.getAppPath(), 'assets', 'icons', 'icon.ico'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true
    }
  });

  // 仅冒烟测试收集渲染进程的告警/报错用于断言；正式运行不做收集，避免长期驻留的数组无限增长。
  mainWindow.__coinflowRendererMessages = [];
  if (IS_SMOKE_TEST) {
    mainWindow.webContents.on('console-message', (event, legacyLevel, legacyMessage, legacyLine, legacySourceId) => {
      // Electron 新版事件对象携带字符串 level（'warning'/'error'），旧版是位置参数的数字 level（2/3）。
      const level = event && typeof event.level === 'string' ? event.level : legacyLevel;
      const isProblem = level === 'warning' || level === 'error' ||
        (typeof level === 'number' && level >= 2);
      if (!isProblem) return;
      if (mainWindow.__coinflowRendererMessages.length >= 500) return;
      mainWindow.__coinflowRendererMessages.push({
        level,
        message: event && event.message !== undefined ? event.message : legacyMessage,
        line: event && event.lineNumber !== undefined ? event.lineNumber : legacyLine,
        sourceId: event && event.sourceId !== undefined ? event.sourceId : legacySourceId
      });
    });
  }

  // 外链一律交给系统浏览器且只放行 https/mailto；其余 scheme（file:、shell:、自定义协议）拒绝。
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
        shell.openExternal(url).catch(() => {});
      }
    } catch (_error) {}
    return { action: 'deny' };
  });

  // 窗口只允许停留在本地 coinflow:// 页面；任何跳转到外部 URL 的导航一律拦截。
  mainWindow.webContents.on('will-navigate', (event) => {
    if (!event.url.startsWith(`${APP_SCHEME}://`)) {
      event.preventDefault();
    }
  });

  // 渲染层出问题时的恢复路径：加载失败重试一次，仍失败或渲染进程崩溃/长时间无响应则弹窗让用户选择。
  let loadFailureRetried = false;
  let recoveryPromptOpen = false;
  let windowClosing = false;
  mainWindow.on('close', () => {
    windowClosing = true;
  });
  const promptRecovery = async (title, detail, allowWait = false) => {
    if (IS_SMOKE_TEST || recoveryPromptOpen || windowClosing || mainWindow.isDestroyed()) return;
    recoveryPromptOpen = true;
    try {
      const buttons = allowWait ? ['继续等待', '重新加载', '退出应用'] : ['重新加载', '退出应用'];
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: 'CoinFlow',
        message: title,
        detail,
        buttons,
        defaultId: 0,
        cancelId: 0,
        noLink: true
      });
      if (mainWindow.isDestroyed()) return;
      const chosen = buttons[response];
      if (chosen === '重新加载') {
        mainWindow.reload();
      } else if (chosen === '退出应用') {
        app.quit();
      }
    } catch (error) {
      console.warn('[Window] Recovery prompt failed:', error);
    } finally {
      recoveryPromptOpen = false;
    }
  };

  mainWindow.webContents.on('did-finish-load', () => {
    loadFailureRetried = false;
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // -3 = ERR_ABORTED，被新加载主动中断，不算失败
    if (!loadFailureRetried) {
      loadFailureRetried = true;
      setTimeout(() => {
        if (!mainWindow.isDestroyed()) {
          mainWindow.loadURL(`${APP_SCHEME}://app/index.html`).catch(() => {});
        }
      }, 800);
      return;
    }
    promptRecovery('界面加载失败', `错误码 ${errorCode} ${errorDescription || ''}`.trim());
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    const reason = details && details.reason ? details.reason : 'unknown';
    if (reason === 'clean-exit' || windowClosing) return; // 主动 reload/关闭时的正常退出
    if (IS_SMOKE_TEST) {
      if (!mainWindow.isDestroyed()) {
        mainWindow.reload();
      }
      return;
    }
    promptRecovery('界面进程异常退出', `原因：${reason}。账本数据保存在 Documents 目录，不受影响。`);
  });

  mainWindow.webContents.on('unresponsive', () => {
    promptRecovery('界面长时间无响应', '可以继续等待其恢复，或重新加载界面（账本数据不受影响）。', true);
  });

  mainWindow.loadURL(`${APP_SCHEME}://app/index.html`).catch(() => {});
  activeMainWindow = mainWindow;
  mainWindow.on('closed', () => {
    if (activeMainWindow === mainWindow) {
      activeMainWindow = null;
    }
  });
  return mainWindow;
}

function normalizeSaveData(data, encoding = 'utf8') {
  if (typeof data === 'string') {
    return Buffer.from(data, encoding);
  }

  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }

  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }

  if (data && data.type === 'Buffer' && Array.isArray(data.data)) {
    return Buffer.from(data.data);
  }

  if (Array.isArray(data)) {
    return Buffer.from(data);
  }

  throw new Error('Unsupported file payload');
}

// 渲染层传入的保存对话框 filters 只做形状白名单校验，畸形项回退到「All Files」。
function sanitizeDialogFilters(filters) {
  const fallback = [{ name: 'All Files', extensions: ['*'] }];
  if (!Array.isArray(filters)) {
    return fallback;
  }
  const cleaned = filters
    .filter(item => item && typeof item.name === 'string' && Array.isArray(item.extensions))
    .map(item => ({
      name: item.name.slice(0, 120),
      extensions: item.extensions
        .filter(ext => typeof ext === 'string')
        .map(ext => ext.replace(/[^a-zA-Z0-9*]/g, '').slice(0, 20))
        .filter(Boolean)
    }))
    .filter(item => item.extensions.length > 0);
  return cleaned.length > 0 ? cleaned : fallback;
}

function registerIpcHandlers() {
  // 读写都套超时：Documents 落在网络盘/被同步盘挂起时，fs 调用可能永不 settle，
  // 没有超时的话渲染层会一直 pending、连「重试」都触发不了。
  ipcMain.handle('coinflow:ledger-read', async () => {
    return withTimeout(readLedgerFile(), LEDGER_IPC_READ_TIMEOUT_MS, '读取账本超时，请检查账本目录是否可访问');
  });

  ipcMain.handle('coinflow:ledger-write', async (_event, payload = {}) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('账本写入失败：payload 必须是账本对象');
    }
    return withTimeout(writeLedgerFile(payload), LEDGER_IPC_WRITE_TIMEOUT_MS, '写入账本超时，请检查磁盘空间或同步盘占用');
  });

  ipcMain.handle('coinflow:ledger-path', () => getLedgerPaths());

  ipcMain.handle('coinflow:save-file', async (event, payload = {}) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    const defaultPath = String(payload.defaultPath || 'CoinFlow-export.dat');
    const filters = sanitizeDialogFilters(payload.filters);
    const buffer = normalizeSaveData(payload.data, payload.encoding);

    if (IS_SMOKE_TEST) {
      const exportDir = process.env.COINFLOW_SMOKE_EXPORT_DIR || path.join(os.tmpdir(), 'coinflow-smoke-exports');
      await fs.promises.mkdir(exportDir, { recursive: true });
      const safeName = path.basename(defaultPath).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
      const filePath = path.join(exportDir, safeName || 'CoinFlow-export.dat');
      await fs.promises.writeFile(filePath, buffer);
      return { canceled: false, filePath };
    }

    const result = await dialog.showSaveDialog(ownerWindow, {
      title: '保存 CoinFlow 导出文件',
      defaultPath,
      filters
    });

    if (result.canceled || !result.filePath) {
      return { canceled: true };
    }

    await fs.promises.writeFile(result.filePath, buffer);
    return { canceled: false, filePath: result.filePath };
  });

  // 应用信息（版本号等），供「关于」面板显示
  ipcMain.handle('coinflow:get-app-info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    isPackaged: app.isPackaged,
    ledgerPath: getLedgerPaths().ledgerPath
  }));

  // 查询最新缓存的更新状态，确保渲染进程后挂载时也能同步下载进度/就绪状态
  ipcMain.handle('coinflow:get-update-status', () => lastUpdateStatus);

  // 手动「检查更新」。开发态（未打包）直接返回提示，避免 electron-updater 抛错。
  ipcMain.handle('coinflow:check-update', async () => {
    if (!app.isPackaged) {
      return { state: 'dev' };
    }
    if (downloadedUpdateInfo) {
      const status = { state: 'downloaded', version: downloadedUpdateInfo.version || '' };
      sendUpdateStatus(status);
      return status;
    }
    if (updateDownloadInProgress) {
      const status = lastUpdateStatus && lastUpdateStatus.state === 'downloading'
        ? lastUpdateStatus
        : { state: 'downloading', percent: 0 };
      sendUpdateStatus(status);
      return status;
    }
    try {
      const result = await withTimeout(
        requestUpdateCheck(),
        30000,
        '检查更新超时，请稍后重试'
      );
      return { state: 'checked', version: result && result.updateInfo ? result.updateInfo.version : null };
    } catch (error) {
      const message = describeUpdateError(error);
      sendUpdateStatus({ state: 'error', message });
      return { state: 'error', message };
    }
  });

  // 下载完成后由渲染层触发：退出并安装新版本
  ipcMain.handle('coinflow:quit-and-install', () => {
    if (!app.isPackaged) {
      return { ok: false, reason: 'dev' };
    }
    if (!downloadedUpdateInfo) {
      sendUpdateStatus({ state: 'error', message: '更新尚未下载完成，请等待下载结束后重试' });
      return { ok: false, reason: 'no-update' };
    }
    setImmediate(() => autoUpdater.quitAndInstall());
    return { ok: true };
  });
}

let ledgerEnvNoticeLogged = false;

function getLedgerPaths() {
  // smoke 隔离目录优先于一切；COINFLOW_LEDGER_DIR 只在未打包的开发态生效，
  // 防止正式安装版被残留环境变量把账本静默重定向到别处。
  const envDir = process.env.COINFLOW_LEDGER_DIR;
  if (envDir && !ledgerEnvNoticeLogged) {
    ledgerEnvNoticeLogged = true;
    if (app.isPackaged) {
      console.warn('[Ledger] COINFLOW_LEDGER_DIR 在正式安装版中不生效，已忽略');
    } else if (IS_SMOKE_TEST) {
      console.warn('[Ledger] 冒烟测试使用独立账本目录，COINFLOW_LEDGER_DIR 已忽略');
    } else {
      console.warn(`[Ledger] COINFLOW_LEDGER_DIR 生效，账本目录改为：${envDir}`);
    }
  }

  const ledgerDir = IS_SMOKE_TEST
    ? path.join(app.getPath('userData'), 'Ledger')
    : ((!app.isPackaged && envDir) || path.join(app.getPath('documents'), 'CoinFlow', 'Ledger'));

  return {
    ledgerDir,
    ledgerPath: path.join(ledgerDir, 'coinflow-ledger.json'),
    backupPath: path.join(ledgerDir, 'coinflow-ledger.json.bak'),
    tempPath: path.join(ledgerDir, 'coinflow-ledger.json.tmp'),
    backupDir: path.join(ledgerDir, 'Backups')
  };
}

const DAILY_BACKUP_KEEP = 14;
const LEDGER_IPC_READ_TIMEOUT_MS = 20000;
const LEDGER_IPC_WRITE_TIMEOUT_MS = 60000;

// 秒级之外再带毫秒，避免同一秒内连续两次快照（如 corrupt + pre-shrink）撞同名互相覆盖。
function formatStamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}${String(date.getMilliseconds()).padStart(3, '0')}`;
}

// 每天第一次成功写入后，把账本快照复制到 Backups\，最多保留最近 DAILY_BACKUP_KEEP 天。
// 这样即使主文件和 .bak 同时出问题，仍有最近两周的每日快照可回溯。
async function rotateDailyBackup(paths) {
  try {
    const day = formatStamp().slice(0, 8);
    const dailyPath = path.join(paths.backupDir, `coinflow-ledger-${day}.json`);
    if (fs.existsSync(dailyPath)) return;

    await fs.promises.mkdir(paths.backupDir, { recursive: true });
    await fs.promises.copyFile(paths.ledgerPath, dailyPath);

    const entries = await fs.promises.readdir(paths.backupDir);
    const dailyBackups = entries
      .filter(name => /^coinflow-ledger-\d{8}\.json$/.test(name))
      .sort();
    for (const name of dailyBackups.slice(0, Math.max(0, dailyBackups.length - DAILY_BACKUP_KEEP))) {
      await removeIfExists(path.join(paths.backupDir, name));
    }
  } catch (error) {
    console.warn('[Ledger] Daily backup rotation failed:', error);
  }
}

// pre-shrink / corrupt 快照不参与 14 天日备轮换，这里按「各保留最近 AUX_BACKUP_KEEP 份」兜底，
// 防止长期累积（文件名内嵌时间戳，字典序即时间序）。
const AUX_BACKUP_KEEP = 10;

async function pruneAuxiliaryBackups(backupDir) {
  try {
    if (!fs.existsSync(backupDir)) return;
    const entries = await fs.promises.readdir(backupDir);
    const groups = [
      // 时间戳为 YYYYMMDD-HHMMSSmmm；兼容旧的 \d{6} 秒级命名。
      /^coinflow-ledger\.pre-shrink-\d{8}-\d{6,9}\.json$/,
      /\.corrupt-\d{8}-\d{6,9}$/
    ];
    for (const pattern of groups) {
      const matches = entries.filter(name => pattern.test(name)).sort();
      for (const name of matches.slice(0, Math.max(0, matches.length - AUX_BACKUP_KEEP))) {
        await removeIfExists(path.join(backupDir, name));
      }
    }
  } catch (error) {
    console.warn('[Ledger] Auxiliary backup pruning failed:', error);
  }
}

// 无法解析的账本文件先原样隔离保存，绝不允许后续写入把「唯一的现场」覆盖掉。
async function quarantineCorruptFile(filePath, paths) {
  try {
    if (!fs.existsSync(filePath)) return null;
    await fs.promises.mkdir(paths.backupDir, { recursive: true });
    const target = path.join(paths.backupDir, `${path.basename(filePath)}.corrupt-${formatStamp()}`);
    await fs.promises.copyFile(filePath, target);
    await pruneAuxiliaryBackups(paths.backupDir);
    return target;
  } catch (error) {
    console.warn('[Ledger] Failed to quarantine corrupt ledger:', error);
    return null;
  }
}

function emptyLedger() {
  return LedgerCore.emptyLedger();
}

// 同步盘检测：覆盖 OneDrive / iCloud / Dropbox / 坚果云常见路径。
function isCloudSyncedDir(ledgerDir) {
  return /onedrive|icloud|dropbox|nutstore|坚果云/i.test(ledgerDir);
}

// 账本目录继承 Documents 默认 ACL，仅收窄目录本身并开启 (OI)(CI) 继承，
// 不加 /t 递归遍历，避免启动时与账本读写争抢文件句柄导致卡顿。
let ledgerAclHardened = false;
function hardenLedgerDirAcl(ledgerDir) {
  if (ledgerAclHardened || IS_SMOKE_TEST || process.platform !== 'win32') return;
  ledgerAclHardened = true;
  const user = process.env.USERNAME;
  if (!user) return;
  const domain = process.env.USERDOMAIN;
  const principal = domain ? `${domain}\\${user}` : user;
  execFile('icacls', [
    ledgerDir, '/inheritance:r', '/c', '/q',
    '/grant:r', `${principal}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'
  ], (error) => {
    if (error) {
      console.warn('[Ledger] ACL hardening skipped:', error.message);
    }
  });
}

async function readLedgerFile() {
  const result = await readLedgerFileFromDisk();
  if (isCloudSyncedDir(result.ledgerDir)) {
    result.cloudSynced = true;
  }
  return result;
}

async function readLedgerFileFromDisk() {
  const paths = getLedgerPaths();
  if (!IS_SMOKE_TEST && (app.isPackaged || !process.env.COINFLOW_LEDGER_DIR)) {
    try {
      const migration = await migrateLegacyLedger({
        homeDir: process.env.USERPROFILE || os.homedir(),
        targetPaths: paths
      });
      if (migration) {
        console.warn(
          `[Ledger] Adopted fuller ledger (${migration.count} records) from ${migration.source}`
        );
      }
    } catch (error) {
      console.error('[Ledger] Legacy ledger migration skipped:', error);
    }
  }
  await fs.promises.mkdir(paths.ledgerDir, { recursive: true });
  hardenLedgerDirAcl(paths.ledgerDir);

  if (!fs.existsSync(paths.ledgerPath)) {
    return {
      exists: false,
      ledgerPath: paths.ledgerPath,
      ledgerDir: paths.ledgerDir,
      data: emptyLedger()
    };
  }

  try {
    const data = await readJsonFile(paths.ledgerPath);
    lastPersistedTxCount = Array.isArray(data && data.transactions) ? data.transactions.length : 0;
    return {
      exists: true,
      ledgerPath: paths.ledgerPath,
      ledgerDir: paths.ledgerDir,
      data
    };
  } catch (error) {
    console.error('[Ledger] Failed to read primary ledger:', error);
    await quarantineCorruptFile(paths.ledgerPath, paths);
  }

  if (fs.existsSync(paths.backupPath)) {
    try {
      const backupData = await readJsonFile(paths.backupPath);
      await fs.promises.copyFile(paths.backupPath, paths.ledgerPath);
      lastPersistedTxCount = Array.isArray(backupData && backupData.transactions) ? backupData.transactions.length : 0;
      return {
        exists: true,
        recovered: true,
        warning: '主账本文件损坏，已从备份恢复',
        ledgerPath: paths.ledgerPath,
        ledgerDir: paths.ledgerDir,
        data: backupData
      };
    } catch (backupError) {
      console.error('[Ledger] Failed to recover from backup ledger:', backupError);
      await quarantineCorruptFile(paths.backupPath, paths);
    }
  }

  return {
    exists: true,
    recoveryFailed: true,
    warning: '账本文件损坏且备份不可用，已临时载入空账本（损坏文件已隔离保存在 Backups 目录）',
    ledgerPath: paths.ledgerPath,
    ledgerDir: paths.ledgerDir,
    data: emptyLedger()
  };
}

// 最近一次成功持久化的交易条数，用于识别「疑似误删」的大幅缩水写入。
let lastPersistedTxCount = null;
// 主进程内串行化所有账本写入，避免两个并发写共用同一个 .tmp 文件互相踩踏。
let ledgerFileWriteChain = Promise.resolve();

function writeLedgerFile(payload = {}) {
  const queued = ledgerFileWriteChain.then(() => writeLedgerFileNow(payload));
  ledgerFileWriteChain = queued.catch(() => {});
  return queued;
}

async function writeLedgerFileNow(payload = {}) {
  const paths = getLedgerPaths();
  try {
    await fs.promises.mkdir(paths.ledgerDir, { recursive: true });
    hardenLedgerDirAcl(paths.ledgerDir);

    const data = {
      ...emptyLedger(),
      ...payload,
      schemaVersion: 1,
      app: 'CoinFlow',
      storage: 'documents-ledger-json',
      updatedAt: new Date().toISOString()
    };
    data.transactions = Array.isArray(data.transactions) ? data.transactions : [];
    data.categories = Array.isArray(data.categories) ? data.categories : [];

    // 读取现有账本一次：既补全「本进程未 read 过、磁盘账本被外部改过」场景下的缩水判断基数，
    // 也确认现有文件完好——损坏的主文件不能再覆盖最后一份完好的 .bak，而是隔离保存。
    let previousTxCount = lastPersistedTxCount;
    let existingFileValid = false;
    if (fs.existsSync(paths.ledgerPath)) {
      try {
        const existing = await readJsonFile(paths.ledgerPath);
        existingFileValid = true;
        if (previousTxCount === null && Array.isArray(existing && existing.transactions)) {
          previousTxCount = existing.transactions.length;
        }
      } catch (readError) {
        console.warn('[Ledger] Existing ledger unreadable before write; quarantining instead of backing up:', readError);
      }
    }

    // 缩水保护：一次写入若让交易数掉到原来的一半以下（且原来至少有 20 条），
    // 先把当前磁盘上的账本原样快照到 Backups\，再继续写。清空账本等合法操作不受阻，
    // 但任何「误清空 / 异常状态覆盖」都留有完整可恢复的现场。
    const nextCount = data.transactions.length;
    if (
      typeof previousTxCount === 'number' &&
      previousTxCount >= 20 &&
      nextCount < previousTxCount / 2 &&
      existingFileValid
    ) {
      try {
        await fs.promises.mkdir(paths.backupDir, { recursive: true });
        const snapshotPath = path.join(paths.backupDir, `coinflow-ledger.pre-shrink-${formatStamp()}.json`);
        await fs.promises.copyFile(paths.ledgerPath, snapshotPath);
        console.warn(`[Ledger] Transaction count shrinking ${previousTxCount} -> ${nextCount}; snapshot saved to ${snapshotPath}`);
      } catch (snapshotError) {
        console.warn('[Ledger] Failed to write pre-shrink snapshot:', snapshotError);
      }
    }

    const json = `${JSON.stringify(data, null, 2)}\n`;
    // 写 tmp 后立即 fsync 再回读校验：缩小掉电窗口内「rename 已返回成功、
    // 页缓存却未落盘」的丢失面。
    const tempHandle = await fs.promises.open(paths.tempPath, 'w');
    try {
      await tempHandle.writeFile(json, 'utf8');
      await tempHandle.sync();
    } finally {
      await tempHandle.close();
    }
    JSON.parse(await fs.promises.readFile(paths.tempPath, 'utf8'));

    if (fs.existsSync(paths.ledgerPath)) {
      if (existingFileValid) {
        // .bak 也走「写临时文件 + rename」原子替换，避免崩溃窗口内留下半截 .bak。
        const backupTempPath = `${paths.backupPath}.tmp`;
        await fs.promises.copyFile(paths.ledgerPath, backupTempPath);
        await fs.promises.rename(backupTempPath, paths.backupPath);
      } else {
        await quarantineCorruptFile(paths.ledgerPath, paths);
      }
    }

    await fs.promises.rename(paths.tempPath, paths.ledgerPath);
    // 目录项 fsync 尽力而为（部分平台/文件系统对目录 fsync 会报 EINVAL）。
    try {
      const dirHandle = await fs.promises.open(paths.ledgerDir, 'r');
      try {
        await dirHandle.sync();
      } finally {
        await dirHandle.close();
      }
    } catch (syncError) {
      console.warn('[Ledger] Directory fsync skipped:', syncError && syncError.message);
    }
    lastPersistedTxCount = nextCount;
    await rotateDailyBackup(paths);
    await pruneAuxiliaryBackups(paths.backupDir);
    return {
      ok: true,
      ledgerPath: paths.ledgerPath,
      backupPath: fs.existsSync(paths.backupPath) ? paths.backupPath : null,
      bytes: Buffer.byteLength(json, 'utf8')
    };
  } catch (error) {
    await removeIfExists(paths.tempPath);
    const detail = error && error.message ? error.message : String(error);
    throw new Error(`账本写入失败：${detail}`);
  }
}

async function readJsonFile(filePath) {
  return JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
}

async function removeIfExists(filePath) {
  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    if (!error || error.code !== 'ENOENT') {
      console.warn('[Ledger] Failed to remove temp file:', error);
    }
  }
}

function withTimeout(promise, timeoutMs, message) {
  let timeoutId = null;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  });
}

// 把 electron-updater 抛出的原始错误（含堆栈、GitHub 响应体、request-id）归一成
// 一句简短、普通用户也看得懂的中文提示，避免把整段技术细节暴露到「关于」面板。
function describeUpdateError(error) {
  const statusCode = error && error.statusCode;
  const rawMessage = (error && error.message) || String(error || '');

  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENETUNREACH|getaddrinfo|network/i.test(rawMessage)) {
    return '网络连接失败，请检查网络后重试';
  }
  if (statusCode === 404 || /\b404\b/.test(rawMessage)) {
    return '暂无可用更新（服务器尚未发布新版本）';
  }
  if (statusCode === 403 || /\b403\b/.test(rawMessage)) {
    return '暂时无法访问更新服务（403），请稍后重试';
  }
  const httpMatch = !statusCode ? rawMessage.match(/\b(4\d\d|5\d\d)\b/) : null;
  const code = statusCode || (httpMatch && Number(httpMatch[1]));
  if (code) {
    return `检查更新失败（${code}），请稍后重试`;
  }
  return '检查更新失败，请稍后重试';
}

// 缓存最近一次更新状态并广播给所有窗口的渲染进程
let lastUpdateStatus = null;
function sendUpdateStatus(payload) {
  lastUpdateStatus = payload;
  BrowserWindow.getAllWindows().forEach((win) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('coinflow:update-status', payload);
    }
  });
}

// 启动后立即检查一次，之后每 UPDATE_CHECK_INTERVAL_MS 复查一次；
// 「关于 → 检查更新」的手动入口与它们共用同一把 in-flight 锁。
const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
let updateCheckInFlight = null;
let updateDownloadInProgress = false;
let downloadedUpdateInfo = null;

function requestUpdateCheck() {
  if (updateCheckInFlight) {
    return updateCheckInFlight;
  }
  const pending = autoUpdater.checkForUpdates().finally(() => {
    if (updateCheckInFlight === pending) {
      updateCheckInFlight = null;
    }
  });
  updateCheckInFlight = pending;
  return pending;
}

function checkForUpdatesQuietly() {
  if (updateDownloadInProgress || downloadedUpdateInfo) return;
  requestUpdateCheck().catch((error) => {
    sendUpdateStatus({ state: 'error', message: describeUpdateError(error) });
  });
}

let autoUpdaterWired = false;
function wireAutoUpdater() {
  if (autoUpdaterWired) return;
  autoUpdaterWired = true;

  // 检查到新版后自动下载；下载完成后等用户在「关于」面板点击重启安装。
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => sendUpdateStatus({ state: 'checking' }));
  autoUpdater.on('update-available', (info) => {
    updateDownloadInProgress = true;
    sendUpdateStatus({ state: 'available', version: info && info.version });
  });
  autoUpdater.on('update-not-available', (info) => sendUpdateStatus({ state: 'latest', version: info && info.version }));
  autoUpdater.on('download-progress', (progress) => sendUpdateStatus({
    state: 'downloading',
    percent: Math.round((progress && progress.percent) || 0)
  }));
  autoUpdater.on('update-downloaded', (info) => {
    updateDownloadInProgress = false;
    downloadedUpdateInfo = info || true;
    sendUpdateStatus({ state: 'downloaded', version: info && info.version });
  });
  autoUpdater.on('error', (error) => {
    updateDownloadInProgress = false;
    sendUpdateStatus({
      state: 'error',
      message: describeUpdateError(error)
    });
  });

  // 打包版启动后主动检查一次并周期复查——「自动更新」不应依赖用户手动点击。
  if (app.isPackaged) {
    checkForUpdatesQuietly();
    const timer = setInterval(checkForUpdatesQuietly, UPDATE_CHECK_INTERVAL_MS);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const targetWindow = activeMainWindow || BrowserWindow.getAllWindows()[0];
    if (!targetWindow || targetWindow.isDestroyed()) return;
    if (targetWindow.isMinimized()) {
      targetWindow.restore();
    }
    targetWindow.show();
    targetWindow.focus();
  });

  app.whenReady().then(async () => {
    // 纯本地单页应用不需要任何 Web 权限（通知、媒体、定位等），请求一律拒绝。
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false);
    });
    await registerLocalProtocol();
    registerIpcHandlers();
    if (!IS_SMOKE_TEST) {
      wireAutoUpdater();
    }
    const mainWindow = createMainWindow();

    if (IS_SMOKE_TEST) {
      runSmokeTest(mainWindow);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
