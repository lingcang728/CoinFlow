// CoinFlow 预算设置与智能划分面板逻辑（托管在统一设置中心内）
(function() {
  const form = document.getElementById('form-budget-settings');
  const inputIncome = document.getElementById('input-monthly-income');
  const inputSavings = document.getElementById('input-savings-target');
  const btnAuto = document.getElementById('btn-auto-allocate-budget');
  const btnSave = document.getElementById('btn-save-budget');
  const inputsGrid = document.getElementById('category-budgets-inputs-grid');

  const disposableDisplay = document.getElementById('val-disposable-display');
  const catTotalDisplay = document.getElementById('val-cat-budget-total-display');
  let isSavingBudget = false;
  let hasInitialized = false;

  function init() {
    if (hasInitialized || !form) return;
    renderBudgetInputs();

    document.querySelectorAll('[data-open-budget]').forEach((button) => {
      button.addEventListener('click', openModal);
    });

    inputIncome.addEventListener('input', updateBudgetCalculations);
    inputSavings.addEventListener('input', updateBudgetCalculations);
    inputsGrid.addEventListener('input', updateBudgetCalculations);

    btnAuto.addEventListener('click', autoAllocate);
    window.CoinFlowUtils.events.on('categoriesChanged', () => {
      renderBudgetInputs();
      loadConfig();
    });

    form.addEventListener('submit', saveBudget);
    hasInitialized = true;
  }

  function renderBudgetInputs() {
    if (!inputsGrid) return;
    inputsGrid.innerHTML = '';
    window.CoinFlowCategories.getCategoryEntries().forEach(([key, cat]) => {
      const div = document.createElement('div');
      div.className = 'form-group';
      div.innerHTML = `
        <label for="budget-cat-${key}">${window.CoinFlowUtils.escapeHtml(cat.emoji)} ${window.CoinFlowUtils.escapeHtml(cat.name)}</label>
        <input type="number" id="budget-cat-${key}" class="form-input budget-cat-input" data-category="${key}" placeholder="0" min="0">
      `;
      inputsGrid.appendChild(div);
    });
  }

  async function loadConfig() {
    try {
      const config = await window.CoinFlowDB.getBudgetConfig();
      renderBudgetInputs();
      inputIncome.value = config.monthlyIncome;
      inputSavings.value = config.savingsTarget;

      Object.keys(config.categoryBudgets).forEach(key => {
        const input = document.getElementById(`budget-cat-${key}`);
        if (input) {
          input.value = config.categoryBudgets[key];
        }
      });

      updateBudgetCalculations();
    } catch (e) {
      console.error('加载预算配置失败:', e);
    }
  }

  async function openModal() {
    if (window.CoinFlowSettings && typeof window.CoinFlowSettings.open === 'function') {
      window.CoinFlowSettings.open('budget');
    } else {
      await loadConfig();
    }
  }

  function closeModal() {
    if (window.CoinFlowSettings && typeof window.CoinFlowSettings.close === 'function') {
      window.CoinFlowSettings.close();
    }
  }

  function updateBudgetCalculations() {
    const income = parseFloat(inputIncome.value) || 0;
    const savings = parseFloat(inputSavings.value) || 0;
    const disposable = income - savings;

    disposableDisplay.textContent = window.CoinFlowUtils.formatAmount(disposable);

    let catTotal = 0;
    document.querySelectorAll('.budget-cat-input').forEach(input => {
      catTotal += parseFloat(input.value) || 0;
    });

    catTotalDisplay.textContent = window.CoinFlowUtils.formatAmount(catTotal);

    if (catTotal > disposable) {
      catTotalDisplay.style.color = 'var(--color-danger)';
    } else {
      catTotalDisplay.style.color = 'var(--color-success)';
    }
  }

  function autoAllocate() {
    const income = parseFloat(inputIncome.value) || 0;
    const savings = parseFloat(inputSavings.value) || 0;
    const disposable = Math.max(0, income - savings);

    if (disposable === 0) {
      window.CoinFlowUtils.showToast('可支配金额为0，无法分配', 'warning');
      return;
    }

    const inputs = Array.from(document.querySelectorAll('.budget-cat-input'));
    if (inputs.length === 0) {
      window.CoinFlowUtils.showToast('暂无可分配分类', 'warning');
      return;
    }

    let allocated = 0;
    inputs.forEach((input, index) => {
      const cumulative = Math.round((disposable * (index + 1)) / inputs.length);
      input.value = Math.max(0, cumulative - allocated);
      allocated = cumulative;
    });

    updateBudgetCalculations();
    window.CoinFlowUtils.showToast('已按当前分类均分预算', 'success');
  }

  async function saveBudget(e) {
    e.preventDefault();
    if (isSavingBudget) return;

    const income = parseFloat(inputIncome.value) || 0;
    const savings = parseFloat(inputSavings.value) || 0;

    const categoryBudgets = {};
    document.querySelectorAll('.budget-cat-input').forEach(input => {
      const catKey = input.dataset.category;
      categoryBudgets[catKey] = parseFloat(input.value) || 0;
    });

    const config = {
      id: 'current',
      monthlyIncome: income,
      savingsTarget: savings,
      categoryBudgets
    };

    try {
      isSavingBudget = true;
      btnSave.disabled = true;
      btnSave.setAttribute('aria-busy', 'true');
      btnSave.textContent = '保存中...';

      await window.CoinFlowDB.saveBudgetConfig(config);
      window.CoinFlowUtils.showToast('预算配置保存成功', 'success');
      closeModal();
      window.CoinFlowUtils.events.emit('dataChanged');
    } catch (err) {
      console.error('保存失败:', err);
      const message = err && err.message ? `保存失败：${err.message}` : '保存失败，请重试';
      window.CoinFlowUtils.showToast(message, 'error');
    } finally {
      isSavingBudget = false;
      btnSave.disabled = false;
      btnSave.removeAttribute('aria-busy');
      btnSave.textContent = '保存配置';
    }
  }

  window.CoinFlowBudget = {
    init,
    loadConfig,
    openModal,
    closeModal
  };
})();
