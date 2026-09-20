// CoinFlow 数据管理层
// 桌面端优先使用 Documents\CoinFlow\Ledger\coinflow-ledger.json。
// 浏览器/PWA 环境保留 IndexedDB 兜底。
const DB_NAME = 'CoinFlowDB';
const DB_VERSION = 2;
const INDEXEDDB_MIGRATION_MARKER = 'coinflow:indexeddb-migration-complete';

let dbPromise = null;
let ledgerPromise = null;
let ledgerCache = null;
let ledgerWriteQueue = Promise.resolve();
let cloudSyncToastShown = false;

function getDB() {
  if (!window.idb || typeof window.idb.openDB !== 'function') {
    throw new Error('IndexedDB helper library is not loaded');
  }

  if (!dbPromise) {
    dbPromise = idb.openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('transactions')) {
          const txStore = db.createObjectStore('transactions', { keyPath: 'id', autoIncrement: true });
          txStore.createIndex('date', 'date', { unique: false });
          txStore.createIndex('category', 'category', { unique: false });
        }
        if (!db.objectStoreNames.contains('budget')) {
          db.createObjectStore('budget');
        }
        if (!db.objectStoreNames.contains('categories')) {
          const categoryStore = db.createObjectStore('categories', { keyPath: 'key' });
          categoryStore.createIndex('name', 'name', { unique: false });
          categoryStore.createIndex('hidden', 'hidden', { unique: false });
        }
      }
    });
  }
  return dbPromise;
}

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

function clone(value) {
  if (value === undefined) return undefined;
  return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

// 按日期区间缓存排好序的交易副本：一次页面刷新会拉取同一批月份 2~8 次
// （顶栏 + 看板 + 统计页 6 个月趋势），全部命中缓存后只需做一次过滤排序。
const rangeCache = new Map();

function invalidateDerivedCaches() {
  rangeCache.clear();
}

function hasDesktopLedger() {
  return Boolean(
    window.coinflowLedger &&
    typeof window.coinflowLedger.read === 'function' &&
    typeof window.coinflowLedger.write === 'function'
  );
}

function emptyLedger() {
  return {
    schemaVersion: 1,
    app: 'CoinFlow',
    storage: 'documents-ledger-json',
    updatedAt: new Date().toISOString(),
    nextTransactionId: 1,
    transactions: [],
    categories: [],
    budget: null
  };
}

function maxTransactionId(transactions) {
  return transactions.reduce((max, tx) => {
    const id = Number(tx && tx.id);
    return Number.isFinite(id) && id > max ? id : max;
  }, 0);
}

// JSON 合法但字段畸形（手改 / 同步盘写坏）的记录会在渲染路径上抛
// localeCompare / toFixed TypeError。这里做逐条兜底归一：宁可把坏字段
// 修成安全值并保留记录，也不让一条脏数据崩掉整月列表。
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
  data.nextTransactionId = Math.max(Number(data.nextTransactionId) || 1, maxTransactionId(data.transactions) + 1);
  return data;
}

function hasIndexedDBMigrationCompleted(ledger) {
  if (ledger && ledger.indexedDBMigrationComplete) return true;
  try {
    return window.localStorage && window.localStorage.getItem(INDEXEDDB_MIGRATION_MARKER) === '1';
  } catch (_error) {
    return false;
  }
}

function setLocalStorageMigrationMarker() {
  try {
    if (window.localStorage) {
      window.localStorage.setItem(INDEXEDDB_MIGRATION_MARKER, '1');
    }
  } catch (_error) {
  }
}

function markIndexedDBMigrationComplete(ledger) {
  ledger.indexedDBMigrationComplete = true;
  ledger.indexedDBMigrationCompletedAt = ledger.indexedDBMigrationCompletedAt || new Date().toISOString();
  setLocalStorageMigrationMarker();
}

