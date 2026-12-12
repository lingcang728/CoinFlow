// CoinFlow Electron smoke test（从 main.js 抽离）。
// 仅在 COINFLOW_SMOKE_TEST=1 或 --coinflow-smoke 时由 main.js 调用：npm run smoke:desktop
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP_SCHEME = 'coinflow';

// 打包版一律忽略冒烟入口：防止安装包里残留 COINFLOW_SMOKE_TEST 环境变量时跑测试后退出。
// 除环境变量外也支持 `electron . --coinflow-smoke`（npm 脚本默认 shell 无关的写法）。
const IS_SMOKE_TEST = !app.isPackaged && (
  process.env.COINFLOW_SMOKE_TEST === '1' ||
  process.argv.includes('--coinflow-smoke')
);

const smokePipeClosed = {
  stdout: false,
  stderr: false
};

function isBrokenPipeError(error) {
  return Boolean(error && (error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED'));
}

function handleSmokeStreamError(streamName, error) {
  if (isBrokenPipeError(error)) {
    smokePipeClosed[streamName] = true;
  }
}

function writeSmokeLine(line, streamName = 'stdout') {
  if (!IS_SMOKE_TEST) {
    if (streamName === 'stderr') {
      console.error(line);
    } else {
      console.log(line);
    }
    return;
  }

  const stream = streamName === 'stderr' ? process.stderr : process.stdout;
  if (!stream || stream.destroyed || stream.writableEnded || smokePipeClosed[streamName]) {
    return;
  }

  try {
    stream.write(`${line}\n`, (error) => {
      if (error) {
        handleSmokeStreamError(streamName, error);
      }
    });
  } catch (error) {
    handleSmokeStreamError(streamName, error);
  }
}

// 须在 app ready 之前调用：调整渲染开关与临时 userData，避免污染真实账本。
function setupSmokeEnvironment() {
  if (!IS_SMOKE_TEST) return;
  process.stdout.on('error', (error) => handleSmokeStreamError('stdout', error));
  process.stderr.on('error', (error) => handleSmokeStreamError('stderr', error));
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.setPath('userData', path.join(os.tmpdir(), `coinflow-smoke-profile-${process.pid}`));
}

function waitForRendererLoad(mainWindow) {
  const webContents = mainWindow.webContents;
  if (!webContents.isLoading() && webContents.getURL().startsWith(`${APP_SCHEME}://`)) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    // 冷启动（首次运行 / 杀毒扫描 / 磁盘冷读）下 10s 会误报，放宽到 30s。
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Renderer load timed out'));
    }, 30000);
    const cleanup = () => {
      clearTimeout(timer);
      webContents.removeListener('did-finish-load', onLoaded);
      webContents.removeListener('dom-ready', onLoaded);
      webContents.removeListener('did-fail-load', onFailed);
    };
    const onLoaded = () => {
      if (!webContents.getURL().startsWith(`${APP_SCHEME}://`)) return;
      cleanup();
      resolve();
    };
    const onFailed = (_event, code, description) => {
      cleanup();
      reject(new Error(`Renderer failed to load: ${code} ${description}`));
    };

    webContents.on('did-finish-load', onLoaded);
    webContents.on('dom-ready', onLoaded);
    webContents.on('did-fail-load', onFailed);
  });
}

