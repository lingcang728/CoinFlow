// CoinFlow desktop dashboard rendering.
(function() {
  const monthDisplay = document.getElementById('current-month-display');
  const spentDisplay = document.getElementById('total-spent-display');
  const remainingDisplay = document.getElementById('remaining-budget-display');
  const totalBudgetDisplay = document.getElementById('total-budget-display');
  const summaryCard = document.getElementById('dashboard-summary-card');
  const mainProgressBar = document.getElementById('total-budget-progress');
  const budgetProgressText = document.getElementById('budget-progress-text');
  const remainingBudgetRatio = document.getElementById('remaining-budget-ratio');
  const summaryDailyAverage = document.getElementById('summary-daily-average');
  const legendContainer = document.getElementById('chart-legend-container');
  const centerPercent = document.getElementById('chart-center-percent');
  const progressList = document.getElementById('dashboard-category-progress-list');
  const recentList = document.getElementById('dashboard-recent-list');
  const btnViewAll = document.getElementById('btn-view-all-transactions');
  const ledgerFilterRow = document.getElementById('dashboard-ledger-filters');
  const ledgerList = document.getElementById('dashboard-ledger-list');
  const ledgerSortBtn = document.getElementById('dashboard-ledger-sort');
  const dashboardMonthTotal = document.getElementById('dashboard-month-total');
  const dashboardMonthCount = document.getElementById('dashboard-month-count');
  const dashboardMonthAverage = document.getElementById('dashboard-month-average');

  let hasBoundEvents = false;
  let activeLedgerFilter = 'all';
  let ledgerSortType = 'time-desc';
  const amountAnimationFrames = new WeakMap();
  const percentAnimationFrames = new WeakMap();

  function init() {
    if (!hasBoundEvents) {
      if (btnViewAll) {
        btnViewAll.addEventListener('click', () => window.navigateToPage('transactions'));
      }

      if (ledgerSortBtn) {
        ledgerSortBtn.addEventListener('click', () => {
          ledgerSortType = ledgerSortType === 'time-desc' ? 'amount-desc' : 'time-desc';
          ledgerSortBtn.innerHTML = ledgerSortType === 'time-desc'
            ? '排序：时间降序 <span>⌄</span>'
            : '排序：金额降序 <span>⌄</span>';
          render();
        });
      }

      hasBoundEvents = true;
    }

    renderLedgerFilters();
    render();
  }

  function renderLedgerFilters() {
    if (!ledgerFilterRow) return;
    ledgerFilterRow.innerHTML = '';

    const filters = [{ key: 'all', label: '全部' }].concat(
      window.CoinFlowCategories.getCategoryEntries().map(([key, cat]) => ({
        key,
        label: cat.name
      }))
    );

    if (!filters.some(filter => filter.key === activeLedgerFilter)) {
      activeLedgerFilter = 'all';
    }

    filters.forEach((filter) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.category = filter.key;
      btn.textContent = filter.label;
      btn.classList.toggle('active', filter.key === activeLedgerFilter);
      btn.setAttribute('aria-pressed', filter.key === activeLedgerFilter ? 'true' : 'false');
      btn.addEventListener('click', () => {
        activeLedgerFilter = filter.key;
        ledgerFilterRow.querySelectorAll('button').forEach((item) => {
          const isActive = item.dataset.category === activeLedgerFilter;
          item.classList.toggle('active', isActive);
          item.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
        render();
      });
      ledgerFilterRow.appendChild(btn);
    });
  }

  function animateAmount(element, end, duration = 420) {
    if (!element) return;

    if (window.CoinFlowPerf && window.CoinFlowPerf.prefersReducedMotion()) {
      element.textContent = window.CoinFlowUtils.formatAmount(end);
      return;
    }
    const prevVal = parseFloat(element.textContent.replace('¥', '').replace(/,/g, '')) || 0;
    // 数值没变就不重跑滚动动画：普通刷新（记账后/切页）时大部分数字是不变的，
    // 全卡片一起重滚会显得画面一直在晃。
    if (Math.abs(end - prevVal) < 0.005) {
      element.textContent = window.CoinFlowUtils.formatAmount(end);
      return;
    }
    const start = performance.now();
    const previousFrame = amountAnimationFrames.get(element);
    if (previousFrame) {
      cancelAnimationFrame(previousFrame);
    }

    const easeOutCubic = (value) => 1 - Math.pow(1 - value, 3);

    function tick(timestamp) {
      const progress = Math.min((timestamp - start) / duration, 1);
      const value = prevVal + (end - prevVal) * easeOutCubic(progress);
      element.textContent = window.CoinFlowUtils.formatAmount(value);
      if (progress < 1) {
        amountAnimationFrames.set(element, requestAnimationFrame(tick));
      } else {
        element.textContent = window.CoinFlowUtils.formatAmount(end);
        amountAnimationFrames.delete(element);
      }
    }

    amountAnimationFrames.set(element, requestAnimationFrame(tick));
  }

  function animatePercent(element, end, duration = 360) {
    if (!element) return;

    if (window.CoinFlowPerf && window.CoinFlowPerf.prefersReducedMotion()) {
      element.textContent = `${Math.round(end)}%`;
      return;
    }
    const prevVal = parseFloat(element.textContent.replace('%', '')) || 0;
    if (Math.round(end) === Math.round(prevVal)) {
      element.textContent = `${Math.round(end)}%`;
      return;
    }
    const start = performance.now();
    const previousFrame = percentAnimationFrames.get(element);
    if (previousFrame) {
      cancelAnimationFrame(previousFrame);
    }

    const easeOut = (value) => 1 - Math.pow(1 - value, 3);

    function tick(timestamp) {
      const progress = Math.min((timestamp - start) / duration, 1);
      const value = prevVal + (end - prevVal) * easeOut(progress);
      element.textContent = `${Math.round(value)}%`;
      if (progress < 1) {
        percentAnimationFrames.set(element, requestAnimationFrame(tick));
      } else {
        element.textContent = `${Math.round(end)}%`;
        percentAnimationFrames.delete(element);
      }
    }

    percentAnimationFrames.set(element, requestAnimationFrame(tick));
  }

  async function render() {
    const year = window.CoinFlowState.currentYear;
    const month = window.CoinFlowState.currentMonth;
    const daysInMonth = new Date(year, month, 0).getDate();

    if (monthDisplay) {
      monthDisplay.textContent = `${year}年${String(month).padStart(2, '0')}月`;
    }

    try {
      const stats = await window.CoinFlowDB.getMonthlyStats(year, month);
      const dailyAverage = daysInMonth > 0 ? stats.totalSpent / daysInMonth : 0;
      const progressPercent = stats.totalBudget > 0 ? (stats.totalSpent / stats.totalBudget) * 100 : 0;
      const remainingPercent = stats.totalBudget > 0 ? (stats.remainingBudget / stats.totalBudget) * 100 : 0;
      const clampedProgress = Math.min(progressPercent, 100);
      const progressClass = progressPercent >= 90 ? 'danger' : progressPercent >= 70 ? 'warning' : 'success';

      animateAmount(spentDisplay, stats.totalSpent, 520);
      if (remainingDisplay) {
        remainingDisplay.classList.toggle('success', stats.remainingBudget >= 0);
        remainingDisplay.classList.toggle('is-negative', stats.remainingBudget < 0);
        animateAmount(remainingDisplay, stats.remainingBudget, 520);
      }
      if (totalBudgetDisplay) {
        animateAmount(totalBudgetDisplay, stats.totalBudget, 520);
      }
      if (budgetProgressText) {
        animatePercent(budgetProgressText, progressPercent);
      }
      if (remainingBudgetRatio) {
        remainingBudgetRatio.classList.toggle('is-negative', remainingPercent < 0);
        animatePercent(remainingBudgetRatio, remainingPercent);
      }
      if (summaryDailyAverage) {
        summaryDailyAverage.textContent = window.CoinFlowUtils.formatAmount(dailyAverage);
      }

      if (summaryCard) {
        summaryCard.classList.toggle('warning-pulse', progressPercent >= 90);
      }
      if (mainProgressBar) {
        mainProgressBar.className = `progress-bar ${progressClass}`;
        mainProgressBar.style.width = `${clampedProgress}%`;
      }

      renderDoughnut(stats);
      renderCategoryBudgets(stats);
      renderRecent(stats.transactions);
      renderLedger(stats, dailyAverage);
    } catch (err) {
      console.error('渲染首页看板失败:', err);
      // 账本读取失败时给用户可见提示，而不是静默留下一个空看板。
      window.CoinFlowUtils.showToast('账本数据加载失败，请重试或重启应用', 'error');
    }
  }

  function renderDoughnut(stats) {
    const chartCanvas = document.getElementById('chart-doughnut-dashboard');
    const chartLabels = [];
    const chartData = [];
    const chartColors = [];

    getStatsCategoryEntries(stats).forEach(([key, cat]) => {
      const spent = stats.categorySpent[key] || 0;
      if (spent > 0) {
        chartLabels.push(cat.name);
        chartData.push(parseFloat(spent.toFixed(2)));
        chartColors.push(cat.color);
      }
    });

    if (chartCanvas) {
      window.CoinFlowCharts.createDoughnutChart(chartCanvas, chartData, chartLabels, chartColors);
    }

    if (centerPercent) {
      const percent = stats.totalBudget > 0 ? Math.round((stats.totalSpent / stats.totalBudget) * 100) : 0;
      centerPercent.textContent = `${percent}%`;
      centerPercent.style.color = percent >= 100 ? 'var(--color-danger)' : '#fff';
    }

    if (!legendContainer) return;
    legendContainer.innerHTML = '';
    if (chartData.length === 0) {
      legendContainer.innerHTML = '<div class="empty-state">当月尚无消费支出数据</div>';
      return;
    }

    getStatsCategoryEntries(stats).forEach(([key, cat]) => {
      const spent = stats.categorySpent[key] || 0;
      if (spent <= 0) return;

      const ratio = stats.totalSpent > 0 ? ((spent / stats.totalSpent) * 100).toFixed(1) : '0.0';
      const legendItem = document.createElement('div');
      legendItem.className = 'legend-row';
      legendItem.innerHTML = `
        <span class="legend-dot" style="background:${cat.color};"></span>
        <span class="legend-name">${window.CoinFlowUtils.escapeHtml(cat.name)}</span>
        <span class="legend-value">¥${spent.toFixed(2)}</span>
        <span class="legend-ratio">${ratio}%</span>
      `;
      legendContainer.appendChild(legendItem);
    });
  }

  function renderCategoryBudgets(stats) {
    if (!progressList) return;
    progressList.innerHTML = '';

    getStatsCategoryEntries(stats).forEach(([key, cat]) => {
      const spent = stats.categorySpent[key] || 0;
      const budget = stats.categoryBudgets[key] || 0;
      if (cat.deleted && spent <= 0) return;
      // 未设预算的分类不亮满格警告条：percent 恒 0，右侧标注「未设预算」。
      const hasBudget = budget > 0;
      const percent = hasBudget ? (spent / budget) * 100 : 0;
      const colorClass = !hasBudget ? 'success' : percent > 100 ? 'danger' : percent > 85 ? 'warning' : 'success';
      const overText = hasBudget && percent > 100 ? `<small style="color:var(--color-danger);">超 ¥${(spent - budget).toFixed(0)}</small>` : '';
      const budgetText = hasBudget ? `/ ¥${budget.toFixed(0)}` : '未设预算';

      const div = document.createElement('div');
      div.className = 'budget-progress-item';
      div.innerHTML = `
        <div class="budget-progress-top">
          <div class="budget-progress-title">
            ${window.CoinFlowCategories.iconHtml(cat)}
            <span>${window.CoinFlowUtils.escapeHtml(cat.name)}</span>
            ${overText}
          </div>
          <div class="budget-progress-value">
            <span>¥${spent.toFixed(0)}</span>
            <small>${budgetText}</small>
          </div>
        </div>
        <div class="progress-bar-container">
          <div class="progress-bar ${colorClass}" data-width="${Math.min(percent, 100)}" style="width:0%;"></div>
        </div>
      `;
      progressList.appendChild(div);
    });

    requestAnimationFrame(() => {
      progressList.querySelectorAll('.progress-bar[data-width]').forEach((bar) => {
        bar.style.width = `${bar.dataset.width}%`;
      });
    });
  }

  function renderRecent(transactions) {
    if (!recentList) return;
    recentList.innerHTML = '';

    const recentTxs = transactions.slice(0, 6);
    if (recentTxs.length === 0) {
      recentList.innerHTML = '<div class="empty-state">本月还没有记账记录</div>';
      return;
    }

    recentTxs.forEach((tx) => {
      const cat = window.CoinFlowCategories.getCategory(tx.category);
      const label = window.CoinFlowUtils.escapeHtml(tx.note || cat.name);
      const div = document.createElement('div');
      div.className = 'tx-row';
      div.setAttribute('role', 'button');
      div.setAttribute('tabindex', '0');
      div.setAttribute('aria-label', `查看明细：${label} ¥${tx.amount.toFixed(2)}`);
      div.addEventListener('click', () => window.navigateToPage('transactions'));
      div.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          window.navigateToPage('transactions');
        }
      });
      div.innerHTML = `
        <div class="tx-left">
          ${window.CoinFlowCategories.iconHtml(cat)}
          <div>
            <div class="tx-title">${label}</div>
            <div class="tx-subtitle">${window.CoinFlowUtils.formatFriendlyDate(tx.date)} · ${window.CoinFlowUtils.escapeHtml(cat.name)}</div>
          </div>
        </div>
        <div class="tx-amount">-¥${tx.amount.toFixed(2)}</div>
      `;
      recentList.appendChild(div);
    });
  }

  function renderLedger(stats, dailyAverage) {
    if (!ledgerList) return;

    let transactions = stats.transactions.slice();
    if (activeLedgerFilter !== 'all') {
      transactions = transactions.filter((tx) => tx.category === activeLedgerFilter);
    }

    if (ledgerSortType === 'amount-desc') {
      transactions.sort((a, b) => b.amount - a.amount);
    } else {
      transactions.sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        return (b.createdAt || 0) - (a.createdAt || 0);
      });
    }

    ledgerList.innerHTML = '';
    if (transactions.length === 0) {
      ledgerList.innerHTML = '<div class="empty-state">当月尚无符合筛选条件的账单</div>';
    } else if (ledgerSortType === 'amount-desc') {
      ledgerList.appendChild(buildLedgerGroup('金额排序', transactions));
    } else {
      const grouped = {};
      transactions.forEach((tx) => {
        if (!grouped[tx.date]) grouped[tx.date] = [];
        grouped[tx.date].push(tx);
      });

      Object.keys(grouped).sort((a, b) => b.localeCompare(a)).forEach((dateStr) => {
        ledgerList.appendChild(buildLedgerGroup(dateStr, grouped[dateStr]));
      });
    }

    const filteredTotal = transactions.reduce((sum, tx) => sum + tx.amount, 0);
    if (dashboardMonthTotal) {
      dashboardMonthTotal.textContent = window.CoinFlowUtils.formatAmount(filteredTotal);
    }
    if (dashboardMonthCount) {
      dashboardMonthCount.textContent = transactions.length;
    }
    if (dashboardMonthAverage) {
      dashboardMonthAverage.textContent = window.CoinFlowUtils.formatAmount(dailyAverage);
    }
  }

  function buildLedgerGroup(label, txs) {
    const group = document.createElement('div');
    group.className = 'ledger-day-group';
    const daySpent = txs.reduce((sum, item) => sum + item.amount, 0);
    const isDate = /^\d{4}-\d{2}-\d{2}$/.test(label);
    const dayLabel = isDate ? formatDashboardDate(label) : label;

    group.innerHTML = `
      <div class="ledger-day-header">
        <span>${dayLabel}</span>
        <span>支出 <strong>¥${daySpent.toFixed(2)}</strong></span>
      </div>
    `;

    txs.forEach((tx) => {
      const cat = window.CoinFlowCategories.getCategory(tx.category);
      const labelText = window.CoinFlowUtils.escapeHtml(tx.note || cat.name);
      const row = document.createElement('div');
      row.className = 'ledger-row';
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      row.setAttribute('aria-label', `查看明细：${labelText} ¥${tx.amount.toFixed(2)}`);
      row.innerHTML = `
        <div class="ledger-left">
          ${window.CoinFlowCategories.iconHtml(cat)}
          <div>
            <div class="ledger-title">${labelText}</div>
            <div class="ledger-subtitle">${formatTxTime(tx.createdAt)} <span class="ledger-category">${window.CoinFlowUtils.escapeHtml(cat.name)}</span></div>
          </div>
        </div>
        <div class="ledger-amount">-¥${tx.amount.toFixed(2)}</div>
      `;
      row.addEventListener('click', () => window.navigateToPage('transactions'));
      row.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          window.navigateToPage('transactions');
        }
      });
      group.appendChild(row);
    });

    return group;
  }

  function formatDashboardDate(dateStr) {
    const date = new Date(`${dateStr}T00:00:00`);
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const friendly = window.CoinFlowUtils.formatFriendlyDate(dateStr);
    const plain = `${date.getMonth() + 1}月${date.getDate()}日`;
    return friendly === plain ? `${month}月${day}日` : `${month}月${day}日  ${friendly}`;
  }

  function getStatsCategoryEntries(stats) {
    const entries = window.CoinFlowCategories.getCategoryEntries();
    const seen = new Set(entries.map(([key]) => key));
    Object.keys(stats.categorySpent || {}).forEach(key => {
      const spent = stats.categorySpent[key] || 0;
      if (!seen.has(key) && spent > 0) {
        entries.push([key, window.CoinFlowCategories.getCategory(key)]);
        seen.add(key);
      }
    });
    // 预算表里的陈旧 key（分类被 DB 层硬删/手工改过文件）只保留还能解析到
    // 真实分类的，否则看板会渲染出以 key 为名的幽灵行。
    const knownKeys = new Set(
      window.CoinFlowCategories.getCategoryEntries({ includeDeleted: true }).map(([key]) => key)
    );
    Object.keys(stats.categoryBudgets || {}).forEach(key => {
      const category = window.CoinFlowCategories.getCategory(key);
      if (!seen.has(key) && knownKeys.has(key) && !category.deleted) {
        entries.push([key, category]);
        seen.add(key);
      }
    });
    return entries;
  }

  function formatTxTime(createdAt) {
    if (!createdAt) return '';
    const date = new Date(createdAt);
    if (Number.isNaN(date.getTime())) return '';
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }

  window.CoinFlowDashboard = {
    init,
    render
  };
})();
