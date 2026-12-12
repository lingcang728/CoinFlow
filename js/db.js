// CoinFlow 单一 JSON 账本数据层（已移除冗余的浏览器 IndexedDB 双写后端）
// 桌面端通过 Electron IPC 读写 Documents\CoinFlow\Ledger\coinflow-ledger.json；
// 开发服务器模式通过同构的 /api/ledger 读写本地开发 JSON 账本。
(function() {
  const Core = window.CoinFlowLedgerCore;
  const INDEXEDDB_MIGRATION_MARKER = 'coinflow:indexeddb-migration-complete';

  let ledgerPromise = null;
  let ledgerCache = null;
  let ledgerWriteQueue = Promise.resolve();
  let cloudSyncToastShown = false;

  // 派生缓存：同一批月份被高频查询时命中 O(1) 缓存
  const rangeCache = new Map();
  let allTxSortedCache = null;

  function invalidateDerivedCaches() {
    rangeCache.clear();
    allTxSortedCache = null;
  }

  function cloneBudget(budget) {
    const src = budget || Core.DEFAULT_BUDGET;
    return {
      monthlyIncome: Number(src.monthlyIncome) || 0,
      savingsTarget: Number(src.savingsTarget) || 0,
      categoryBudgets: { ...(src.categoryBudgets || {}) }
    };
  }

  function shallowCloneLedger(ledger) {
    const nextPrefs = {};
    if (ledger.notePrefs && typeof ledger.notePrefs === 'object') {
      Object.keys(ledger.notePrefs).forEach((key) => {
        const item = ledger.notePrefs[key];
        nextPrefs[key] = {
          pinned: Array.isArray(item && item.pinned) ? item.pinned.slice() : [],
          hidden: Array.isArray(item && item.hidden) ? item.hidden.slice() : []
        };
      });
    }
    return {
      ...ledger,
      transactions: ledger.transactions.slice(),
      categories: ledger.categories.map(cat => ({ ...cat })),
      budget: ledger.budget ? cloneBudget(ledger.budget) : null,
      notePrefs: nextPrefs
    };
  }

  function hasDesktopLedger() {
    return Boolean(
      window.coinflowLedger &&
      typeof window.coinflowLedger.read === 'function' &&
      typeof window.coinflowLedger.write === 'function'
    );
  }

  function isHttpDevServer() {
    return !hasDesktopLedger() && (window.location.protocol === 'http:' || window.location.protocol === 'https:');
  }

  // ===== 底层传输适配器：Electron IPC 或 Dev Server REST =====
  let memoryFallbackLedger = Core.emptyLedger();

  async function transportRead() {
    if (hasDesktopLedger()) {
      return window.coinflowLedger.read();
    }
    if (isHttpDevServer()) {
      const res = await fetch('/api/ledger', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`开发账本读取失败 (${res.status})`);
      }
      return res.json();
    }
    return { exists: true, ledgerPath: 'memory', data: memoryFallbackLedger };
  }

  async function transportWrite(normalized) {
    if (hasDesktopLedger()) {
      return window.coinflowLedger.write(normalized);
    }
    if (isHttpDevServer()) {
      const res = await fetch('/api/ledger', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(normalized)
      });
      if (!res.ok) {
        throw new Error(`开发账本写入失败 (${res.status})`);
      }
      return res.json();
    }
    memoryFallbackLedger = normalized;
    return { ok: true };
  }

  // ===== 一次性旧版 IndexedDB 迁入桌面端（零依赖原生 API，仅 Electron 首次空账本时运行） =====
  function hasIndexedDBMigrationCompleted(ledger) {
    if (ledger && ledger.indexedDBMigrationComplete) return true;
    try {
      return Boolean(window.localStorage && window.localStorage.getItem(INDEXEDDB_MIGRATION_MARKER) === '1');
    } catch {
      return false;
    }
  }

  function setLocalStorageMigrationMarker() {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(INDEXEDDB_MIGRATION_MARKER, '1');
      }
    } catch {}
  }

  function readLegacyIndexedDBOnce() {
    if (!hasDesktopLedger() || !window.indexedDB) {
      return Promise.resolve({ transactions: [], categories: [], budget: null });
    }
    return new Promise((resolve) => {
      try {
        const req = window.indexedDB.open('CoinFlowDB');
        req.onerror = () => resolve(null);
        req.onsuccess = () => {
          const db = req.result;
          const names = Array.from(db.objectStoreNames || []);
          if (!names.includes('transactions') && !names.includes('budget')) {
            db.close();
            resolve({ transactions: [], categories: [], budget: null });
            return;
          }
          try {
            const tx = db.transaction(names, 'readonly');
            const result = { transactions: [], categories: [], budget: null };
            if (names.includes('transactions')) {
              tx.objectStore('transactions').getAll().onsuccess = (e) => {
                result.transactions = e.target.result || [];
              };
            }
            if (names.includes('categories')) {
              tx.objectStore('categories').getAll().onsuccess = (e) => {
                result.categories = e.target.result || [];
              };
            }
            if (names.includes('budget')) {
              tx.objectStore('budget').get('current').onsuccess = (e) => {
                result.budget = e.target.result || null;
              };
            }
            tx.oncomplete = () => {
              db.close();
              resolve(result);
            };
            tx.onerror = () => {
              db.close();
              resolve(null);
            };
          } catch {
            db.close();
            resolve(null);
          }
        };
      } catch {
        resolve(null);
      }
    });
  }

  async function writeLedgerData(data) {
    const normalized = Core.normalizeLedger(data);
    normalized.updatedAt = new Date().toISOString();
    await transportWrite(normalized);
    ledgerCache = normalized;
    invalidateDerivedCaches();
    return normalized;
  }

  function queueLedgerWrite(task) {
    const queued = ledgerWriteQueue.then(task);
    ledgerWriteQueue = queued.catch(error => {
      console.error('CoinFlow ledger write failed:', error);
    });
    return queued;
  }

  async function getLedgerData() {
    if (ledgerCache) return ledgerCache;

    if (!ledgerPromise) {
      ledgerPromise = (async () => {
        const response = await transportRead();
        if (response && response.warning && window.CoinFlowUtils && typeof window.CoinFlowUtils.showToast === 'function') {
          window.CoinFlowUtils.showToast(response.warning, response.recoveryFailed ? 'error' : 'warning');
        }
        if (response && response.cloudSynced && !cloudSyncToastShown &&
          window.CoinFlowUtils && typeof window.CoinFlowUtils.showToast === 'function') {
          cloudSyncToastShown = true;
          window.CoinFlowUtils.showToast('账本目录位于云盘同步文件夹中，同步可能占用文件导致保存失败，请留意备份', 'warning');
        }

        let ledger = Core.normalizeLedger(response && response.data);
        const isEmpty = ledger.transactions.length === 0 && ledger.categories.length === 0 && !ledger.budget;
        const migrationComplete = hasIndexedDBMigrationCompleted(ledger);
        const ledgerFileExists = Boolean(response && response.exists);
        let shouldWriteLedger = false;
        let migrationSourceFailed = false;

        if (hasDesktopLedger() && (!ledgerFileExists || isEmpty) && !migrationComplete && !(response && response.recoveryFailed)) {
          const legacy = await readLegacyIndexedDBOnce();
          if (legacy === null) {
            migrationSourceFailed = true;
          } else if (legacy.transactions.length > 0 || legacy.categories.length > 0 || legacy.budget) {
            ledger = Core.normalizeLedger({
              ...ledger,
              transactions: legacy.transactions,
              categories: legacy.categories,
              budget: legacy.budget || null,
              migratedFrom: 'indexeddb',
              migratedAt: new Date().toISOString()
            });
          }
          shouldWriteLedger = true;
        }

        if (hasDesktopLedger()) {
          if (ledger.indexedDBMigrationComplete) {
            setLocalStorageMigrationMarker();
          } else if (!(response && response.recoveryFailed) && !migrationSourceFailed) {
            ledger.indexedDBMigrationComplete = true;
            ledger.indexedDBMigrationCompletedAt = ledger.indexedDBMigrationCompletedAt || new Date().toISOString();
            shouldWriteLedger = true;
          }
        }

        if (shouldWriteLedger) {
          try {
            await writeLedgerData(ledger);
            if (ledger.indexedDBMigrationComplete) {
              setLocalStorageMigrationMarker();
            }
          } catch (writeError) {
            console.error('CoinFlow initial ledger write failed:', writeError);
            if (window.CoinFlowUtils && typeof window.CoinFlowUtils.showToast === 'function') {
              window.CoinFlowUtils.showToast('账本写入失败，本次以内存数据运行，请检查磁盘空间或同步盘占用', 'warning');
            }
          }
        }

        return ledger;
      })();
    }

    try {
      ledgerCache = await ledgerPromise;
    } catch (error) {
      ledgerPromise = null;
      throw error;
    }
    return ledgerCache;
  }

  async function saveLedgerMutation(mutator) {
    return queueLedgerWrite(async () => {
      const ledger = shallowCloneLedger(await getLedgerData());
      try {
        const result = await mutator(ledger);
        await writeLedgerData(ledger);
        return result;
      } finally {
        invalidateDerivedCaches();
      }
    });
  }

  async function getBudgetConfig() {
    const ledger = await getLedgerData();
    return cloneBudget(ledger.budget || Core.DEFAULT_BUDGET);
  }

  async function saveBudgetConfig(config) {
    return saveLedgerMutation((nextLedger) => {
      nextLedger.budget = cloneBudget(config);
      return cloneBudget(nextLedger.budget);
    });
  }

  async function getAllCategories() {
    const ledger = await getLedgerData();
    return ledger.categories.map(cat => ({ ...cat }));
  }

  async function saveCategory(category, options = {}) {
    const nextCategory = {
      ...category,
      updatedAt: category.updatedAt || Date.now()
    };
    const removeBudgetKey = options.removeBudgetKey;

    return saveLedgerMutation((nextLedger) => {
      const index = nextLedger.categories.findIndex(item => item.key === nextCategory.key);
      if (index === -1) {
        nextLedger.categories.push(nextCategory);
      } else {
        nextLedger.categories[index] = nextCategory;
      }
      if (removeBudgetKey && nextLedger.budget && nextLedger.budget.categoryBudgets) {
        const nextCategoryBudgets = { ...nextLedger.budget.categoryBudgets };
        delete nextCategoryBudgets[removeBudgetKey];
        nextLedger.budget = { ...nextLedger.budget, categoryBudgets: nextCategoryBudgets };
      }
      return { ...nextCategory };
    });
  }

  async function saveCategories(categories) {
    const nextCategories = categories.map(category => ({
      ...category,
      updatedAt: category.updatedAt || Date.now()
    }));

    return saveLedgerMutation((nextLedger) => {
      const byKey = new Map(nextLedger.categories.map(category => [category.key, category]));
      nextCategories.forEach(category => byKey.set(category.key, category));
      nextLedger.categories = Array.from(byKey.values());
      return nextCategories.map(cat => ({ ...cat }));
    });
  }

  async function clearCategories() {
    return saveLedgerMutation((nextLedger) => {
      nextLedger.categories = [];
      return true;
    });
  }

  async function countTransactionsByCategory(key) {
    const usageCounts = await getCategoryUsageCounts([key]);
    return usageCounts[key] || 0;
  }

  async function getCategoryUsageCounts(keys) {
    const keySet = Array.isArray(keys) && keys.length > 0 ? new Set(keys) : null;
    const counts = {};
    if (keySet) {
      keySet.forEach(key => {
        counts[key] = 0;
      });
    }

    const ledger = await getLedgerData();
    ledger.transactions.forEach(tx => {
      if (keySet && !keySet.has(tx.category)) return;
      counts[tx.category] = (counts[tx.category] || 0) + 1;
    });
    return counts;
  }

  async function addTransaction(tx) {
    const transactionInput = Core.normalizeTransactionInput(tx);
    if (!Core.isValidTransactionInput(transactionInput)) {
      throw new Error('账单数据无效，请检查金额与日期');
    }

    return saveLedgerMutation((nextLedger) => {
      const id = nextLedger.nextTransactionId;
      nextLedger.nextTransactionId += 1;
      const transaction = { id, ...transactionInput };
      nextLedger.transactions.push(transaction);
      return { ...transaction };
    });
  }

  async function addTransactions(transactions) {
    const transactionInputs = (Array.isArray(transactions) ? transactions : [])
      .map(Core.normalizeTransactionInput)
      .filter(Core.isValidTransactionInput);

    if (transactionInputs.length === 0) return [];

    const ledger = await getLedgerData();
    const preSeen = new Set(ledger.transactions.map(Core.transactionFingerprint));
    const hasFresh = transactionInputs.some(tx => !preSeen.has(Core.transactionFingerprint(tx)));
    if (!hasFresh) {
      const nothingSaved = [];
      nothingSaved.skippedCount = transactionInputs.length;
      return nothingSaved;
    }

    return saveLedgerMutation((nextLedger) => {
      const seen = new Set(nextLedger.transactions.map(Core.transactionFingerprint));
      const saved = [];
      transactionInputs.forEach((tx) => {
        const fingerprint = Core.transactionFingerprint(tx);
        if (seen.has(fingerprint)) return;
        seen.add(fingerprint);
        const transaction = { id: nextLedger.nextTransactionId, ...tx };
        nextLedger.nextTransactionId += 1;
        nextLedger.transactions.push(transaction);
        saved.push({ ...transaction });
      });
      nextLedger.nextTransactionId = Core.maxTransactionId(nextLedger.transactions) + 1;
      saved.skippedCount = transactionInputs.length - saved.length;
      return saved;
    });
  }

  async function applyImportBatch({ categories = [], transactions = [] } = {}) {
    const categoryRecords = (Array.isArray(categories) ? categories : [])
      .filter(category => category && typeof category === 'object' && category.key)
      .map(category => ({ ...category, updatedAt: category.updatedAt || Date.now() }));
    const transactionInputs = (Array.isArray(transactions) ? transactions : [])
      .map(Core.normalizeTransactionInput)
      .filter(Core.isValidTransactionInput);

    return saveLedgerMutation((nextLedger) => {
      if (categoryRecords.length > 0) {
        const byKey = new Map(nextLedger.categories.map(category => [category.key, category]));
        categoryRecords.forEach(category => byKey.set(category.key, category));
        nextLedger.categories = Array.from(byKey.values());
      }
      const seen = new Set(nextLedger.transactions.map(Core.transactionFingerprint));
      const saved = [];
      transactionInputs.forEach((tx) => {
        const fingerprint = Core.transactionFingerprint(tx);
        if (seen.has(fingerprint)) return;
        seen.add(fingerprint);
        const transaction = { id: nextLedger.nextTransactionId, ...tx };
        nextLedger.nextTransactionId += 1;
        nextLedger.transactions.push(transaction);
        saved.push({ ...transaction });
      });
      nextLedger.nextTransactionId = Core.maxTransactionId(nextLedger.transactions) + 1;
      saved.skippedCount = transactionInputs.length - saved.length;
      return saved;
    });
  }

  async function deleteTransaction(id) {
    const parsedId = parseInt(id, 10);
    return saveLedgerMutation((nextLedger) => {
      const before = nextLedger.transactions.length;
      nextLedger.transactions = nextLedger.transactions.filter(tx => parseInt(tx.id, 10) !== parsedId);
      return nextLedger.transactions.length !== before;
    });
  }

  async function clearTransactions() {
    return saveLedgerMutation((nextLedger) => {
      nextLedger.transactions = [];
      nextLedger.nextTransactionId = 1;
      return true;
    });
  }

  async function getTransactionById(id) {
    const parsedId = parseInt(id, 10);
    const ledger = await getLedgerData();
    const tx = ledger.transactions.find(item => parseInt(item.id, 10) === parsedId);
    return tx ? { ...tx } : undefined;
  }

  async function updateTransaction(id, updatedData) {
    const parsedId = parseInt(id, 10);
    return saveLedgerMutation((nextLedger) => {
      const index = nextLedger.transactions.findIndex(tx => parseInt(tx.id, 10) === parsedId);
      if (index === -1) throw new Error('Transaction not found');
      const next = {
        ...nextLedger.transactions[index],
        amount: parseFloat(updatedData.amount),
        category: updatedData.category,
        note: updatedData.note || '',
        date: updatedData.date
      };
      if (!Core.isValidTransactionInput(next)) throw new Error('账单数据无效，请检查金额与日期');
      nextLedger.transactions[index] = next;
      return { ...next };
    });
  }

  async function getAllTransactions() {
    const ledger = await getLedgerData();
    if (!allTxSortedCache) {
      allTxSortedCache = Core.sortTransactions(ledger.transactions.map(tx => ({ ...tx })));
    }
    return allTxSortedCache;
  }

  async function getTransactionsByDateRange(startDate, endDate) {
    const ledger = await getLedgerData();
    const cacheKey = `${startDate}|${endDate}`;
    let cached = rangeCache.get(cacheKey);
    if (!cached) {
      cached = Core.sortTransactions(
        ledger.transactions
          .filter(tx => tx.date >= startDate && tx.date <= endDate)
          .map(tx => ({ ...tx }))
      );
      if (rangeCache.size > 36) rangeCache.clear();
      rangeCache.set(cacheKey, cached);
    }
    return cached.map(tx => ({ ...tx }));
  }

  async function getTransactionsByMonth(year, month) {
    const formattedMonth = String(month).padStart(2, '0');
    const startDate = `${year}-${formattedMonth}-01`;
    const lastDay = new Date(year, month, 0).getDate();
    const endDate = `${year}-${formattedMonth}-${String(lastDay).padStart(2, '0')}`;
    return getTransactionsByDateRange(startDate, endDate);
  }

  async function getMonthlyStats(year, month) {
    const transactions = await getTransactionsByMonth(year, month);
    const budgetConfig = await getBudgetConfig();
    return Core.computeMonthlyStats(transactions, budgetConfig, year, month);
  }

  async function getStorageInfo() {
    if (hasDesktopLedger() && window.coinflowLedger.getPath) {
      return window.coinflowLedger.getPath();
    }
    if (isHttpDevServer()) {
      return { storage: 'dev-server-json', endpoint: '/api/ledger' };
    }
    return { storage: 'memory' };
  }

  async function getNotePrefs() {
    const ledger = await getLedgerData();
    const out = {};
    if (ledger.notePrefs && typeof ledger.notePrefs === 'object') {
      Object.keys(ledger.notePrefs).forEach((key) => {
        const entry = ledger.notePrefs[key];
        out[key] = {
          pinned: Array.isArray(entry && entry.pinned) ? entry.pinned.slice() : [],
          hidden: Array.isArray(entry && entry.hidden) ? entry.hidden.slice() : []
        };
      });
    }
    return out;
  }

  async function addCustomNote(categoryKey, text) {
    const Memory = window.CoinFlowNoteMemory;
    if (!Memory || !categoryKey || !String(text || '').trim()) return getNotePrefs();
    return saveLedgerMutation((nextLedger) => {
      nextLedger.notePrefs = Memory.addCustomNotePref(nextLedger.notePrefs, categoryKey, text);
      return nextLedger.notePrefs;
    });
  }

  async function removeSuggestedNote(categoryKey, text) {
    const Memory = window.CoinFlowNoteMemory;
    if (!Memory || !categoryKey || !String(text || '').trim()) return getNotePrefs();
    return saveLedgerMutation((nextLedger) => {
      nextLedger.notePrefs = Memory.removeNotePref(nextLedger.notePrefs, categoryKey, text);
      return nextLedger.notePrefs;
    });
  }

  async function exportLedgerSnapshot() {
    const ledger = await getLedgerData();
    return shallowCloneLedger(ledger);
  }

  window.CoinFlowDB = {
    getBudgetConfig,
    saveBudgetConfig,
    getAllCategories,
    saveCategory,
    saveCategories,
    clearCategories,
    countTransactionsByCategory,
    getCategoryUsageCounts,
    addTransaction,
    addTransactions,
    applyImportBatch,
    deleteTransaction,
    clearTransactions,
    getTransactionById,
    updateTransaction,
    getAllTransactions,
    getTransactionsByDateRange,
    getTransactionsByMonth,
    getMonthlyStats,
    getStorageInfo,
    getNotePrefs,
    addCustomNote,
    removeSuggestedNote,
    exportLedgerSnapshot
  };
})();