async function runSmokeTest(mainWindow) {
  const runStartedAt = Date.now();
  const runId = `${new Date(runStartedAt).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${process.pid}`;
  const explicitScreenshotPath = process.env.COINFLOW_SMOKE_SCREENSHOT;
  const screenshotRoot = explicitScreenshotPath
    ? (path.parse(explicitScreenshotPath).dir || os.tmpdir())
    : path.join(os.tmpdir(), `coinflow-smoke-${runId}`);
  const exportDir = process.env.COINFLOW_SMOKE_EXPORT_DIR || path.join(os.tmpdir(), `coinflow-smoke-exports-${runId}`);
  const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  process.env.COINFLOW_SMOKE_EXPORT_DIR = exportDir;

  function mark(stage) {
    writeSmokeLine(`COINFLOW_SMOKE_STAGE=${stage}`);
  }

  async function writeSmokeArtifact(fileName, payload) {
    try {
      await fs.promises.mkdir(screenshotRoot, { recursive: true });
      const filePath = path.join(screenshotRoot, fileName);
      await fs.promises.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
      return filePath;
    } catch (error) {
      writeSmokeLine(`COINFLOW_SMOKE_ARTIFACT_ERROR=${error.stack || error.message}`, 'stderr');
      return null;
    }
  }

  function screenshotPathFor(label) {
    const safeLabel = String(label).replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '') || 'screen';
    if (!explicitScreenshotPath) {
      return path.join(screenshotRoot, `${safeLabel}.png`);
    }

    const parsed = path.parse(explicitScreenshotPath);
    const baseName = parsed.name || 'coinflow-smoke';
    const extension = parsed.ext || '.png';
    return path.join(screenshotRoot, `${baseName}-${safeLabel}-${runId}${extension}`);
  }

  async function evaluateRenderer(source, timeoutMs = 10000) {
    let timer;
    try {
      return await Promise.race([
        mainWindow.webContents.executeJavaScript(source, true),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`Renderer evaluation timed out after ${timeoutMs}ms`)), timeoutMs);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function waitForRendererIdle() {
    await evaluateRenderer(`
      new Promise(async (resolve) => {
        try {
          if (document.fonts && document.fonts.ready) {
            await Promise.race([
              document.fonts.ready,
              new Promise(fontResolve => window.setTimeout(fontResolve, 200))
            ]);
          }
        } catch (_error) {}

        window.setTimeout(resolve, 950);
      })
    `, 5000);
  }

  async function waitForAppReady() {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const ready = await evaluateRenderer(`
        Boolean(
          window.CoinFlowDB &&
          window.CoinFlowCategories &&
          window.CoinFlowUtils &&
          window.CoinFlowRecordForm &&
          window.CoinFlowCharts &&
          document.getElementById('app-container') &&
          document.querySelector('.desktop-page.active')
        )
      `);
      if (ready) return;
      await wait(100);
    }
    throw new Error('Renderer app did not become ready for smoke test');
  }

  async function reloadRendererForSmoke() {
    mainWindow.webContents.reload();
    await waitForRendererLoad(mainWindow);
    await waitForAppReady();
    await waitForRendererIdle();
  }

  async function collectRendererState(label) {
    return evaluateRenderer(`
      (() => {
        const shell = document.getElementById('app-container');
        const shellRect = shell ? shell.getBoundingClientRect() : { width: 0, height: 0 };
        const activePages = Array.from(document.querySelectorAll('.desktop-page.active')).map(el => el.id);
        const doughnutCard = document.querySelector('.doughnut-card');
        const doughnutCardRect = doughnutCard ? doughnutCard.getBoundingClientRect() : null;
        const legendIssues = Array.from(document.querySelectorAll('#chart-legend-container .legend-value, #chart-legend-container .legend-ratio')).map((el) => {
          const rect = el.getBoundingClientRect();
          return {
            text: el.textContent.trim(),
            className: el.className,
            clientWidth: Math.round(el.clientWidth),
            scrollWidth: Math.round(el.scrollWidth),
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            clippedByBox: el.scrollWidth > el.clientWidth + 1,
            outsideCard: doughnutCardRect ? (rect.left < doughnutCardRect.left - 1 || rect.right > doughnutCardRect.right + 1) : false
          };
        }).filter(item => item.clippedByBox || item.outsideCard);
        const quickAdd = document.querySelector('.desktop-quick-add');
        const quickAddStyle = quickAdd ? window.getComputedStyle(quickAdd) : null;
        const quickAddVisible = Boolean(quickAdd && quickAddStyle &&
          quickAdd.classList.contains('is-open') &&
          quickAddStyle.display !== 'none' &&
          quickAddStyle.visibility !== 'hidden' &&
          quickAddStyle.pointerEvents !== 'none');
        const rootOverflow = document.documentElement.scrollWidth > window.innerWidth + 2;
        const bodyOverflow = document.body.scrollWidth > window.innerWidth + 2;
        const visibleDatePickers = Array.from(document.querySelectorAll('.date-picker-popover')).filter(el => !el.hidden).length;
        const activeDropdowns = document.querySelectorAll('.dropdown-menu.active').length;
        const offenders = Array.from(document.querySelectorAll('body *')).filter((el) => {
          return quickAddVisible || !el.closest('.desktop-quick-add');
        }).map((el) => {
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return {
            tag: el.tagName.toLowerCase(),
            id: el.id || '',
            className: typeof el.className === 'string' ? el.className : '',
            position: style.position,
            transform: style.transform,
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            width: Math.round(rect.width)
          };
        }).filter((item) => item.right > window.innerWidth + 2 || item.left < -2).slice(0, 10);

        return {
          label: ${JSON.stringify(label)},
          url: location.href,
          title: document.title,
          activePages,
          currentPage: typeof window.getCurrentPageId === 'function' ? window.getCurrentPageId() : null,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          rootScrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          shellWidth: Math.round(shellRect.width),
          shellHeight: Math.round(shellRect.height),
          horizontalOverflow: rootOverflow || bodyOverflow,
          legendIssues,
          quickAddOpen: document.body.classList.contains('quick-add-open'),
          quickAddVisible,
          visibleDatePickers,
          activeDropdowns,
          bottomNavPresent: Boolean(document.querySelector('.bottom-nav')),
          pageAddPresent: Boolean(document.getElementById('page-add')),
          rendererTimestamp: Date.now(),
          offenders
        };
      })()
    `);
  }

  async function verifyStatisticsScroll() {
    return evaluateRenderer(`
      (() => {
        const stack = document.querySelector('.desktop-content');
        if (!stack) {
          return { present: false, canScroll: false, scrolled: false };
        }

        const previousTop = stack.scrollTop;
        const maxScrollTop = Math.max(0, stack.scrollHeight - stack.clientHeight);
        stack.scrollTop = maxScrollTop;
        const scrolledTop = stack.scrollTop;
        stack.scrollTop = previousTop;

        return {
          present: true,
          clientHeight: Math.round(stack.clientHeight),
          scrollHeight: Math.round(stack.scrollHeight),
          maxScrollTop: Math.round(maxScrollTop),
          canScroll: maxScrollTop > 2,
          scrolled: scrolledTop > 2
        };
      })()
    `, 5000);
  }

  async function verifyQuickAddAutoClose() {
    await resizeForLayoutCheck(1280, 800);
    return evaluateRenderer(`
      (async () => {
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        const getPanelState = () => {
          const panel = document.querySelector('.desktop-quick-add');
          if (!panel) return { present: false, visible: false };
          const rect = panel.getBoundingClientRect();
          const style = window.getComputedStyle(panel);
          const visible = panel.classList.contains('is-open') &&
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            style.pointerEvents !== 'none';
          return {
            present: true,
            visible,
            display: style.display,
            visibility: style.visibility,
            opacity: style.opacity,
            pointerEvents: style.pointerEvents,
            transform: style.transform,
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            width: Math.round(rect.width)
          };
        };

        window.navigateToPage('add');
        await wait(260);
        const opened = document.body.classList.contains('quick-add-open');
        const panelAfterOpen = getPanelState();
        const visibleAfterOpen = panelAfterOpen.visible;

        window.navigateToPage('statistics');
        await wait(260);
        const closedAfterNavigation = !document.body.classList.contains('quick-add-open');
        const panelAfterNavigation = getPanelState();
        const hiddenAfterNavigation = !panelAfterNavigation.visible;
        const currentPage = typeof window.getCurrentPageId === 'function' ? window.getCurrentPageId() : null;

        window.navigateToPage('dashboard');
        await wait(120);

        return {
          opened,
          visibleAfterOpen,
          closedAfterNavigation,
          hiddenAfterNavigation,
          currentPage,
          panelAfterOpen,
          panelAfterNavigation,
          width: window.innerWidth,
          height: window.innerHeight
        };
      })()
    `, 5000);
  }

  async function captureFreshScreenshot(label) {
    await waitForRendererIdle();
    const filePath = screenshotPathFor(label);
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.rm(filePath, { force: true });

    if (typeof mainWindow.webContents.invalidate === 'function') {
      mainWindow.webContents.invalidate();
    }
    await mainWindow.webContents.capturePage().catch(() => mainWindow.capturePage());
    await wait(300);

    const stateBeforeCapture = await collectRendererState(label);
    const captureStartedAt = Date.now();
    const image = await mainWindow.webContents.capturePage().catch(() => mainWindow.capturePage());
    const buffer = image.toPNG();
    if (!buffer || buffer.length < 1024) {
      throw new Error(`Smoke screenshot ${label} is empty`);
    }

    await fs.promises.writeFile(filePath, buffer);
    const stat = await fs.promises.stat(filePath);
    if (stat.size !== buffer.length || stat.mtimeMs < captureStartedAt - 1000 || stat.mtimeMs < runStartedAt - 1000) {
      throw new Error(`Smoke screenshot ${label} was not freshly written`);
    }

    return {
      label,
      filePath,
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
      capturedAt: new Date(captureStartedAt).toISOString(),
      stateBeforeCapture
    };
  }

  async function resetRendererToDashboard() {
    return evaluateRenderer(`
      (async () => {
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        const smokeNote = ${JSON.stringify(`Smoke realtime ${runId}`)};
        const budgetConfig = {
          id: 'current',
          monthlyIncome: 2800,
          savingsTarget: 0,
          categoryBudgets: {
            food: 1000,
            drinks: 300,
            shopping: 700,
            transport: 220,
            entertainment: 320,
            housing: 240,
            social: 120,
            study: 100
          }
        };
        const seedRecords = [
          { amount: 15, category: 'drinks', note: '一点点奶茶', date: '2026-05-30' },
          { amount: 68.90, category: 'shopping', note: '拼多多购物', date: '2026-05-29' },
          { amount: 2, category: 'transport', note: '公交车', date: '2026-05-29' },
          { amount: 50, category: 'entertainment', note: '王者荣耀充值', date: '2026-05-28' },
          { amount: 935, category: 'food', note: '本月餐饮', date: '2026-05-27' },
          { amount: 220, category: 'drinks', note: '零食饮品', date: '2026-05-27' },
          { amount: 621.10, category: 'shopping', note: '生活网购', date: '2026-05-26' },
          { amount: 208, category: 'transport', note: '交通出行', date: '2026-05-26' },
          { amount: 270, category: 'entertainment', note: '娱乐订阅', date: '2026-05-25' },
          { amount: 160, category: 'housing', note: '宿舍生活', date: '2026-05-25' },
          { amount: 80, category: 'social', note: '社交聚餐', date: '2026-05-24' },
          { amount: 2789, category: 'transport', note: '预算压力测试', date: '2026-05-24' }
        ];

        const click = (selector) => {
          const el = document.querySelector(selector);
          if (!el) throw new Error('Missing selector: ' + selector);
          el.click();
          return el;
        };
        const waitUntil = async (predicate, timeout = 5000) => {
          const deadline = Date.now() + timeout;
          while (Date.now() < deadline) {
            if (await predicate()) return true;
            await wait(80);
          }
          return false;
        };

        await window.CoinFlowDB.clearTransactions();
        await window.CoinFlowDB.saveBudgetConfig(budgetConfig);
        await window.CoinFlowCategories.resetToDefaultCategories();

        window.CoinFlowState.currentYear = 2026;
        window.CoinFlowState.currentMonth = 5;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        document.body.classList.remove('quick-add-open');
        document.querySelectorAll('.dropdown-menu.active').forEach(el => el.classList.remove('active'));
        const toast = document.getElementById('coinflow-toast');
        if (toast) toast.remove();
        const successToast = document.getElementById('save-success-toast');
        if (successToast) successToast.classList.remove('active');

        window.navigateToPage('dashboard');
        window.CoinFlowUtils.events.emit('dataChanged');
        await wait(300);

        window.navigateToPage('add');
        await wait(150);
        const amountInput = document.getElementById('add-amount-input');
        amountInput.value = '25.00';
        amountInput.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('add-note-input').value = smokeNote;
        document.getElementById('add-date-input').value = '2026-05-30';
        const picker = window.CoinFlowDatePicker.attach(document.getElementById('add-date-input'), {
          trigger: document.getElementById('add-date-trigger')
        });
        if (picker && typeof picker.updateLabel === 'function') {
          picker.updateLabel();
        }
        click('#btn-save-record');

        const saved = await waitUntil(async () => {
          const stats = await window.CoinFlowDB.getMonthlyStats(2026, 5);
          return stats.transactions.some(tx => tx.note === smokeNote && tx.amount === 25);
        });
        if (!saved) throw new Error('Smoke UI save did not create the expected record');

        for (const tx of seedRecords) {
          await window.CoinFlowDB.addTransaction(tx);
        }

        const genericCsv = [
          '日期,分类,金额(元),备注',
          '2026-05-23,股票,188.80,基金定投',
          '2026-05-22,车子,260.00,停车油费',
          '2026-05-21,房贷,1200.00,月供',
          '2026-05-20,红包,66.00,家庭红包'
        ].join('\\n');
        const genericFile = new File([new Blob(['\\uFEFF' + genericCsv], { type: 'text/csv;charset=utf-8' })], 'generic-import.csv', { type: 'text/csv' });
        const genericImport = await window.CoinFlowExcel.importFromCSV(genericFile);

        document.body.classList.remove('quick-add-open');
        window.navigateToPage('dashboard');
        window.CoinFlowUtils.events.emit('dataChanged');
        await wait(500);
        if (successToast) successToast.classList.remove('active');
        const lateToast = document.getElementById('coinflow-toast');
        if (lateToast) lateToast.remove();

        const stats = await window.CoinFlowDB.getMonthlyStats(2026, 5);
        const exportResults = {
          csv: await window.CoinFlowExcel.exportToCSV(2026, 5),
          excel: await window.CoinFlowExcel.exportToExcel(2026, 5),
          html: await window.CoinFlowExportHTML.exportToHTML(2026, 5)
        };

        return {
          smokeNote,
          saved,
          seededCount: seedRecords.length + 1 + genericImport.successCount,
          genericImport,
          dynamicCategories: ['股票', '车子', '房贷', '红包'].map(name => {
            const match = window.CoinFlowCategories.getCategoryList().find(cat => cat.name === name);
            return match ? { name: match.name, emoji: match.emoji, color: match.color } : null;
          }),
          totalSpent: stats.totalSpent,
          totalBudget: stats.totalBudget,
          transactionCount: stats.transactions.length,
          exportResults,
          chartReady: Boolean(window.Chart),
          noteMemoryReady: Boolean(window.CoinFlowNoteMemory),
          xlsxReady: Boolean(window.XLSX)
        };
      })()
    `, 25000);
  }

  async function showPage(pageId) {
    await evaluateRenderer(`
      (async () => {
        window.navigateToPage(${JSON.stringify(pageId)});
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        document.body.classList.remove('quick-add-open');
        document.querySelectorAll('.dropdown-menu.active').forEach(el => el.classList.remove('active'));
        const toast = document.getElementById('coinflow-toast');
        if (toast) toast.remove();
        const successToast = document.getElementById('save-success-toast');
        if (successToast) successToast.classList.remove('active');
      })()
    `);
    await wait(350);
  }

  async function openDatePickerForScreenshot() {
    return evaluateRenderer(`
      (async () => {
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        window.navigateToPage('add');
        await wait(150);
        const input = document.getElementById('add-date-input');
        input.value = '2026-05-30';
        const picker = window.CoinFlowDatePicker.attach(input, {
          trigger: document.getElementById('add-date-trigger')
        });
        if (picker && typeof picker.updateLabel === 'function') {
          picker.updateLabel();
        }
        document.getElementById('add-date-trigger').click();
        await wait(180);
        return Boolean(document.querySelector('.date-picker-popover:not([hidden])'));
      })()
    `);
  }

  async function verifyDatePickerMonthNavigation() {
    return evaluateRenderer(`
      (async () => {
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        window.navigateToPage('add');
        await wait(150);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await wait(80);

        const input = document.getElementById('add-date-input');
        const trigger = document.getElementById('add-date-trigger');

        let changeCount = 0;
        const onChange = () => {
          changeCount += 1;
        };
        input.addEventListener('change', onChange);

        const picker = window.CoinFlowDatePicker.attach(input, { trigger });
        if (picker && typeof picker.close === 'function') {
          picker.close();
        }
        input.value = '2026-06-01';
        if (picker && typeof picker.updateLabel === 'function') {
          picker.updateLabel();
        }

        const previewText = () => document.querySelector('.date-picker-popover .wheel-popover-preview')?.textContent.trim() || '';
        const pickerOpen = () => Boolean(document.querySelector('.date-picker-popover:not([hidden])'));
        const clickWheelValue = (columnClass, value) => {
          document.querySelector('.date-picker-popover .' + columnClass + ' [data-value="' + value + '"]')?.click();
        };

        trigger.click();
        await wait(120);
        const opened = pickerOpen();
        const initialMonth = previewText();
        clickWheelValue('wheel-col-month', '5');
        await wait(120);
        const visibleAfterPrev = pickerOpen();
        const afterPrevMonth = previewText();
        clickWheelValue('wheel-col-day', '15');
        await wait(80);
        document.querySelector('.date-picker-popover .wheel-footer-btn.primary')?.click();
        await wait(120);

        const selectedValue = input.value;
        const selectedLabel = trigger.querySelector('[data-date-label]')?.textContent.trim() || '';
        const closedAfterSelection = !pickerOpen();

        trigger.click();
        await wait(120);
        const reopenedMonth = previewText();
        clickWheelValue('wheel-col-month', '6');
        await wait(120);
        const visibleAfterNext = pickerOpen();
        const afterNextMonth = previewText();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        input.removeEventListener('change', onChange);

        return {
          initialMonth,
          opened,
          visibleAfterPrev,
          afterPrevMonth,
          selectedValue,
          selectedLabel,
          closedAfterSelection,
          reopenedMonth,
          visibleAfterNext,
          afterNextMonth,
          changeCount
        };
      })()
    `, 8000);
  }

  async function verifyAmountDecimalKeyboardInput() {
    return evaluateRenderer(`
      (async () => {
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        window.navigateToPage('add');
        await wait(150);

        const input = document.getElementById('add-amount-input');
        if (!input) {
          return { present: false };
        }

        const typeChar = (char) => {
          input.dispatchEvent(new KeyboardEvent('keydown', {
            key: char,
            bubbles: true,
            cancelable: true
          }));
          input.setRangeText(char, input.selectionStart, input.selectionEnd, 'end');
          input.dispatchEvent(new InputEvent('input', {
            bubbles: true,
            inputType: 'insertText',
            data: char
          }));
          input.dispatchEvent(new KeyboardEvent('keyup', {
            key: char,
            bubbles: true
          }));
        };

        input.value = '';
        input.focus();
        input.setSelectionRange(0, 0);
        typeChar('6');
        typeChar('.');
        typeChar('5');

        const typedValue = input.value;
        const selectionStart = input.selectionStart;
        const selectionEnd = input.selectionEnd;
        input.blur();
        input.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
        await wait(80);

        return {
          present: true,
          type: input.type,
          typedValue,
          normalizedValue: input.value,
          selectionStart,
          selectionEnd
        };
      })()
    `, 5000);
  }

  async function verifyTransactionEditFlow() {
    return evaluateRenderer(`
      (async () => {
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        const waitUntil = async (predicate, timeout = 5000) => {
          const deadline = Date.now() + timeout;
          while (Date.now() < deadline) {
            if (await predicate()) return true;
            await wait(80);
          }
          return false;
        };
        window.setCoinFlowMonth(2026, 5);
        window.navigateToPage('transactions');
        window.CoinFlowUtils.events.emit('dataChanged');
        await wait(300);

        const mayRecords = await window.CoinFlowDB.getTransactionsByMonth(2026, 5);
        const target = mayRecords.find(tx => String(tx.note || '').startsWith('Smoke realtime'));
        if (!target) return { found: false };

        const firstRow = Array.from(document.querySelectorAll('#dashboard-ledger-list .ledger-row')).find(row => Number(row.dataset.id) === Number(target.id));
        if (!firstRow) return { found: true, firstRow: false };
        firstRow.click();
        await wait(180);

        const firstAmountInput = document.getElementById('edit-amount');
        const firstDateInput = document.getElementById('edit-date');
        if (!firstAmountInput || !firstDateInput) return { found: true, firstRow: true, firstModal: false };
        firstAmountInput.value = '31.5';
        firstAmountInput.dispatchEvent(new Event('input', { bubbles: true }));
        firstAmountInput.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
        firstDateInput.value = '2026-06-15';
        firstDateInput.dispatchEvent(new Event('change', { bubbles: true }));
        const firstLabel = document.querySelector('#edit-date-trigger [data-date-label]');
        if (firstLabel) firstLabel.textContent = '2026-06-15';
        document.getElementById('btn-update-tx').click();

        const moved = await waitUntil(async () => {
          const updated = await window.CoinFlowDB.getTransactionById(target.id);
          return updated && updated.date === '2026-06-15' && updated.amount === 31.5 &&
            window.CoinFlowState.currentYear === 2026 && window.CoinFlowState.currentMonth === 6;
        });

        window.navigateToPage('dashboard');
        await wait(220);
        const juneRow = Array.from(document.querySelectorAll('#dashboard-ledger-list .ledger-row')).find(row => Number(row.dataset.id) === Number(target.id));
        if (!juneRow) return { found: true, firstRow: true, firstModal: true, moved, juneRow: false };
        juneRow.click();
        await wait(180);

        const secondAmountInput = document.getElementById('edit-amount');
        if (!secondAmountInput) return { found: true, moved, juneRow: true, secondModal: false };
        secondAmountInput.value = '42.5';
        secondAmountInput.dispatchEvent(new Event('input', { bubbles: true }));
        secondAmountInput.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
        document.getElementById('btn-update-tx').click();

        const amountChanged = await waitUntil(async () => {
          const updated = await window.CoinFlowDB.getTransactionById(target.id);
          return updated && updated.date === '2026-06-15' && updated.amount === 42.5;
        });

        await wait(220);
        const deleteRow = Array.from(document.querySelectorAll('#dashboard-ledger-list .ledger-row')).find(row => Number(row.dataset.id) === Number(target.id));
        if (!deleteRow) return { found: true, moved, amountChanged, deleteRow: false };
        deleteRow.click();
        await wait(180);
        // 删除确认现在是应用内弹窗（不再使用原生 confirm），点击弹窗内的「删除」按钮。
        document.getElementById('btn-delete-tx').click();
        const confirmClicked = await waitUntil(() => {
          const okButton = document.querySelector('[data-confirm-ok]');
          if (!okButton) return false;
          okButton.click();
          return true;
        });
        if (!confirmClicked) return { found: true, moved, amountChanged, confirmDialog: false };

        const deleted = await waitUntil(async () => {
          const deletedTx = await window.CoinFlowDB.getTransactionById(target.id);
          return !deletedTx;
        });
        window.setCoinFlowMonth(2026, 5);
        window.navigateToPage('dashboard');
        window.CoinFlowUtils.events.emit('dataChanged');
        await wait(180);

        return {
          found: true,
          firstRow: true,
          firstModal: true,
          moved,
          targetMonth: window.CoinFlowState.currentMonth,
          amountChanged,
          deleted
        };
      })()
    `, 12000);
  }

  async function verifyLedgerRecoveryFlow() {
    const storageInfo = await evaluateRenderer(`
      (async () => {
        const storage = await window.CoinFlowDB.getStorageInfo();
        const recoveryLedger = {
          schemaVersion: 1,
          app: 'CoinFlow',
          storage: 'documents-ledger-json',
          indexedDBMigrationComplete: true,
          indexedDBMigrationCompletedAt: new Date().toISOString(),
          nextTransactionId: 2,
          transactions: [
            { id: 1, amount: 12.34, category: 'food', note: 'backup recovery smoke', date: '2026-07-01', createdAt: Date.now() }
          ],
          categories: [],
          budget: null
        };
        await window.coinflowLedger.write(recoveryLedger);
        await window.coinflowLedger.write({ ...recoveryLedger, nextTransactionId: 3 });
        return storage;
      })()
    `, 8000);

    await fs.promises.writeFile(storageInfo.ledgerPath, '{"broken":', 'utf8');
    await reloadRendererForSmoke();

    const backupRecovery = await evaluateRenderer(`
      (async () => {
        const july = await window.CoinFlowDB.getTransactionsByMonth(2026, 7);
        return {
          recovered: july.some(tx => tx.note === 'backup recovery smoke' && tx.amount === 12.34),
          count: july.length
        };
      })()
    `, 8000);

    const remigrationSetup = await evaluateRenderer(`
      (async () => {
        await new Promise((resolve, reject) => {
          const req = window.indexedDB.open('CoinFlowDB', 2);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('transactions')) {
              db.createObjectStore('transactions', { keyPath: 'id', autoIncrement: true });
            }
          };
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('transactions', 'readwrite');
            const store = tx.objectStore('transactions');
            store.clear();
            store.add({
              amount: 88.88,
              category: 'shopping',
              note: 'stale indexeddb smoke',
              date: '2026-08-01',
              createdAt: Date.now()
            });
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); reject(tx.error); };
          };
        });
        await window.coinflowLedger.write({
          schemaVersion: 1,
          app: 'CoinFlow',
          storage: 'documents-ledger-json',
          indexedDBMigrationComplete: true,
          indexedDBMigrationCompletedAt: new Date().toISOString(),
          nextTransactionId: 1,
          transactions: [],
          categories: [],
          budget: null
        });
        return true;
      })()
    `, 8000);

    await reloadRendererForSmoke();

    const staleMigration = await evaluateRenderer(`
      (async () => {
        const august = await window.CoinFlowDB.getTransactionsByMonth(2026, 8);
        return {
          setup: ${JSON.stringify(Boolean(remigrationSetup))},
          staleAbsent: !august.some(tx => tx.note === 'stale indexeddb smoke'),
          count: august.length
        };
      })()
    `, 8000);

    return { backupRecovery, staleMigration };
  }

  async function verifyIconMatching() {
    return evaluateRenderer(`
      (() => {
        const cases = [
          { name: '牛奶', emoji: '🥛' },
          { name: '酸奶', emoji: '🥛' },
          { name: '奶茶', emoji: '🧋' },
          { name: '房贷', emoji: '🏠' },
          { name: '房贷还款', emoji: '🏠' },
          { name: '车子', emoji: '🚗' },
          { name: '车险', emoji: '🛡️' },
          { name: '公交车', emoji: '🚌' },
          { name: '随便写个新分类', emoji: '🏷️' }
        ];
        const results = cases.map(item => {
          const matched = window.CoinFlowCategories.matchIcon(item.name);
          return {
            name: item.name,
            expected: item.emoji,
            actual: matched && matched.emoji,
            color: matched && matched.color,
            passed: Boolean(matched && matched.emoji === item.emoji)
          };
        });
        return {
          passed: results.every(item => item.passed),
          results
        };
      })()
    `, 5000);
  }

  async function verifyCategoryManagerFlow() {
    return evaluateRenderer(`
      (async () => {
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        const waitUntil = async (predicate, timeout = 5000) => {
          const deadline = Date.now() + timeout;
          while (Date.now() < deadline) {
            if (await predicate()) return true;
            await wait(80);
          }
          return false;
        };
        const getActiveCategory = (key) => window.CoinFlowCategories.getCategoryList().find(cat => cat.key === key);
        const clickCategoryRow = (key) => {
          const row = document.querySelector('#category-manager-list [data-category="' + key + '"]');
          if (!row) throw new Error('Missing category manager row: ' + key);
          row.click();
          return row;
        };
        const saveCategoryName = async (name) => {
          const nameInput = document.getElementById('category-name-input');
          nameInput.value = name;
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
          await wait(180);
          document.getElementById('btn-save-category')?.click();
        };

        const openCategorySettings = async () => {
          if (window.CoinFlowSettings && typeof window.CoinFlowSettings.open === 'function') {
            window.CoinFlowSettings.open('categories');
          } else {
            document.getElementById('btn-open-settings')?.click();
            document.querySelector('[data-settings-tab="categories"]')?.click();
          }
          return waitUntil(() => {
            const modal = document.getElementById('modal-settings');
            const panel = document.getElementById('settings-panel-categories');
            const list = document.getElementById('category-manager-list');
            return Boolean(
              modal && modal.classList.contains('active') &&
              panel && !panel.hidden &&
              list && list.children.length > 0
            );
          });
        };
        const categorySettingsOpen = () => {
          const modal = document.getElementById('modal-settings');
          const panel = document.getElementById('settings-panel-categories');
          return Boolean(modal && modal.classList.contains('active') && panel && !panel.hidden);
        };

        const modalOpened = await openCategorySettings();
        const listEl = document.getElementById('category-manager-list');
        const listInitialScrollTop = listEl ? listEl.scrollTop : 0;
        if (listEl) {
          listEl.scrollTop = listEl.scrollHeight;
          await wait(80);
        }
        const listScroll = listEl ? {
          clientHeight: Math.round(listEl.clientHeight),
          scrollHeight: Math.round(listEl.scrollHeight),
          maxScrollTop: Math.round(Math.max(0, listEl.scrollHeight - listEl.clientHeight)),
          scrolled: listEl.scrollTop > listInitialScrollTop + 2
        } : { clientHeight: 0, scrollHeight: 0, maxScrollTop: 0, scrolled: false };

        const nameInput = document.getElementById('category-name-input');
        const emojiInput = document.getElementById('category-emoji-input');
        const colorInput = document.getElementById('category-color-input');
        nameInput.value = '牛奶';
        nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(180);
        const autoMatchedBeforeSave = emojiInput.value === '🥛' && colorInput.value.toUpperCase() === '#60A5FA';
        document.getElementById('btn-save-category')?.click();

        const created = await waitUntil(() =>
          window.CoinFlowCategories.getCategoryList().some(cat => cat.name === '牛奶')
        );
        const createdCategory = window.CoinFlowCategories.getCategoryList().find(cat => cat.name === '牛奶');
        const iconMatched = createdCategory && createdCategory.emoji === '🥛' && createdCategory.color.toUpperCase() === '#60A5FA';

        const triggerAndConfirmDelete = async () => {
          document.getElementById('btn-delete-category')?.click();
          await waitUntil(() => {
            const okBtn = document.querySelector('[data-confirm-ok]');
            if (!okBtn) return false;
            okBtn.click();
            return true;
          });
        };

        await wait(120);
        await triggerAndConfirmDelete();
        const removed = await waitUntil(() =>
          !window.CoinFlowCategories.getCategoryList().some(cat => cat.name === '牛奶')
        );

        clickCategoryRow('study');
        await wait(120);
        await triggerAndConfirmDelete();
        const defaultDeleted = await waitUntil(() => !getActiveCategory('study'));
        const defaultTombstone = window.CoinFlowCategories.getCategory('study');
        const defaultDeletedMetadataPreserved = Boolean(defaultTombstone && defaultTombstone.deleted && defaultTombstone.name === '学习');

        document.getElementById('btn-reset-category-editor')?.click();
        await saveCategoryName('学习');
        const defaultRestored = await waitUntil(() => {
          const cat = getActiveCategory('study');
          return Boolean(cat && cat.name === '学习' && !cat.deleted);
        });

        const drinksUsedBeforeDelete = await window.CoinFlowDB.countTransactionsByCategory('drinks');
        clickCategoryRow('drinks');
        await wait(120);
        await triggerAndConfirmDelete();
        const usedCategoryDeleted = await waitUntil(() => !getActiveCategory('drinks'));
        const drinksTombstone = window.CoinFlowCategories.getCategory('drinks');
        const usedCategoryMetadataPreserved = Boolean(drinksTombstone && drinksTombstone.deleted && drinksTombstone.name === '奶茶零食');
        const drinksRecordsStillPresent = (await window.CoinFlowDB.countTransactionsByCategory('drinks')) === drinksUsedBeforeDelete && drinksUsedBeforeDelete > 0;

        window.navigateToPage('dashboard');
        await wait(250);
        const filterHasDeletedDrinks = Boolean(document.querySelector('#dashboard-ledger-filters [data-category="drinks"]'));
        const ledgerShowsDeletedCategoryName = Array.from(document.querySelectorAll('.ledger-category'))
          .some(el => el.textContent.trim() === '奶茶零食');

        await openCategorySettings();
        document.getElementById('btn-reset-category-editor')?.click();
        await saveCategoryName('奶茶零食');
        const usedCategoryRestored = await waitUntil(() => {
          const cat = getActiveCategory('drinks');
          return Boolean(cat && cat.name === '奶茶零食' && !cat.deleted);
        });
        const drinksRecordsAfterRestore = await window.CoinFlowDB.countTransactionsByCategory('drinks');

        document.getElementById('btn-close-settings-modal')?.click();
        await wait(120);

        return {
          modalOpened,
          listScroll,
          autoMatchedBeforeSave,
          created,
          iconMatched,
          removed,
          defaultDeleted,
          defaultDeletedMetadataPreserved,
          defaultRestored,
          drinksUsedBeforeDelete,
          usedCategoryDeleted,
          usedCategoryMetadataPreserved,
          drinksRecordsStillPresent,
          filterHasDeletedDrinks,
          ledgerShowsDeletedCategoryName,
          usedCategoryRestored,
          drinksRecordsAfterRestore,
          modalClosed: !document.getElementById('modal-settings')?.classList.contains('active') && !categorySettingsOpen()
        };
      })()
    `, 8000);
  }

  async function resizeForLayoutCheck(width, height) {
    mainWindow.show();
    mainWindow.restore();
    mainWindow.unmaximize();
    mainWindow.setContentSize(width, height);

    for (let attempt = 0; attempt < 12; attempt += 1) {
      await wait(180);
      const [contentWidth, contentHeight] = mainWindow.getContentSize();
      if (Math.abs(contentWidth - width) <= 2 && Math.abs(contentHeight - height) <= 2) {
        return [contentWidth, contentHeight];
      }
      mainWindow.setContentSize(width, height);
    }

    return mainWindow.getContentSize();
  }

  const failTimer = setTimeout(() => {
    writeSmokeLine('COINFLOW_SMOKE_ERROR=Timed out', 'stderr');
    app.exit(1);
  }, 150000);

  try {
    await writeSmokeArtifact('started.json', {
      runId,
      startedAt: new Date(runStartedAt).toISOString(),
      pid: process.pid,
      screenshotRoot,
      exportDir,
      appPath: app.getAppPath()
    });

    mark('wait-load');
    await waitForRendererLoad(mainWindow);
    mark('wait-app-ready');
    await waitForAppReady();
    mark('wait-idle');
    await waitForRendererIdle();

    mark('reset-data');
    const result = {
      runId,
      startedAt: new Date(runStartedAt).toISOString(),
      screenshotRoot,
      exportDir,
      smokeData: await resetRendererToDashboard(),
      screenshots: []
    };

    mark('capture-dashboard');
    await showPage('dashboard');
    result.screenshots.push(await captureFreshScreenshot('dashboard'));
    mark('capture-statistics');
    await showPage('statistics');
    result.screenshots.push(await captureFreshScreenshot('statistics'));
    result.statisticsScroll = await verifyStatisticsScroll();
    mark('capture-date-picker');
    result.datePickerVisible = await openDatePickerForScreenshot();
    result.screenshots.push(await captureFreshScreenshot('date-picker'));
    mark('date-picker-month-navigation');
    result.datePickerMonthNavigation = await verifyDatePickerMonthNavigation();
    mark('amount-decimal-keyboard');
    result.amountDecimalKeyboardInput = await verifyAmountDecimalKeyboardInput();
    mark('transaction-edit-flow');
    result.transactionEditFlow = await verifyTransactionEditFlow();
    mark('quick-add-autoclose');
    result.quickAddAutoClose = await verifyQuickAddAutoClose();
    mark('icon-matching');
    result.iconMatching = await verifyIconMatching();
    mark('category-manager');
    result.categoryManager = await verifyCategoryManagerFlow();

    const layoutSizes = [
      { width: 1920, height: 1080 },
      { width: 1600, height: 900 },
      { width: 1440, height: 900 },
      { width: 1366, height: 768 },
      { width: 1280, height: 800 },
      { width: 1180, height: 720 }
    ];
    result.layoutChecks = [];
    for (const size of layoutSizes) {
      mark(`layout-${size.width}x${size.height}`);
      const contentSize = await resizeForLayoutCheck(size.width, size.height);
      await showPage('dashboard');
      const check = await collectRendererState(`layout-${size.width}x${size.height}`);
      check.requestedWidth = size.width;
      check.requestedHeight = size.height;
      check.contentWidth = contentSize[0];
      check.contentHeight = contentSize[1];
      check.screenshot = await captureFreshScreenshot(`layout-${size.width}x${size.height}`);
      result.layoutChecks.push(check);
    }

    mark('ledger-recovery-flow');
    result.ledgerRecoveryFlow = await verifyLedgerRecoveryFlow();
    result.rendererMessages = mainWindow.__coinflowRendererMessages;
    if (Array.isArray(result.rendererMessages) && result.rendererMessages.length > 0) {
      throw new Error(`Renderer emitted unexpected messages: ${JSON.stringify(result.rendererMessages)}`);
    }
    const badLayout = result.layoutChecks.find(check =>
      check.horizontalOverflow ||
      check.activePages.length !== 1 ||
      (Array.isArray(check.legendIssues) && check.legendIssues.length > 0)
    );
    if (badLayout) {
      throw new Error(`Desktop layout check failed: ${JSON.stringify(badLayout)}`);
    }
    if (!result.quickAddAutoClose.opened ||
        !result.quickAddAutoClose.visibleAfterOpen ||
        !result.quickAddAutoClose.closedAfterNavigation ||
        !result.quickAddAutoClose.hiddenAfterNavigation ||
        result.quickAddAutoClose.currentPage !== 'statistics') {
      throw new Error(`Quick-add auto close check failed: ${JSON.stringify(result.quickAddAutoClose)}`);
    }
    if (!result.categoryManager ||
        !result.categoryManager.modalOpened ||
        !result.categoryManager.listScroll ||
        result.categoryManager.listScroll.maxScrollTop <= 2 ||
        !result.categoryManager.listScroll.scrolled ||
        !result.categoryManager.autoMatchedBeforeSave ||
        !result.categoryManager.created ||
        !result.categoryManager.iconMatched ||
        !result.categoryManager.removed ||
        !result.categoryManager.defaultDeleted ||
        !result.categoryManager.defaultDeletedMetadataPreserved ||
        !result.categoryManager.defaultRestored ||
        !result.categoryManager.usedCategoryDeleted ||
        !result.categoryManager.usedCategoryMetadataPreserved ||
        !result.categoryManager.drinksRecordsStillPresent ||
        result.categoryManager.filterHasDeletedDrinks ||
        !result.categoryManager.ledgerShowsDeletedCategoryName ||
        !result.categoryManager.usedCategoryRestored ||
        result.categoryManager.drinksRecordsAfterRestore !== result.categoryManager.drinksUsedBeforeDelete ||
        !result.categoryManager.modalClosed) {
      throw new Error(`Category manager flow check failed: ${JSON.stringify(result.categoryManager)}`);
    }
    if (!result.iconMatching || !result.iconMatching.passed) {
      throw new Error(`Icon matching check failed: ${JSON.stringify(result.iconMatching)}`);
    }
    if (!result.smokeData.saved || result.smokeData.transactionCount !== result.smokeData.seededCount) {
      throw new Error(`Smoke data check failed: ${JSON.stringify(result.smokeData)}`);
    }
    if (!result.smokeData.genericImport ||
        result.smokeData.genericImport.successCount !== 4 ||
        result.smokeData.genericImport.createdCategoryCount < 4 ||
        !result.smokeData.dynamicCategories.every(Boolean)) {
      throw new Error(`Generic import dynamic category check failed: ${JSON.stringify(result.smokeData)}`);
    }
    if (!Object.values(result.smokeData.exportResults).every(Boolean)) {
      throw new Error(`Smoke export check failed: ${JSON.stringify(result.smokeData.exportResults)}`);
    }
    if (!result.statisticsScroll.present || !result.statisticsScroll.canScroll || !result.statisticsScroll.scrolled) {
      throw new Error(`Statistics scroll check failed: ${JSON.stringify(result.statisticsScroll)}`);
    }
    if (!result.datePickerVisible) {
      throw new Error('Smoke date picker check failed');
    }
    if (!result.datePickerMonthNavigation ||
        !result.datePickerMonthNavigation.opened ||
        result.datePickerMonthNavigation.initialMonth !== '2026年06月01日' ||
        !result.datePickerMonthNavigation.visibleAfterPrev ||
        result.datePickerMonthNavigation.afterPrevMonth !== '2026年05月01日' ||
        result.datePickerMonthNavigation.selectedValue !== '2026-05-15' ||
        result.datePickerMonthNavigation.selectedLabel !== '2026-05-15' ||
        !result.datePickerMonthNavigation.closedAfterSelection ||
        result.datePickerMonthNavigation.reopenedMonth !== '2026年05月15日' ||
        !result.datePickerMonthNavigation.visibleAfterNext ||
        result.datePickerMonthNavigation.afterNextMonth !== '2026年06月15日' ||
        result.datePickerMonthNavigation.changeCount < 1) {
      throw new Error(`Date picker month navigation check failed: ${JSON.stringify(result.datePickerMonthNavigation)}`);
    }
    if (!result.amountDecimalKeyboardInput ||
        !result.amountDecimalKeyboardInput.present ||
        result.amountDecimalKeyboardInput.type !== 'text' ||
        result.amountDecimalKeyboardInput.typedValue !== '6.5' ||
        result.amountDecimalKeyboardInput.normalizedValue !== '6.50' ||
        result.amountDecimalKeyboardInput.selectionStart !== 3 ||
        result.amountDecimalKeyboardInput.selectionEnd !== 3) {
      throw new Error(`Amount decimal keyboard check failed: ${JSON.stringify(result.amountDecimalKeyboardInput)}`);
    }
    if (!result.transactionEditFlow ||
        !result.transactionEditFlow.found ||
        !result.transactionEditFlow.firstRow ||
        !result.transactionEditFlow.firstModal ||
        !result.transactionEditFlow.moved ||
        !result.transactionEditFlow.amountChanged ||
        !result.transactionEditFlow.deleted) {
      throw new Error(`Transaction edit flow check failed: ${JSON.stringify(result.transactionEditFlow)}`);
    }
    if (!result.ledgerRecoveryFlow ||
        !result.ledgerRecoveryFlow.backupRecovery ||
        !result.ledgerRecoveryFlow.backupRecovery.recovered ||
        !result.ledgerRecoveryFlow.staleMigration ||
        !result.ledgerRecoveryFlow.staleMigration.setup ||
        !result.ledgerRecoveryFlow.staleMigration.staleAbsent) {
      throw new Error(`Ledger recovery flow check failed: ${JSON.stringify(result.ledgerRecoveryFlow)}`);
    }
    result.resultPath = await writeSmokeArtifact('result.json', result);

    writeSmokeLine(`COINFLOW_SMOKE_RESULT=${JSON.stringify(result)}`);
    if (result.screenshots.length > 0) {
      writeSmokeLine(`COINFLOW_SMOKE_SCREENSHOT=${result.screenshots[0].filePath}`);
      writeSmokeLine(`COINFLOW_SMOKE_SCREENSHOTS=${JSON.stringify(result.screenshots.map(item => item.filePath))}`);
    }
    clearTimeout(failTimer);
    app.quit();
  } catch (error) {
    clearTimeout(failTimer);
    await writeSmokeArtifact('error.json', {
      runId,
      failedAt: new Date().toISOString(),
      message: error.message,
      stack: error.stack,
      screenshotRoot,
      exportDir,
      rendererMessages: mainWindow.__coinflowRendererMessages || []
    });
    writeSmokeLine(`COINFLOW_SMOKE_ERROR=${error.stack || error.message}`, 'stderr');
    app.exit(1);
  }
}

module.exports = {
  IS_SMOKE_TEST,
  setupSmokeEnvironment,
  runSmokeTest
};
