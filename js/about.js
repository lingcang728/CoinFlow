// CoinFlow「关于」面板：显示版本号并驱动自动更新（托管在统一设置中心内）
(function() {
  const versionEl = document.getElementById('about-version');
  const btnCheck = document.getElementById('btn-check-update');
  const statusEl = document.getElementById('about-update-status');
  const btnRestart = document.getElementById('btn-restart-install');
  const settingsTriggerBtn = document.getElementById('btn-open-settings');

  let hasInitialized = false;
  let versionLoaded = false;
  let checking = false;

  const updater = window.coinflowUpdater;
  const desktop = window.coinflowDesktop;

  function setStatus(text) {
    if (!statusEl) return;
    let value = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (value.length > 80) value = `${value.slice(0, 80)}…`;
    statusEl.textContent = value;
  }

  function setChecking(isChecking) {
    checking = isChecking;
    if (btnCheck) {
      btnCheck.disabled = isChecking;
      btnCheck.textContent = isChecking ? '检查中…' : '检查更新';
    }
  }

  async function loadVersion() {
    if (versionLoaded || !versionEl) return;
    if (desktop && typeof desktop.getAppInfo === 'function') {
      try {
        const info = await desktop.getAppInfo();
        versionEl.textContent = info && info.version ? info.version : '未知';
        versionLoaded = true;
      } catch {
        versionEl.textContent = '未知';
      }
    } else {
      versionEl.textContent = '开发模式';
      versionLoaded = true;
    }
  }

  function handleStatus(payload) {
    if (!payload) return;
    switch (payload.state) {
      case 'checking':
        setChecking(true);
        setStatus('正在检查更新…');
        break;
      case 'available':
        setChecking(true);
        setStatus(`发现新版本 ${payload.version || ''}，正在下载…`);
        break;
      case 'downloading':
        setChecking(true);
        setStatus(`正在下载更新… ${payload.percent || 0}%`);
        break;
      case 'downloaded':
        setChecking(false);
        setStatus(`新版本 ${payload.version || ''} 已下载完成`);
        if (btnRestart) btnRestart.hidden = false;
        if (settingsTriggerBtn) settingsTriggerBtn.classList.add('has-update');
        break;
      case 'latest':
        setChecking(false);
        setStatus(`当前已是最新版本${payload.version ? `（${payload.version}）` : ''}`);
        break;
      case 'error':
        setChecking(false);
        setStatus(`检查更新失败：${payload.message || '请稍后重试或检查网络'}`);
        break;
      default:
        break;
    }
  }

  async function syncInitialStatus() {
    if (!updater || typeof updater.getStatus !== 'function') return;
    try {
      const current = await updater.getStatus();
      if (current) handleStatus(current);
    } catch {}
  }

  async function onCheckClick() {
    if (checking) return;

    if (!updater || typeof updater.check !== 'function') {
      setStatus('当前为开发模式，无法在线检查更新');
      return;
    }

    setChecking(true);
    setStatus('正在检查更新…');
    try {
      const result = await updater.check();
      if (!result) return;
      if (result.state === 'dev') {
        setChecking(false);
        setStatus('开发模式：未打包，跳过在线更新');
      } else if (result.state === 'error') {
        setChecking(false);
        setStatus(`检查更新失败：${result.message || '请稍后重试'}`);
      } else if (result.state === 'downloaded' || result.state === 'downloading') {
        handleStatus(result);
      } else if (result.state === 'skipped') {
        setChecking(false);
        setStatus('更新正在后台处理中，请稍候…');
      }
    } catch {
      setChecking(false);
      setStatus('检查更新失败，请检查网络后重试');
    }
  }

  function onRestartClick() {
    if (updater && typeof updater.quitAndInstall === 'function') {
      setStatus('正在重启并安装…');
      updater.quitAndInstall();
    }
  }

  function init() {
    if (hasInitialized) return;
    hasInitialized = true;

    if (btnCheck) btnCheck.addEventListener('click', onCheckClick);
    if (btnRestart) btnRestart.addEventListener('click', onRestartClick);

    if (updater && typeof updater.onStatus === 'function') {
      updater.onStatus(handleStatus);
      syncInitialStatus();
    }
  }

  function refresh() {
    init();
    loadVersion();
    syncInitialStatus();
  }

  function open() {
    if (window.CoinFlowSettings && typeof window.CoinFlowSettings.open === 'function') {
      window.CoinFlowSettings.open('about');
    } else {
      refresh();
    }
  }

  function close() {
    if (window.CoinFlowSettings && typeof window.CoinFlowSettings.close === 'function') {
      window.CoinFlowSettings.close();
    }
  }

  window.CoinFlowAbout = { init, refresh, open, close };
})();
