// CoinFlow 桌面端壳层：iOS 26 Liquid Glass 顶部导航、年月滚轮选择器、统一设置中心与正面弹出记账
document.addEventListener('DOMContentLoaded', async () => {
  const now = new Date();
  window.CoinFlowState = {
    currentYear: now.getFullYear(),
    currentMonth: now.getMonth() + 1
  };

  const PAGES = ['dashboard', 'statistics'];

  let currentPageId = 'dashboard';
  let switchToken = 0;

  const monthDisplay = document.getElementById('current-month-display');
  const monthTextEl = document.getElementById('current-month-text');
  const prevMonthBtn = document.getElementById('prev-month');
  const nextMonthBtn = document.getElementById('next-month');
  const quickAddPanel = document.querySelector('.desktop-quick-add');
  const quickAddBackdrop = document.querySelector('.quick-add-backdrop');
  const navSegmented = document.querySelector('.nav-segmented');
  const navThumb = document.querySelector('.nav-segmented-thumb');

  let resizeTimer = 0;
  let refreshFrame = 0;

  function formatMonthLabel(year = window.CoinFlowState.currentYear, month = window.CoinFlowState.currentMonth) {
    return `${year}年${String(month).padStart(2, '0')}月`;
  }

  function updateMonthLabel() {
    if (monthTextEl) {
      monthTextEl.textContent = formatMonthLabel();
    } else if (monthDisplay) {
      monthDisplay.textContent = formatMonthLabel();
    }
  }

  function triggerChartResize() {
    if (window.CoinFlowCharts && typeof window.CoinFlowCharts.resizeAll === 'function') {
      window.CoinFlowCharts.resizeAll();
    }
  }

  function triggerPageInit(pageId) {
    if (pageId === 'dashboard') {
      if (window.CoinFlowDashboard && typeof window.CoinFlowDashboard.init === 'function') {
        window.CoinFlowDashboard.init();
      }
    } else if (pageId === 'statistics') {
      if (window.CoinFlowStatistics && typeof window.CoinFlowStatistics.init === 'function') {
        window.CoinFlowStatistics.init();
      }
    }
  }

  function moveSlidingThumb(container, thumb, activeBtn, immediate = false) {
    if (!container || !thumb || !activeBtn) return;
    const containerRect = container.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    if (btnRect.width === 0) return;

    const offsetX = btnRect.left - containerRect.left;
    if (immediate) {
      thumb.style.transition = 'none';
    }
    thumb.style.width = `${btnRect.width}px`;
    thumb.style.height = `${btnRect.height}px`;
    thumb.style.transform = `translate3d(${offsetX}px, 0, 0)`;
    thumb.style.opacity = '1';
    if (immediate) {
      void thumb.offsetWidth;
      thumb.style.transition = '';
    }
  }

  function setActiveNav(targetPageId, immediate = false) {
    let activeEl = null;
    document.querySelectorAll('.nav-segmented-item[data-target]').forEach((item) => {
      const isActive = item.dataset.target === targetPageId;
      item.classList.toggle('active', isActive);
      if (isActive) {
        item.setAttribute('aria-current', 'page');
        activeEl = item;
      } else {
        item.removeAttribute('aria-current');
      }
    });
    if (activeEl) {
      moveSlidingThumb(navSegmented, navThumb, activeEl, immediate);
    }
  }

  function switchPage(targetPageId, options = {}) {
    if (targetPageId === 'add') {
      openQuickAddPanel();
      return true;
    }

    const normalizedTarget = targetPageId === 'transactions' ? 'dashboard' : targetPageId;
    if (!PAGES.includes(normalizedTarget)) {
      return false;
    }

    const targetEl = document.getElementById(`page-${normalizedTarget}`);
    if (!targetEl) return false;

    closeQuickAddPanel();
    const changed = normalizedTarget !== currentPageId || options.force;
    switchToken += 1;
    const token = switchToken;

    document.querySelectorAll('.desktop-page').forEach((page) => {
      const isTarget = page === targetEl;
      page.classList.toggle('active', isTarget);
      if (isTarget && changed) {
        page.classList.remove('page-entering');
        void page.offsetWidth;
        page.classList.add('page-entering');
      }
    });

    currentPageId = normalizedTarget;
    setActiveNav(normalizedTarget, Boolean(options.immediate));
    triggerPageInit(normalizedTarget);

    if (targetPageId === 'transactions') {
      const searchEl = document.getElementById('dashboard-ledger-search');
      if (searchEl) searchEl.focus({ preventScroll: true });
    }

    requestAnimationFrame(() => {
      if (token !== switchToken) return;
      triggerChartResize();
    });

    return true;
  }

  function setMonth(year, month) {
    window.CoinFlowState.currentYear = year;
    window.CoinFlowState.currentMonth = month;
    updateMonthLabel();
    refreshCurrentPageNow();
  }

  function refreshCurrentPageNow() {
    triggerPageInit(currentPageId);
  }

  function scheduleCurrentPageRefresh() {
    if (refreshFrame) return;
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = 0;
      refreshCurrentPageNow();
    });
  }

  function changeMonth(direction) {
    let month = window.CoinFlowState.currentMonth + direction;
    let year = window.CoinFlowState.currentYear;

    if (month < 1) {
      month = 12;
      year -= 1;
    } else if (month > 12) {
      month = 1;
      year += 1;
    }

    setMonth(year, month);
  }

  // ===== iOS 26 滚轮式年月选择器 =====
  let monthWheelPopover = null;
  let monthYearCol = null;
  let monthNumCol = null;
  let monthPreviewEl = null;
  let draftMonthYear = window.CoinFlowState.currentYear;
  let draftMonthNum = window.CoinFlowState.currentMonth;

  function buildMonthYearItems(centerYear) {
    const todayYear = new Date().getFullYear();
    const start = Math.min(todayYear - 6, centerYear - 3);
    const end = Math.max(todayYear + 2, centerYear + 2);
    const items = [];
    for (let y = start; y <= end; y++) {
      items.push({ value: String(y), label: `${y}年` });
    }
    return items;
  }

  function buildMonthNumberItems() {
    const items = [];
    for (let m = 1; m <= 12; m++) {
      items.push({ value: String(m), label: `${m}月` });
    }
    return items;
  }

  function updateMonthWheelPreview() {
    if (!monthPreviewEl) return;
    const today = new Date();
    const isNow = draftMonthYear === today.getFullYear() && draftMonthNum === today.getMonth() + 1;
    monthPreviewEl.textContent = `${formatMonthLabel(draftMonthYear, draftMonthNum)}${isNow ? ' · 本月' : ''}`;
  }

  function commitMonthWheel(closeAfter = true) {
    setMonth(draftMonthYear, draftMonthNum);
    if (closeAfter) closeMonthPicker();
  }

  function ensureMonthWheelPicker() {
    if (monthWheelPopover) return monthWheelPopover;
    const Wheel = window.CoinFlowWheelPicker;
    if (!Wheel) return null;

    monthWheelPopover = document.createElement('div');
    monthWheelPopover.className = 'wheel-popover month-wheel-popover glass-surface';
    monthWheelPopover.setAttribute('role', 'dialog');
    monthWheelPopover.setAttribute('aria-label', '滚轮选择年月');
    monthWheelPopover.hidden = true;

    const header = document.createElement('div');
    header.className = 'wheel-popover-header';
    const title = document.createElement('span');
    title.className = 'wheel-popover-title';
    title.textContent = '选择月份';
    monthPreviewEl = document.createElement('span');
    monthPreviewEl.className = 'wheel-popover-preview';
    header.appendChild(title);
    header.appendChild(monthPreviewEl);

    monthYearCol = Wheel.createColumn({
      items: buildMonthYearItems(draftMonthYear),
      value: String(draftMonthYear),
      ariaLabel: '选择年份',
      className: 'wheel-col-year',
      onChange(val) {
        draftMonthYear = Number(val);
        updateMonthWheelPreview();
      },
      onCommit() {
        commitMonthWheel(true);
      }
    });

    monthNumCol = Wheel.createColumn({
      items: buildMonthNumberItems(),
      value: String(draftMonthNum),
      ariaLabel: '选择月份',
      className: 'wheel-col-month',
      onChange(val) {
        draftMonthNum = Number(val);
        updateMonthWheelPreview();
      },
      onCommit() {
        commitMonthWheel(true);
      }
    });

    const wheelGroup = Wheel.createWheelGroup([monthYearCol, monthNumCol]);

    const footer = document.createElement('div');
    footer.className = 'wheel-popover-footer';

    const thisMonthBtn = document.createElement('button');
    thisMonthBtn.type = 'button';
    thisMonthBtn.className = 'wheel-footer-btn';
    thisMonthBtn.textContent = '回到本月';
    thisMonthBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const today = new Date();
      draftMonthYear = today.getFullYear();
      draftMonthNum = today.getMonth() + 1;
      monthYearCol.setItems(buildMonthYearItems(draftMonthYear), String(draftMonthYear), { silent: true });
      monthNumCol.setValue(String(draftMonthNum), { silent: true, smooth: true });
      updateMonthWheelPreview();
      commitMonthWheel(true);
    });

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'wheel-footer-btn primary';
    confirmBtn.textContent = '确定';
    confirmBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      commitMonthWheel(true);
    });

    footer.appendChild(thisMonthBtn);
    footer.appendChild(confirmBtn);

    monthWheelPopover.appendChild(header);
    monthWheelPopover.appendChild(wheelGroup);
    monthWheelPopover.appendChild(footer);
    monthWheelPopover.addEventListener('click', (e) => e.stopPropagation());

    document.body.appendChild(monthWheelPopover);
    return monthWheelPopover;
  }

  function repositionMonthPicker() {
    if (!monthWheelPopover || monthWheelPopover.hidden || !monthDisplay) return;
    window.CoinFlowWheelPicker.positionPopover(monthWheelPopover, monthDisplay, {
      align: 'center',
      margin: 12,
      gap: 10
    });
  }

  function openMonthPicker() {
    const el = ensureMonthWheelPicker();
    if (!el || !monthDisplay) return;

    draftMonthYear = window.CoinFlowState.currentYear;
    draftMonthNum = window.CoinFlowState.currentMonth;
    monthYearCol.setItems(buildMonthYearItems(draftMonthYear), String(draftMonthYear), { silent: true });
    monthNumCol.setValue(String(draftMonthNum), { silent: true, smooth: false });
    updateMonthWheelPreview();

    el.hidden = false;
    el.classList.add('is-open');
    monthDisplay.classList.add('is-open');
    monthDisplay.setAttribute('aria-expanded', 'true');

    repositionMonthPicker();
    monthYearCol.syncPosition();
    monthNumCol.syncPosition();
    requestAnimationFrame(() => {
      repositionMonthPicker();
      monthYearCol.syncPosition();
      monthNumCol.syncPosition();
    });
  }

  function closeMonthPicker() {
    if (!monthWheelPopover || monthWheelPopover.hidden) return;
    const hadInnerFocus = monthWheelPopover.contains(document.activeElement);
    monthWheelPopover.hidden = true;
    monthWheelPopover.classList.remove('is-open');
    if (monthDisplay) {
      monthDisplay.classList.remove('is-open');
      monthDisplay.setAttribute('aria-expanded', 'false');
      if (hadInnerFocus) {
        monthDisplay.focus({ preventScroll: true });
      }
    }
  }

  function toggleMonthPicker() {
    if (monthWheelPopover && !monthWheelPopover.hidden) {
      closeMonthPicker();
    } else {
      openMonthPicker();
    }
  }

  // ===== 统一设置中心（预算 / 分类 / 常用备注 / 关于）=====
  const settingsModal = document.getElementById('modal-settings');
  const btnOpenSettings = document.getElementById('btn-open-settings');
  const btnCloseSettings = document.getElementById('btn-close-settings-modal');
  const settingsTabsWrap = settingsModal ? settingsModal.querySelector('.settings-tabs') : null;
  const settingsTabThumb = settingsModal ? settingsModal.querySelector('.settings-tab-thumb') : null;
  const noteCatStripEl = document.getElementById('settings-note-cat-strip');
  const noteListEl = document.getElementById('settings-note-list');
  const noteFormEl = document.getElementById('form-settings-add-note');
  const noteInputEl = document.getElementById('settings-note-input');

  let activeSettingsTab = 'budget';
  let activeNoteManagerCat = 'food';

  async function renderSettingsNoteManager() {
    if (!noteCatStripEl || !noteListEl) return;
    const entries = window.CoinFlowCategories.getCategoryEntries();
    if (!entries.some(([key]) => key === activeNoteManagerCat)) {
      activeNoteManagerCat = entries[0] ? entries[0][0] : 'food';
    }

    noteCatStripEl.innerHTML = '';
    const catFrag = document.createDocumentFragment();
    entries.forEach(([key, cat]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'note-cat-pill';
      btn.classList.toggle('active', key === activeNoteManagerCat);
      btn.dataset.category = key;
      btn.innerHTML = `<span>${window.CoinFlowUtils.escapeHtml(cat.emoji)}</span><span>${window.CoinFlowUtils.escapeHtml(cat.name)}</span>`;
      btn.addEventListener('click', () => {
        activeNoteManagerCat = key;
        renderSettingsNoteManager();
      });
      catFrag.appendChild(btn);
    });
    noteCatStripEl.appendChild(catFrag);

    let allTxs = [];
    let notePrefs = {};
    try {
      [allTxs, notePrefs] = await Promise.all([
        window.CoinFlowDB.getAllTransactions(),
        window.CoinFlowDB.getNotePrefs ? window.CoinFlowDB.getNotePrefs() : Promise.resolve({})
      ]);
    } catch {}

    const activeCatObj = window.CoinFlowCategories.getCategory(activeNoteManagerCat);
    const suggestions = window.CoinFlowNoteMemory
      ? window.CoinFlowNoteMemory.getCategorySuggestions(allTxs, activeNoteManagerCat, {
          limit: 24,
          excludeNames: activeCatObj && activeCatObj.name ? [activeCatObj.name] : [],
          notePrefs
        })
      : [];

    noteListEl.innerHTML = '';
    if (suggestions.length === 0) {
      noteListEl.innerHTML = '<div class="note-manager-empty">该分类暂无常用备注词，在上方输入框添加你的高频词吧。</div>';
      return;
    }

    const listFrag = document.createDocumentFragment();
    suggestions.forEach((item) => {
      const card = document.createElement('div');
      card.className = `note-manager-chip is-${item.source}`;
      const badgeText = item.source === 'custom'
        ? '自定义置顶'
        : (item.source === 'memory'
          ? `自动记忆 · ${item.count}次`
          : '默认推荐');

      card.innerHTML = `
        <div class="note-manager-chip-info">
          <strong>${window.CoinFlowUtils.escapeHtml(item.text)}</strong>
          <small>${badgeText}</small>
        </div>
        <button type="button" class="note-manager-chip-del" aria-label="移除常用备注 ${window.CoinFlowUtils.escapeHtml(item.text)}" title="移除">×</button>
      `;

      card.querySelector('.note-manager-chip-del').addEventListener('click', async () => {
        try {
          await window.CoinFlowDB.removeSuggestedNote(activeNoteManagerCat, item.text);
          window.CoinFlowUtils.showToast(`已移除常用备注「${item.text}」`, 'info');
          window.CoinFlowUtils.events.emit('notePrefsChanged', { category: activeNoteManagerCat });
          await renderSettingsNoteManager();
        } catch (err) {
          console.error('移除常用备注失败:', err);
          window.CoinFlowUtils.showToast('移除失败，请重试', 'error');
        }
      });

      listFrag.appendChild(card);
    });
    noteListEl.appendChild(listFrag);
  }

  function switchSettingsTab(tabId, immediate = false) {
    if (!settingsModal) return;
    const validTabs = ['budget', 'categories', 'notes', 'about'];
    const target = validTabs.includes(tabId) ? tabId : 'budget';
    activeSettingsTab = target;

    let activeBtn = null;
    settingsModal.querySelectorAll('.settings-tab-btn').forEach((btn) => {
      const isActive = btn.dataset.settingsTab === target;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      if (isActive) activeBtn = btn;
    });

    settingsModal.querySelectorAll('.settings-tab-panel').forEach((panel) => {
      const isTarget = panel.id === `settings-panel-${target}`;
      panel.hidden = !isTarget;
      panel.classList.toggle('active', isTarget);
    });

    if (activeBtn) {
      requestAnimationFrame(() => {
        moveSlidingThumb(settingsTabsWrap, settingsTabThumb, activeBtn, immediate);
      });
    }

    if (target === 'budget' && window.CoinFlowBudget && typeof window.CoinFlowBudget.loadConfig === 'function') {
      window.CoinFlowBudget.loadConfig();
    } else if (target === 'categories' && window.CoinFlowCategoryManager && typeof window.CoinFlowCategoryManager.refresh === 'function') {
      window.CoinFlowCategoryManager.refresh();
    } else if (target === 'notes') {
      renderSettingsNoteManager();
    } else if (target === 'about' && window.CoinFlowAbout && typeof window.CoinFlowAbout.refresh === 'function') {
      window.CoinFlowAbout.refresh();
    }
  }

  function openSettingsModal(tabId = activeSettingsTab) {
    if (!settingsModal) return;
    closeMonthPicker();
    closeQuickAddPanel();
    window.CoinFlowUtils.openModal(settingsModal, { initialFocus: '.settings-center-modal' });
    switchSettingsTab(tabId || 'budget', true);
  }

  function closeSettingsModal() {
    if (!settingsModal) return;
    window.CoinFlowUtils.closeModal(settingsModal);
  }

  window.CoinFlowSettings = {
    open: openSettingsModal,
    close: closeSettingsModal,
    switchTab: switchSettingsTab,
    renderNoteManager: renderSettingsNoteManager
  };

  if (btnOpenSettings) {
    btnOpenSettings.addEventListener('click', () => openSettingsModal(activeSettingsTab));
  }
  if (btnCloseSettings) {
    btnCloseSettings.addEventListener('click', closeSettingsModal);
  }
  if (settingsModal) {
    settingsModal.querySelectorAll('.settings-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchSettingsTab(btn.dataset.settingsTab, false);
      });
    });
  }
  if (noteFormEl && noteInputEl) {
    noteFormEl.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = noteInputEl.value.trim();
      if (!text) {
        window.CoinFlowUtils.showToast('请输入常用备注词', 'warning');
        noteInputEl.focus();
        return;
      }
      try {
        await window.CoinFlowDB.addCustomNote(activeNoteManagerCat, text);
        noteInputEl.value = '';
        window.CoinFlowUtils.showToast(`已添加到常用备注：「${text}」`, 'success');
        window.CoinFlowUtils.events.emit('notePrefsChanged', { category: activeNoteManagerCat });
        await renderSettingsNoteManager();
      } catch (err) {
        console.error('添加常用备注失败:', err);
        window.CoinFlowUtils.showToast(err && err.message ? err.message : '添加失败', 'error');
      }
    });
  }

  // ===== 正面弹出式快速记账弹窗 =====
  let quickAddTrigger = null;

  function openQuickAddPanel() {
    closeMonthPicker();
    if (!quickAddPanel || !quickAddPanel.classList.contains('is-open')) {
      quickAddTrigger = document.activeElement;
    }
    document.body.classList.add('quick-add-open');
    if (quickAddPanel) {
      quickAddPanel.classList.add('is-open');
      quickAddPanel.scrollTop = 0;
    }
    if (quickAddBackdrop) {
      quickAddBackdrop.classList.add('is-open');
    }
    if (window.CoinFlowRecordForm) {
      if (typeof window.CoinFlowRecordForm.syncDateControls === 'function') {
        window.CoinFlowRecordForm.syncDateControls();
      }
      if (typeof window.CoinFlowRecordForm.refreshSuggestions === 'function') {
        window.CoinFlowRecordForm.refreshSuggestions();
      }
    }
    focusQuickAddAmount();
  }

  function closeQuickAddPanel() {
    const active = document.activeElement;
    const focusWasInside = Boolean(quickAddPanel && quickAddPanel.contains(active));
    document.body.classList.remove('quick-add-open');
    if (quickAddPanel) {
      quickAddPanel.classList.remove('is-open');
    }
    if (quickAddBackdrop) {
      quickAddBackdrop.classList.remove('is-open');
    }
    const target = quickAddTrigger;
    quickAddTrigger = null;
    if (focusWasInside || active === document.body) {
      if (target && typeof target.focus === 'function' && target.isConnected) {
        target.focus({ preventScroll: true });
      } else if (focusWasInside && active && typeof active.blur === 'function') {
        active.blur();
      }
    }
  }

  function scheduleWindowResize() {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resizeTimer = 0;
      const activeNav = document.querySelector('.nav-segmented-item.active');
      if (activeNav) moveSlidingThumb(navSegmented, navThumb, activeNav, true);
      if (settingsModal && settingsModal.classList.contains('active')) {
        const activeTab = settingsModal.querySelector('.settings-tab-btn.active');
        if (activeTab) moveSlidingThumb(settingsTabsWrap, settingsTabThumb, activeTab, true);
      }
      repositionMonthPicker();
      triggerChartResize();
    }, 120);
  }

  function focusQuickAddAmount() {
    const amountInput = document.getElementById('add-amount-input');
    if (amountInput) {
      requestAnimationFrame(() => {
        amountInput.focus();
        amountInput.select();
      });
    }
  }

  function bindShellEvents() {
    document.querySelectorAll('.nav-segmented-item[data-target], .topbar-actions [data-target]').forEach((item) => {
      item.addEventListener('click', () => {
        const target = item.dataset.target;
        if (target === 'about') {
          openSettingsModal('about');
          return;
        }
        switchPage(target);
      });
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if (monthWheelPopover && !monthWheelPopover.hidden) {
          closeMonthPicker();
          return;
        }
        // 如果日期或分类滚轮弹层开着，由对应滚轮组件处理 Esc，不关记账弹窗
        if (document.querySelector('.wheel-popover:not([hidden])')) {
          return;
        }
        closeQuickAddPanel();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey &&
          (event.key === 'n' || event.key === 'N')) {
        event.preventDefault();
        openQuickAddPanel();
      }
    });

    document.querySelectorAll('[data-close-quick-add]').forEach((item) => {
      item.addEventListener('click', () => closeQuickAddPanel());
    });

    if (prevMonthBtn) prevMonthBtn.addEventListener('click', () => changeMonth(-1));
    if (nextMonthBtn) nextMonthBtn.addEventListener('click', () => changeMonth(1));

    if (monthDisplay) {
      monthDisplay.addEventListener('click', (event) => {
        event.stopPropagation();
        toggleMonthPicker();
      });
      monthDisplay.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggleMonthPicker();
        }
      });
    }

    document.addEventListener('click', (event) => {
      if (!monthWheelPopover || monthWheelPopover.hidden) return;
      if (monthWheelPopover.contains(event.target)) return;
      if (monthDisplay && monthDisplay.contains(event.target)) return;
      closeMonthPicker();
    });

    window.addEventListener('resize', scheduleWindowResize, { passive: true });
  }

  window.navigateToPage = function(targetPageId) {
    return switchPage(targetPageId);
  };

  window.getCurrentPageId = function() {
    return currentPageId;
  };

  window.setCoinFlowMonth = function(year, month) {
    const nextYear = Number(year);
    const nextMonth = Number(month);
    if (!Number.isInteger(nextYear) || !Number.isInteger(nextMonth) || nextMonth < 1 || nextMonth > 12) {
      return false;
    }
    setMonth(nextYear, nextMonth);
    return true;
  };

  window.openQuickAdd = openQuickAddPanel;
  window.closeQuickAdd = closeQuickAddPanel;
  window.focusQuickAdd = focusQuickAddAmount;
  window.refreshCurrentPage = function() {
    scheduleCurrentPageRefresh();
  };

  window.CoinFlowUtils.events.on('dataChanged', () => {
    scheduleCurrentPageRefresh();
    if (settingsModal && settingsModal.classList.contains('active') && activeSettingsTab === 'notes') {
      renderSettingsNoteManager();
    }
  });

  window.CoinFlowUtils.events.on('categoriesChanged', () => {
    if (settingsModal && settingsModal.classList.contains('active') && activeSettingsTab === 'notes') {
      renderSettingsNoteManager();
    }
  });

  window.CoinFlowUtils.events.on('notePrefsChanged', () => {
    if (settingsModal && settingsModal.classList.contains('active') && activeSettingsTab === 'notes') {
      renderSettingsNoteManager();
    }
  });

  try {
    if (window.CoinFlowCategories && typeof window.CoinFlowCategories.init === 'function') {
      await window.CoinFlowCategories.init();
    }
  } catch (error) {
    console.error('[App] Failed to initialize categories:', error);
    window.CoinFlowUtils.showToast('分类数据初始化失败', 'error');
  }

  bindShellEvents();
  updateMonthLabel();

  if (window.CoinFlowBudget && typeof window.CoinFlowBudget.init === 'function') {
    window.CoinFlowBudget.init();
  }

  if (window.CoinFlowCategoryManager && typeof window.CoinFlowCategoryManager.init === 'function') {
    window.CoinFlowCategoryManager.init();
  }

  if (window.CoinFlowAbout && typeof window.CoinFlowAbout.init === 'function') {
    window.CoinFlowAbout.init();
  }

  if (window.CoinFlowTransactions && typeof window.CoinFlowTransactions.init === 'function') {
    window.CoinFlowTransactions.init();
  }

  if (window.CoinFlowRecordForm && typeof window.CoinFlowRecordForm.mount === 'function') {
    window.CoinFlowRecordForm.mount(document.getElementById('desktop-record-form'), {
      onSaved: () => {
        closeQuickAddPanel();
      }
    });
  }

  switchPage('dashboard', { immediate: true, force: true });
});
