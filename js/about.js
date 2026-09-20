// CoinFlow「关于」面板：显示版本号并驱动自动更新（检查 / 下载 / 重启安装）。
(function() {
  const modal = document.getElementById('modal-about');
  const btnClose = document.getElementById('btn-close-about-modal');
  const versionEl = document.getElementById('about-version');
  const btnCheck = document.getElementById('btn-check-update');
  const statusEl = document.getElementById('about-update-status');
  const btnRestart = document.getElementById('btn-restart-install');
  const perfSelect = document.getElementById('about-perf-mode');

  let hasInitialized = false;
  let versionLoaded = false;
  let checking = false;

  const updater = window.coinflowUpdater;       // 仅打包版存在
  const desktop = window.coinflowDesktop;        // 仅 Electron 存在

  function setStatus(text) {
    if (!statusEl) return;
    // 兜底：万一收到异常长的原始错误串，截断并去掉换行，避免撑爆状态栏。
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
      } catch (error) {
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
        setStatus(`发现新版本 ${payload.version || ''}，正在下载…`);
        break;
      case 'downloading':
        setStatus(`正在下载更新… ${payload.percent || 0}%`);
        break;
      case 'downloaded':
        setChecking(false);
        setStatus(`新版本 ${payload.version || ''} 已下载完成`);
        if (btnRestart) btnRestart.hidden = false;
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

  async function onCheckClick() {
    if (checking) return;
    if (btnRestart) btnRestart.hidden = true;

    if (!updater || typeof updater.check !== 'function') {
      setStatus('当前为开发模式，无法在线检查更新');
      return;
    }

    setChecking(true);
    setStatus('正在检查更新…');
    try {
      const result = await updater.check();
      if (result && result.state === 'dev') {
        setChecking(false);
        setStatus('开发模式：未打包，跳过在线更新');
      } else if (result && result.state === 'error') {
        setChecking(false);
        setStatus(`检查更新失败：${result.message || '请稍后重试'}`);
      }
      // 其余进度由 onStatus 事件驱动
    } catch (error) {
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

  // 「渲染模式」三态开关：对应 CoinFlowPerf.setLite 的 自动/强制精简/强制完整
  function syncPerfSelect() {
    if (!perfSelect || !window.CoinFlowPerf) return;
    let stored = null;
    try {
      stored = window.localStorage.getItem('coinflow:perf-lite');
    } catch (e) { /* localStorage 不可用时按自动处理 */ }
    perfSelect.value = stored === '1' ? 'lite' : stored === '0' ? 'full' : 'auto';
  }

  function onPerfModeChange() {
    if (!perfSelect || !window.CoinFlowPerf) return;
    const value = perfSelect.value;
    window.CoinFlowPerf.setLite(value === 'lite' ? true : value === 'full' ? false : null);
    const label = value === 'lite' ? '精简模式（已关闭模糊与动画）'
      : value === 'full' ? '完整效果' : '自动检测';
    window.CoinFlowUtils.showToast(`渲染模式已切换：${label}`, 'success');
  }

  function init() {
    if (hasInitialized) return;
    hasInitialized = true;

    if (btnClose) btnClose.addEventListener('click', close);
    if (btnCheck) btnCheck.addEventListener('click', onCheckClick);
    if (btnRestart) btnRestart.addEventListener('click', onRestartClick);
    if (perfSelect) perfSelect.addEventListener('change', onPerfModeChange);

    if (updater && typeof updater.onStatus === 'function') {
      updater.onStatus(handleStatus);
    }
  }

  function open() {
    init();
    loadVersion();
    syncPerfSelect();
    if (modal) window.CoinFlowUtils.openModal(modal);
  }

  function close() {
    if (modal) window.CoinFlowUtils.closeModal(modal);
  }

  window.CoinFlowAbout = { init, open, close };
})();