async function readIndexedDBSnapshot() {
  try {
    const db = await getDB();
    return {
      transactions: await db.getAll('transactions'),
      categories: db.objectStoreNames.contains('categories') ? await db.getAll('categories') : [],
      budget: await db.get('budget', 'current')
    };
  } catch (error) {
    // 返回 null 表示「读取失败」而非「真的没有旧数据」，由调用方决定是否允许标记迁移完成。
    console.warn('CoinFlow IndexedDB migration skipped:', error);
    return null;
  }
}

async function writeLedgerData(data) {
  const normalized = normalizeLedger(data);
  normalized.updatedAt = new Date().toISOString();
  await window.coinflowLedger.write(normalized);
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
  if (!hasDesktopLedger()) return null;
  if (ledgerCache) return ledgerCache;

  if (!ledgerPromise) {
    ledgerPromise = (async () => {
      const response = await window.coinflowLedger.read();
      if (response && response.warning && window.CoinFlowUtils && typeof window.CoinFlowUtils.showToast === 'function') {
        window.CoinFlowUtils.showToast(response.warning, response.recoveryFailed ? 'error' : 'warning');
      }
      if (response && response.cloudSynced && !cloudSyncToastShown &&
        window.CoinFlowUtils && typeof window.CoinFlowUtils.showToast === 'function') {
        // OneDrive「已知文件夹移动」会把 Documents 重定向到同步目录：账本明文上云、
        // 同步持锁可致写失败、多机冲突副本不被识别。每次启动最多提示一次。
        cloudSyncToastShown = true;
        window.CoinFlowUtils.showToast('账本目录位于 OneDrive 同步文件夹中，同步可能占用文件导致保存失败，建议改用纯本地目录', 'warning');
      }
      let ledger = normalizeLedger(response && response.data);
      const isEmpty = ledger.transactions.length === 0 && ledger.categories.length === 0 && !ledger.budget;
      const migrationComplete = hasIndexedDBMigrationCompleted(ledger);
      const ledgerFileExists = Boolean(response && response.exists);
      let shouldWriteLedger = false;
      let migrationSourceFailed = false;

      if ((!ledgerFileExists || isEmpty) && !migrationComplete && !(response && response.recoveryFailed)) {
        const legacy = await readIndexedDBSnapshot();
        if (legacy === null) {
          // 迁移源读取失败（瞬时故障）：不标记迁移完成，下次启动重试，
          // 避免旧 IndexedDB 数据因「假完成」标记而永久搁浅。
          migrationSourceFailed = true;
        } else if (legacy.transactions.length > 0 || legacy.categories.length > 0 || legacy.budget) {
          ledger = normalizeLedger({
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

      if (ledger.indexedDBMigrationComplete) {
        // 文件里已有持久标记，同步 localStorage 加速标记即可。
        markIndexedDBMigrationComplete(ledger);
      } else if (!(response && response.recoveryFailed) && !migrationSourceFailed) {
        // 只先把标记写到账本对象上、随本次写盘一起落盘；
        // localStorage 加速标记必须等 writeLedgerData 成功后再落，
        // 否则写失败会让「迁移完成」先于数据持久化，旧数据永久搁浅。
        ledger.indexedDBMigrationComplete = true;
        ledger.indexedDBMigrationCompletedAt = ledger.indexedDBMigrationCompletedAt || new Date().toISOString();
        shouldWriteLedger = true;
      }

      if (shouldWriteLedger) {
        // 初始化阶段的回写失败（磁盘满 / 同步盘占用等）不应让整个应用瘫痪：
        // 先以内存数据继续运行，后续任何一次成功保存都会把状态补写回磁盘。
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
    // 读取失败时允许下一次调用重试，而不是让所有页面从此永远失败（表现为假死）。
    ledgerPromise = null;
    throw error;
  }
  return ledgerCache;
}

async function saveLedgerMutation(mutator) {
  return queueLedgerWrite(async () => {
    // getLedgerData 返回的是 ledgerCache 本体，mutator 必须作用于副本：
    // 否则写盘失败时会留下"磁盘未变、内存已变"的幽灵数据（重启即丢）。
    const ledger = clone(await getLedgerData());
    try {
      const result = await mutator(ledger);
      await writeLedgerData(ledger);
      return result;
    } finally {
      // 无论写盘成败都让派生缓存失效：成功路径下数据已变，失败路径下
      // 重新过滤一遍未变的缓存也只是多花一次 O(n)，保证不会出现陈旧读。
      invalidateDerivedCaches();
    }
  });
}

async function getBudgetConfig() {
  const ledger = await getLedgerData();
  if (ledger) {
    return clone(ledger.budget || DEFAULT_BUDGET);
  }

  const db = await getDB();
  const config = await db.get('budget', 'current');
  return config || { ...DEFAULT_BUDGET };
}

async function saveBudgetConfig(config) {
  const ledger = await getLedgerData();
  if (ledger) {
    return saveLedgerMutation((nextLedger) => {
      nextLedger.budget = clone(config);
      return clone(config);
    });
  }

  const db = await getDB();
  await db.put('budget', config, 'current');
  return config;
}

async function getAllCategories() {
  const ledger = await getLedgerData();
  if (ledger) {
    return clone(ledger.categories);
  }

  const db = await getDB();
  if (!db.objectStoreNames.contains('categories')) return [];
  return db.getAll('categories');
}

// options.removeBudgetKey：在同一账本写入里顺带摘除该分类的预算项，
// 供"删除分类"使用，避免分类记录与预算配置分两次落盘留下孤儿 key。
async function saveCategory(category, options = {}) {
  const nextCategory = {
    ...category,
    updatedAt: category.updatedAt || Date.now()
  };
  const removeBudgetKey = options.removeBudgetKey;

  const ledger = await getLedgerData();
  if (ledger) {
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
      return clone(nextCategory);
    });
  }

  const db = await getDB();
  await db.put('categories', nextCategory);
  if (removeBudgetKey) {
    const config = await db.get('budget', 'current');
    if (config && config.categoryBudgets && removeBudgetKey in config.categoryBudgets) {
      const nextCategoryBudgets = { ...config.categoryBudgets };
      delete nextCategoryBudgets[removeBudgetKey];
      await db.put('budget', { ...config, categoryBudgets: nextCategoryBudgets }, 'current');
    }
  }
  return nextCategory;
}

async function saveCategories(categories) {
  const nextCategories = categories.map(category => ({
    ...category,
    updatedAt: category.updatedAt || Date.now()
  }));

  const ledger = await getLedgerData();
  if (ledger) {
    return saveLedgerMutation((nextLedger) => {
      const byKey = new Map(nextLedger.categories.map(category => [category.key, category]));
      nextCategories.forEach(category => byKey.set(category.key, category));
      nextLedger.categories = Array.from(byKey.values());
      return clone(nextCategories);
    });
  }

  const db = await getDB();
  const tx = db.transaction('categories', 'readwrite');
  nextCategories.forEach(category => tx.store.put(category));
  await tx.done;
  return nextCategories;
}

async function clearCategories() {
  const ledger = await getLedgerData();
  if (ledger) {
    return saveLedgerMutation((nextLedger) => {
      nextLedger.categories = [];
      return true;
    });
  }

  const db = await getDB();
  await db.clear('categories');
  return true;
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
  if (ledger) {
    ledger.transactions.forEach(tx => {
      if (keySet && !keySet.has(tx.category)) return;
      counts[tx.category] = (counts[tx.category] || 0) + 1;
    });
    return counts;
  }

  const db = await getDB();
  const txs = await db.getAll('transactions');
  txs.forEach(tx => {
    if (keySet && !keySet.has(tx.category)) return;
    counts[tx.category] = (counts[tx.category] || 0) + 1;
  });
  return counts;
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
    amount: parseFloat(tx.amount),
    category: tx.category,
    note: tx.note || '',
    date: tx.date,
    createdAt: tx.createdAt || Date.now()
  };
}

function isValidTransactionInput(tx) {
  return Boolean(tx) &&
    Number.isFinite(tx.amount) && tx.amount > 0 &&
    Boolean(tx.category) &&
    isValidDateString(tx.date);
}

// 导入去重指纹：同一文件二次导入或日期区间重叠的账单不应静默翻倍入账。
function transactionFingerprint(tx) {
  const amount = Number.isFinite(tx.amount) ? tx.amount.toFixed(2) : String(tx.amount);
  return `${tx.date}|${amount}|${tx.category}|${tx.note || ''}`;
}

async function addTransaction(tx) {
  const transactionInput = normalizeTransactionInput(tx);
  if (!isValidTransactionInput(transactionInput)) {
    throw new Error('账单数据无效，请检查金额与日期');
  }

  const ledger = await getLedgerData();
  if (ledger) {
    return saveLedgerMutation((nextLedger) => {
      const id = nextLedger.nextTransactionId;
      nextLedger.nextTransactionId += 1;
      const transaction = { id, ...transactionInput };
      nextLedger.transactions.push(transaction);
      return clone(transaction);
    });
  }

  const db = await getDB();
  const id = await db.add('transactions', transactionInput);
  return { id, ...transactionInput };
}

async function addTransactions(transactions) {
  const transactionInputs = (Array.isArray(transactions) ? transactions : [])
    .map(normalizeTransactionInput)
    .filter(isValidTransactionInput);

  if (transactionInputs.length === 0) return [];

  const ledger = await getLedgerData();
  if (ledger) {
    // 先用当前缓存做一次预筛：整批都是重复行时直接返回，
    // 避免「二次导入同一文件」还触发一次全量账本重写。
    const preSeen = new Set(ledger.transactions.map(transactionFingerprint));
    const freshInputs = transactionInputs.filter(tx => {
      const fingerprint = transactionFingerprint(tx);
      if (preSeen.has(fingerprint)) return false;
      preSeen.add(fingerprint);
      return true;
    });
    if (freshInputs.length === 0) {
      const nothingSaved = [];
      nothingSaved.skippedCount = transactionInputs.length;
      return nothingSaved;
    }

    return saveLedgerMutation((nextLedger) => {
      // 与存量交易做指纹比对（同批次内部也互相去重），跳过重复导入的行。
      const seen = new Set(nextLedger.transactions.map(transactionFingerprint));
      const saved = [];
      transactionInputs.forEach((tx) => {
        const fingerprint = transactionFingerprint(tx);
        if (seen.has(fingerprint)) return;
        seen.add(fingerprint);
        const transaction = { id: nextLedger.nextTransactionId, ...tx };
        nextLedger.nextTransactionId += 1;
        nextLedger.transactions.push(transaction);
        saved.push(clone(transaction));
      });
      nextLedger.nextTransactionId = maxTransactionId(nextLedger.transactions) + 1;
      // 附带被跳过的重复条数，供导入提示「N 条已存在被跳过」。
      saved.skippedCount = transactionInputs.length - saved.length;
      return saved;
    });
  }

  const db = await getDB();
  const existing = await db.getAll('transactions');
  const seen = new Set(existing.map(transactionFingerprint));
  const tx = db.transaction('transactions', 'readwrite');
  const saved = [];
  for (const transactionInput of transactionInputs) {
    const fingerprint = transactionFingerprint(transactionInput);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    const id = await tx.store.add(transactionInput);
    saved.push({ id, ...transactionInput });
  }
  await tx.done;
  saved.skippedCount = transactionInputs.length - saved.length;
  return saved;
}

// 通用导入原子写：分类的新建/恢复与交易追加合并为同一次账本写入
// （浏览器兜底路径下同属一个 IndexedDB 事务），避免「分类已入库但
// 交易写盘失败」留下无人引用的孤儿分类。
async function applyImportBatch({ categories = [], transactions = [] } = {}) {
  const categoryRecords = (Array.isArray(categories) ? categories : [])
    .filter(category => category && typeof category === 'object' && category.key)
    .map(category => ({ ...category, updatedAt: category.updatedAt || Date.now() }));
  const transactionInputs = (Array.isArray(transactions) ? transactions : [])
    .map(normalizeTransactionInput)
    .filter(isValidTransactionInput);

  const ledger = await getLedgerData();
  if (ledger) {
    return saveLedgerMutation((nextLedger) => {
      if (categoryRecords.length > 0) {
        const byKey = new Map(nextLedger.categories.map(category => [category.key, category]));
        categoryRecords.forEach(category => byKey.set(category.key, category));
        nextLedger.categories = Array.from(byKey.values());
      }
      const seen = new Set(nextLedger.transactions.map(transactionFingerprint));
      const saved = [];
      transactionInputs.forEach((tx) => {
        const fingerprint = transactionFingerprint(tx);
        if (seen.has(fingerprint)) return;
        seen.add(fingerprint);
        const transaction = { id: nextLedger.nextTransactionId, ...tx };
        nextLedger.nextTransactionId += 1;
        nextLedger.transactions.push(transaction);
        saved.push(clone(transaction));
      });
      nextLedger.nextTransactionId = maxTransactionId(nextLedger.transactions) + 1;
      saved.skippedCount = transactionInputs.length - saved.length;
      return saved;
    });
  }

  const db = await getDB();
  const tx = db.transaction(['transactions', 'categories'], 'readwrite');
  const categoryStore = tx.objectStore('categories');
  categoryRecords.forEach(category => categoryStore.put(category));
  const transactionStore = tx.objectStore('transactions');
  const seen = new Set((await transactionStore.getAll()).map(transactionFingerprint));
  const saved = [];
  for (const transactionInput of transactionInputs) {
    const fingerprint = transactionFingerprint(transactionInput);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    const id = await transactionStore.add(transactionInput);
    saved.push({ id, ...transactionInput });
  }
  await tx.done;
  saved.skippedCount = transactionInputs.length - saved.length;
  return saved;
}

async function deleteTransaction(id) {
  const parsedId = parseInt(id, 10);
  const ledger = await getLedgerData();
  if (ledger) {
    return saveLedgerMutation((nextLedger) => {
      const before = nextLedger.transactions.length;
      nextLedger.transactions = nextLedger.transactions.filter(tx => parseInt(tx.id, 10) !== parsedId);
      // 对不存在的 id 返回 false，让调用方能区分「真的删了」与「没有这条记录」。
      return nextLedger.transactions.length !== before;
    });
  }

  const db = await getDB();
  const existing = await db.get('transactions', parsedId);
  if (!existing) return false;
  await db.delete('transactions', parsedId);
  return true;
}

async function clearTransactions() {
  const ledger = await getLedgerData();
  if (ledger) {
    return saveLedgerMutation((nextLedger) => {
      nextLedger.transactions = [];
      nextLedger.nextTransactionId = 1;
      return true;
    });
  }

  const db = await getDB();
  await db.clear('transactions');
  return true;
}

async function getTransactionById(id) {
  const parsedId = parseInt(id, 10);
  const ledger = await getLedgerData();
  if (ledger) {
    const tx = ledger.transactions.find(item => parseInt(item.id, 10) === parsedId);
    return clone(tx);
  }

  const db = await getDB();
  return db.get('transactions', parsedId);
}

async function updateTransaction(id, updatedData) {
  const parsedId = parseInt(id, 10);
  const ledger = await getLedgerData();
  if (ledger) {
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
      if (!isValidTransactionInput(next)) throw new Error('账单数据无效，请检查金额与日期');
      nextLedger.transactions[index] = next;
      return clone(next);
    });
  }

  const db = await getDB();
  const tx = await db.get('transactions', parsedId);
  if (!tx) throw new Error('Transaction not found');
  const newTx = {
    ...tx,
    amount: parseFloat(updatedData.amount),
    category: updatedData.category,
    note: updatedData.note || '',
    date: updatedData.date
  };
  if (!isValidTransactionInput(newTx)) throw new Error('账单数据无效，请检查金额与日期');
  await db.put('transactions', newTx);
  return newTx;
}

function sortTransactions(txs) {
  return txs.sort((a, b) => {
    if (a.date !== b.date) {
      return b.date.localeCompare(a.date);
    }
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

async function getTransactionsByDateRange(startDate, endDate) {
  const ledger = await getLedgerData();
  if (ledger) {
    const cacheKey = `${startDate}|${endDate}`;
    let cached = rangeCache.get(cacheKey);
    if (!cached) {
      cached = sortTransactions(
        ledger.transactions
          .filter(tx => tx.date >= startDate && tx.date <= endDate)
          .map(tx => ({ ...tx }))
      );
      if (rangeCache.size > 36) rangeCache.clear();
      rangeCache.set(cacheKey, cached);
    }
    // 交易对象都是扁平结构，浅拷贝即等价于深拷贝；返回副本避免调用方排序/改写污染缓存。
    return cached.map(tx => ({ ...tx }));
  }

  const db = await getDB();
  const txs = await db.getAllFromIndex('transactions', 'date', IDBKeyRange.bound(startDate, endDate));
  return sortTransactions(txs);
}

async function getTransactionsByMonth(year, month) {
  const formattedMonth = String(month).padStart(2, '0');
  const startDate = `${year}-${formattedMonth}-01`;
  const lastDay = new Date(year, month, 0).getDate();
  const endDate = `${year}-${formattedMonth}-${String(lastDay).padStart(2, '0')}`;
  return getTransactionsByDateRange(startDate, endDate);
}

async function getMonthlyStats(year, month) {
  const formattedMonth = String(month).padStart(2, '0');
  const startDate = `${year}-${formattedMonth}-01`;
  const lastDay = new Date(year, month, 0).getDate();
  const endDate = `${year}-${formattedMonth}-${String(lastDay).padStart(2, '0')}`;

  const transactions = await getTransactionsByDateRange(startDate, endDate);
  const budgetConfig = await getBudgetConfig();

  let totalSpent = 0;
  const categorySpent = {};

  Object.keys(budgetConfig.categoryBudgets || {}).forEach(key => {
    categorySpent[key] = 0;
  });

  transactions.forEach(tx => {
    totalSpent += tx.amount;
    if (categorySpent[tx.category] === undefined) {
      categorySpent[tx.category] = 0;
    }
    categorySpent[tx.category] += tx.amount;
  });

  const totalBudget = budgetConfig.monthlyIncome - budgetConfig.savingsTarget;
  // 分类维度同样收敛到分位，保证"各分类之和"与"总支出"显示口径一致。
  const roundedCategorySpent = {};
  Object.keys(categorySpent).forEach(key => {
    roundedCategorySpent[key] = parseFloat(categorySpent[key].toFixed(2));
  });

  return {
    year,
    month: formattedMonth,
    totalSpent: parseFloat(totalSpent.toFixed(2)),
    totalBudget: parseFloat(totalBudget.toFixed(2)),
    remainingBudget: parseFloat((totalBudget - totalSpent).toFixed(2)),
    progressPercent: totalBudget > 0 ? parseFloat(((totalSpent / totalBudget) * 100).toFixed(1)) : 0,
    categoryBudgets: budgetConfig.categoryBudgets,
    categorySpent: roundedCategorySpent,
    transactions
  };
}

async function getStorageInfo() {
  if (hasDesktopLedger() && window.coinflowLedger.getPath) {
    return window.coinflowLedger.getPath();
  }
  return { storage: 'indexeddb', dbName: DB_NAME, dbVersion: DB_VERSION };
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
  getTransactionsByDateRange,
  getTransactionsByMonth,
  getMonthlyStats,
  getStorageInfo
};
