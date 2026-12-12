// CoinFlow 一体化看板与主账单工作台（合并明细页、去除重复卡片与 60fps 帧循环）
(function() {
  const monthDisplay = document.getElementById('current-month-text') || document.getElementById('current-month-display');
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
  const ledgerFilterRow = document.getElementById('dashboard-ledger-filters');
  const ledgerList = document.getElementById('dashboard-ledger-list');
  const ledgerSortBtn = document.getElementById('dashboard-ledger-sort');
  const ledgerSearchInput = document.getElementById('dashboard-ledger-search');
  const dashboardMonthTotal = document.getElementById('dashboard-month-total');
  const dashboardMonthCount = document.getElementById('dashboard-month-count');
  const dashboardMonthAverage = document.getElementById('dashboard-month-average');

  let hasBoundEvents = false;
  let activeLedgerFilter = 'all';
  let ledgerSortType = 'time-desc';
  let searchTerm = '';
  let latestStats = null;
  let latestDailyAverage = 0;

  function init() {
    if (!hasBoundEvents) {
      if (ledgerSortBtn) {
        ledgerSortBtn.addEventListener('click', () => {
          ledgerSortType = ledgerSortType === 'time-desc' ? 'amount-desc' : 'time-desc';
          const labelSpan = ledgerSortBtn.querySelector('span');
          if (labelSpan) {
            labelSpan.textContent = ledgerSortType === 'time-desc' ? '时间降序' : '金额降序';
          }
          if (latestStats) {
            renderLedger(latestStats, latestDailyAverage);
          } else {
            render();
          }
        });
      }

      if (ledgerSearchInput) {
        let searchTimer = 0;
        ledgerSearchInput.addEventListener('input', () => {
          searchTerm = ledgerSearchInput.value.trim().toLowerCase();
          if (searchTimer) clearTimeout(searchTimer);
          searchTimer = window.setTimeout(() => {
            if (latestStats) {
              renderLedger(latestStats, latestDailyAverage);
            } else {
              render();
            }
          }, 90);
        });
      }

      // 事件委托：点击或回车任意账单行直接就地编辑，不再重复挂载数百个监听器
      if (ledgerList) {
        ledgerList.addEventListener('click', (event) => {
          const row = event.target.closest('.ledger-row[data-id]');
          if (!row || !ledgerList.contains(row)) return;
          if (window.CoinFlowTransactions && typeof window.CoinFlowTransactions.openEditModal === 'function') {
            window.CoinFlowTransactions.openEditModal(row.dataset.id);
          }
        });
        ledgerList.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          const row = event.target.closest('.ledger-row[data-id]');
          if (!row || !ledgerList.contains(row)) return;
          event.preventDefault();
          if (window.CoinFlowTransactions && typeof window.CoinFlowTransactions.openEditModal === 'function') {
            window.CoinFlowTransactions.openEditModal(row.dataset.id);
          }
        });
      }

      window.CoinFlowUtils.events.on('categoriesChanged', () => {
        renderLedgerFilters();
      });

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

    const fragment = document.createDocumentFragment();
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
        if (latestStats) {
          renderLedger(latestStats, latestDailyAverage);
        } else {
          render();
        }
      });
      fragment.appendChild(btn);
    });
    ledgerFilterRow.appendChild(fragment);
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

      latestStats = stats;
      latestDailyAverage = dailyAverage;

      if (spentDisplay) {
        spentDisplay.textContent = window.CoinFlowUtils.formatAmount(stats.totalSpent);
      }
      if (remainingDisplay) {
        remainingDisplay.classList.toggle('success', stats.remainingBudget >= 0);
        remainingDisplay.classList.toggle('is-negative', stats.remainingBudget < 0);
        remainingDisplay.textContent = window.CoinFlowUtils.formatAmount(stats.remainingBudget);
      }
      if (totalBudgetDisplay) {
        totalBudgetDisplay.textContent = window.CoinFlowUtils.formatAmount(stats.totalBudget);
      }
      if (budgetProgressText) {
        budgetProgressText.textContent = `${Math.round(progressPercent)}%`;
      }
      if (remainingBudgetRatio) {
        remainingBudgetRatio.classList.toggle('is-negative', remainingPercent < 0);
        remainingBudgetRatio.textContent = `${Math.round(remainingPercent)}%`;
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
      renderLedger(stats, dailyAverage);
    } catch (err) {
      console.error('渲染首页看板失败:', err);
      window.CoinFlowUtils.showToast('账本数据加载失败，请重试或重启应用', 'error');
    }
  }

  function renderDoughnut(stats) {
    const chartCanvas = document.getElementById('chart-doughnut-dashboard');
    const chartLabels = [];
    const chartData = [];
    const chartColors = [];
    const entries = window.CoinFlowCategories.getStatsCategoryEntries(stats);

    entries.forEach(([key, cat]) => {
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
      centerPercent.style.color = percent >= 100 ? 'var(--color-danger)' : '#f8fafc';
    }

    if (!legendContainer) return;
    legendContainer.innerHTML = '';
    if (chartData.length === 0) {
      legendContainer.innerHTML = '<div class="empty-state">当月尚无消费支出数据</div>';
      return;
    }

    const fragment = document.createDocumentFragment();
    entries
      .filter(([key]) => (stats.categorySpent[key] || 0) > 0)
      .sort(([kA], [kB]) => (stats.categorySpent[kB] || 0) - (stats.categorySpent[kA] || 0))
      .forEach(([key, cat]) => {
        const spent = stats.categorySpent[key] || 0;
        const ratio = stats.totalSpent > 0 ? ((spent / stats.totalSpent) * 100).toFixed(1) : '0.0';
        const legendItem = document.createElement('div');
        legendItem.className = 'legend-row';
        legendItem.innerHTML = `
          <span class="legend-dot" style="background:${cat.color};"></span>
          <span class="legend-name">${window.CoinFlowUtils.escapeHtml(cat.name)}</span>
          <span class="legend-value">¥${spent.toFixed(2)}</span>
          <span class="legend-ratio">${ratio}%</span>
        `;
        fragment.appendChild(legendItem);
      });
    legendContainer.appendChild(fragment);
  }

  function renderCategoryBudgets(stats) {
    if (!progressList) return;
    progressList.innerHTML = '';
    const fragment = document.createDocumentFragment();

    window.CoinFlowCategories.getStatsCategoryEntries(stats).forEach(([key, cat]) => {
      const spent = stats.categorySpent[key] || 0;
      const budget = stats.categoryBudgets[key] || 0;
      if (cat.deleted && spent <= 0) return;

      const hasBudget = budget > 0;
      const percent = hasBudget ? (spent / budget) * 100 : 0;
      const colorClass = !hasBudget ? 'success' : percent > 100 ? 'danger' : percent > 85 ? 'warning' : 'success';
      const overText = hasBudget && percent > 100
        ? `<small class="over-budget-tag">超 ¥${(spent - budget).toFixed(0)}</small>`
        : '';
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
          <div class="progress-bar ${colorClass}" style="width:${Math.min(percent, 100)}%;"></div>
        </div>
      `;
      fragment.appendChild(div);
    });

    progressList.appendChild(fragment);
  }

  function renderLedger(stats, dailyAverage) {
    if (!ledgerList) return;

    let transactions = stats.transactions.slice();
    if (activeLedgerFilter !== 'all') {
      transactions = transactions.filter((tx) => tx.category === activeLedgerFilter);
    }
    if (searchTerm) {
      transactions = transactions.filter((tx) => {
        const cat = window.CoinFlowCategories.getCategory(tx.category);
        const searchable = `${tx.note || ''} ${cat.name || ''} ${tx.date || ''}`.toLowerCase();
        return searchable.includes(searchTerm);
      });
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
      ledgerList.innerHTML = `
        <div class="empty-state ledger-empty">
          <p>${searchTerm || activeLedgerFilter !== 'all' ? '没有符合筛选条件的账单' : '本月还没有记账记录'}</p>
          ${!searchTerm && activeLedgerFilter === 'all' ? '<button type="button" class="btn-secondary empty-cta-btn" data-open-quick-add>记第一笔账</button>' : ''}
        </div>
      `;
      const emptyBtn = ledgerList.querySelector('[data-open-quick-add]');
      if (emptyBtn) {
        emptyBtn.addEventListener('click', () => window.openQuickAdd && window.openQuickAdd());
      }
    } else {
      const fragment = document.createDocumentFragment();
      if (ledgerSortType === 'amount-desc') {
        fragment.appendChild(buildLedgerGroup('按金额降序', transactions));
      } else {
        const grouped = {};
        transactions.forEach((tx) => {
          if (!grouped[tx.date]) grouped[tx.date] = [];
          grouped[tx.date].push(tx);
        });
        Object.keys(grouped).sort((a, b) => b.localeCompare(a)).forEach((dateStr) => {
          fragment.appendChild(buildLedgerGroup(dateStr, grouped[dateStr]));
        });
      }
      ledgerList.appendChild(fragment);
    }

    const filteredTotal = parseFloat(transactions.reduce((sum, tx) => sum + tx.amount, 0).toFixed(2));
    if (dashboardMonthTotal) {
      dashboardMonthTotal.textContent = window.CoinFlowUtils.formatAmount(filteredTotal);
    }
    if (dashboardMonthCount) {
      dashboardMonthCount.textContent = String(transactions.length);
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

    const header = document.createElement('div');
    header.className = 'ledger-day-header';
    header.innerHTML = `
      <span>${dayLabel}</span>
      <span>支出 <strong>¥${daySpent.toFixed(2)}</strong></span>
    `;
    group.appendChild(header);

    txs.forEach((tx) => {
      const cat = window.CoinFlowCategories.getCategory(tx.category);
      const labelText = window.CoinFlowUtils.escapeHtml(tx.note || cat.name);
      const timeMeta = isDate ? formatTxTime(tx.createdAt) : tx.date;
      const row = document.createElement('div');
      row.className = 'ledger-row';
      row.dataset.id = String(tx.id);
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      row.setAttribute('aria-label', `编辑账单：${labelText} ¥${tx.amount.toFixed(2)}`);
      row.innerHTML = `
        <div class="ledger-left">
          ${window.CoinFlowCategories.iconHtml(cat)}
          <div class="ledger-text-block">
            <div class="ledger-title">${labelText}</div>
            <div class="ledger-subtitle">
              ${timeMeta ? `<span>${timeMeta}</span><span class="meta-dot" aria-hidden="true">·</span>` : ''}
              <span class="ledger-category">${window.CoinFlowUtils.escapeHtml(cat.name)}</span>
            </div>
          </div>
        </div>
        <div class="ledger-amount">-¥${tx.amount.toFixed(2)}</div>
      `;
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
    return friendly === plain ? `${month}月${day}日` : `${month}月${day}日 · ${friendly}`;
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
