// CoinFlow 单一事实源：账本 Schema、交易校验、指纹去重与月度聚合（Node 与渲染进程共用）
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.CoinFlowLedgerCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const DEFAULT_BUDGET = {
    monthlyIncome: 3000,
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

  function emptyLedger() {
    return {
      schemaVersion: 1,
      app: 'CoinFlow',
      storage: 'documents-ledger-json',
      updatedAt: new Date().toISOString(),
      nextTransactionId: 1,
      transactions: [],
      categories: [],
      budget: null,
      notePrefs: {}
    };
  }

  function maxTransactionId(transactions) {
    return (Array.isArray(transactions) ? transactions : []).reduce((max, tx) => {
      const id = Number(tx && tx.id);
      return Number.isFinite(id) && id > max ? id : max;
    }, 0);
  }

  function sanitizeTransactionRecord(tx) {
    if (!tx || typeof tx !== 'object') return null;
    const amount = Number(tx.amount);
    const createdAt = Number(tx.createdAt);
    return {
      ...tx,
      amount: Number.isFinite(amount) ? amount : 0,
      date: typeof tx.date === 'string' ? tx.date : (tx.date == null ? '' : String(tx.date)),
      category: typeof tx.category === 'string' ? tx.category : (tx.category == null ? '' : String(tx.category)),
      note: tx.note == null ? '' : String(tx.note),
      createdAt: Number.isFinite(createdAt) ? createdAt : 0
    };
  }

  function normalizeLedger(raw) {
    const data = { ...emptyLedger(), ...(raw || {}) };
    data.transactions = (Array.isArray(data.transactions) ? data.transactions : [])
      .map(sanitizeTransactionRecord)
      .filter(Boolean);
    data.categories = (Array.isArray(data.categories) ? data.categories : [])
      .filter(category => category && typeof category === 'object');
    data.budget = data.budget || null;
    data.notePrefs = sanitizeNotePrefs(data.notePrefs);
    data.nextTransactionId = Math.max(Number(data.nextTransactionId) || 1, maxTransactionId(data.transactions) + 1);
    return data;
  }

  function sanitizeNotePrefs(raw) {
    const result = {};
    if (!raw || typeof raw !== 'object') return result;
    Object.keys(raw).forEach((catKey) => {
      const entry = raw[catKey];
      if (!entry || typeof entry !== 'object') return;
      const pinned = Array.isArray(entry.pinned)
        ? entry.pinned.map(v => String(v || '').trim()).filter(Boolean).slice(0, 40)
        : [];
      const hidden = Array.isArray(entry.hidden)
        ? entry.hidden.map(v => String(v || '').trim()).filter(Boolean).slice(0, 80)
        : [];
      if (pinned.length > 0 || hidden.length > 0) {
        result[catKey] = { pinned, hidden };
      }
    });
    return result;
  }

  function isValidDateString(value) {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() + 1 === month && date.getDate() === day;
  }

  function normalizeTransactionInput(tx) {
    return {
      amount: parseFloat(tx && tx.amount),
      category: tx && tx.category,
      note: (tx && tx.note) || '',
      date: tx && tx.date,
      createdAt: (tx && tx.createdAt) || Date.now()
    };
  }

  function isValidTransactionInput(tx) {
    return Boolean(tx) &&
      Number.isFinite(tx.amount) && tx.amount > 0 &&
      Boolean(tx.category) &&
      isValidDateString(tx.date);
  }

  function transactionFingerprint(tx) {
    const amount = Number.isFinite(tx.amount) ? tx.amount.toFixed(2) : String(tx.amount);
    return `${tx.date}|${amount}|${tx.category}|${tx.note || ''}`;
  }

  function sortTransactions(txs) {
    return txs.sort((a, b) => {
      if (a.date !== b.date) {
        return b.date.localeCompare(a.date);
      }
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
  }

  function computeMonthlyStats(transactions, budgetConfig, year, month) {
    const formattedMonth = String(month).padStart(2, '0');
    const safeBudget = budgetConfig || DEFAULT_BUDGET;
    let totalSpent = 0;
    const categorySpent = {};

    Object.keys(safeBudget.categoryBudgets || {}).forEach((key) => {
      categorySpent[key] = 0;
    });

    (Array.isArray(transactions) ? transactions : []).forEach((tx) => {
      totalSpent += tx.amount;
      if (categorySpent[tx.category] === undefined) {
        categorySpent[tx.category] = 0;
      }
      categorySpent[tx.category] += tx.amount;
    });

    const totalBudget = (Number(safeBudget.monthlyIncome) || 0) - (Number(safeBudget.savingsTarget) || 0);
    const roundedCategorySpent = {};
    Object.keys(categorySpent).forEach((key) => {
      roundedCategorySpent[key] = parseFloat(categorySpent[key].toFixed(2));
    });

    return {
      year,
      month: formattedMonth,
      totalSpent: parseFloat(totalSpent.toFixed(2)),
      totalBudget: parseFloat(totalBudget.toFixed(2)),
      remainingBudget: parseFloat((totalBudget - totalSpent).toFixed(2)),
      progressPercent: totalBudget > 0 ? parseFloat(((totalSpent / totalBudget) * 100).toFixed(1)) : 0,
      categoryBudgets: safeBudget.categoryBudgets || {},
      categorySpent: roundedCategorySpent,
      transactions: transactions || []
    };
  }

  /**
   * 从刚导入的一批交易中找出最新月份，用于自动切换视图。
   */
  function pickLatestImportedMonth(transactions) {
    let latest = '';
    (Array.isArray(transactions) ? transactions : []).forEach((tx) => {
      if (tx && typeof tx.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(tx.date)) {
        const ym = tx.date.slice(0, 7);
        if (ym > latest) latest = ym;
      }
    });
    if (!latest) return null;
    const [year, month] = latest.split('-').map(Number);
    return { year, month };
  }

  return {
    DEFAULT_BUDGET,
    emptyLedger,
    maxTransactionId,
    sanitizeTransactionRecord,
    normalizeLedger,
    isValidDateString,
    normalizeTransactionInput,
    isValidTransactionInput,
    transactionFingerprint,
    sortTransactions,
    computeMonthlyStats,
    pickLatestImportedMonth
  };
});
