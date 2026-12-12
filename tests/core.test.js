const test = require('node:test');
const assert = require('node:assert/strict');

const LedgerCore = require('../js/ledger-core.js');
const NoteMemory = require('../js/note-memory.js');

test('LedgerCore: normalizeLedger sanitizes dirty records and calculates nextTransactionId', () => {
  const normalized = LedgerCore.normalizeLedger({
    transactions: [
      { id: 10, amount: '25.5', date: '2026-05-01', category: 'food', note: '午饭' },
      { id: 3, amount: 'not-a-number', date: null, category: undefined, note: null },
      null
    ],
    nextTransactionId: 2
  });

  assert.equal(normalized.transactions.length, 2);
  assert.equal(normalized.transactions[0].amount, 25.5);
  assert.equal(normalized.transactions[1].amount, 0);
  assert.equal(normalized.transactions[1].date, '');
  assert.equal(normalized.nextTransactionId, 11);
});

test('LedgerCore: isValidDateString rejects impossible calendar dates', () => {
  assert.equal(LedgerCore.isValidDateString('2026-02-28'), true);
  assert.equal(LedgerCore.isValidDateString('2026-02-29'), false);
  assert.equal(LedgerCore.isValidDateString('2024-02-29'), true);
  assert.equal(LedgerCore.isValidDateString('2026-13-01'), false);
  assert.equal(LedgerCore.isValidDateString('2026-5-1'), false);
});

test('LedgerCore: transactionFingerprint deduplicates matching records accurately', () => {
  const fp1 = LedgerCore.transactionFingerprint({
    date: '2026-05-02',
    amount: 18,
    category: 'drinks',
    note: '霸王茶姬'
  });
  const fp2 = LedgerCore.transactionFingerprint({
    date: '2026-05-02',
    amount: 18.0,
    category: 'drinks',
    note: '霸王茶姬'
  });
  const fp3 = LedgerCore.transactionFingerprint({
    date: '2026-05-02',
    amount: 18.5,
    category: 'drinks',
    note: '霸王茶姬'
  });

  assert.equal(fp1, fp2);
  assert.notEqual(fp1, fp3);
});

test('LedgerCore: computeMonthlyStats rounds category and total figures cleanly', () => {
  const stats = LedgerCore.computeMonthlyStats(
    [
      { amount: 0.1, category: 'food' },
      { amount: 0.2, category: 'food' },
      { amount: 15.5, category: 'drinks' }
    ],
    { monthlyIncome: 2000, savingsTarget: 500, categoryBudgets: { food: 600, drinks: 200 } },
    2026,
    5
  );

  assert.equal(stats.totalBudget, 1500);
  assert.equal(stats.totalSpent, 15.8);
  assert.equal(stats.remainingBudget, 1484.2);
  assert.equal(stats.categorySpent.food, 0.3);
  assert.equal(stats.categorySpent.drinks, 15.5);
});

test('LedgerCore: pickLatestImportedMonth picks newest YYYY-MM', () => {
  const picked = LedgerCore.pickLatestImportedMonth([
    { date: '2026-02-15' },
    { date: '2026-04-03' },
    { date: '2026-03-28' }
  ]);
  assert.deepEqual(picked, { year: 2026, month: 4 });
  assert.equal(LedgerCore.pickLatestImportedMonth([]), null);
});

test('NoteMemory: ranks recently frequent notes above older or default notes', () => {
  const nowMs = Date.parse('2026-05-10T12:00:00Z');
  const txs = [
    // 2 个月前打过 2 次「老店奶茶」
    { category: 'drinks', note: '老店奶茶', date: '2026-03-01' },
    { category: 'drinks', note: '老店奶茶', date: '2026-03-02' },
    // 近两天打过 2 次「伯牙绝弦」
    { category: 'drinks', note: '伯牙绝弦', date: '2026-05-09' },
    { category: 'drinks', note: '伯牙绝弦', date: '2026-05-10' },
    // 近一天打过 1 次「冰美式」
    { category: 'drinks', note: '冰美式', date: '2026-05-10' },
    // 其他分类不应混入 drinks
    { category: 'food', note: '猪脚饭', date: '2026-05-10' }
  ];

  const suggestions = NoteMemory.getCategorySuggestions(txs, 'drinks', { nowMs, limit: 6 });
  assert.equal(suggestions[0].text, '伯牙绝弦');
  assert.equal(suggestions[0].source, 'memory');
  assert.equal(suggestions[0].recentCount, 2);
  assert.equal(suggestions[1].text, '冰美式');
  assert.equal(suggestions[2].text, '老店奶茶');
  assert.ok(!suggestions.some(item => item.text === '猪脚饭'));
  // 不足 6 条时用默认词补齐
  assert.equal(suggestions.length, 6);
  assert.equal(suggestions[3].source, 'default');
});

test('NoteMemory: filters by query with prefix priority and deduplicates case-insensitively', () => {
  const nowMs = Date.parse('2026-05-10T12:00:00Z');
  const txs = [
    { category: 'drinks', note: 'CoCo 珍珠奶茶', date: '2026-05-09' },
    { category: 'drinks', note: 'coco 珍珠奶茶', date: '2026-05-10' },
    { category: 'drinks', note: '一点点奶茶', date: '2026-05-10' }
  ];

  const filtered = NoteMemory.getCategorySuggestions(txs, 'drinks', { nowMs, query: 'coco' });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].text, 'coco 珍珠奶茶');
  assert.equal(filtered[0].count, 2);
});

test('NoteMemory: supports custom adding, deleting, hiding defaults, and re-adding notes', () => {
  const nowMs = Date.parse('2026-05-10T12:00:00Z');
  const txs = [
    { category: 'drinks', note: '霸王茶姬伯牙绝弦', date: '2026-05-10' },
    { category: 'drinks', note: '霸王茶姬伯牙绝弦', date: '2026-05-09' }
  ];

  // Add custom note -> floats to top with source='custom'
  let prefs = NoteMemory.addCustomNotePref({}, 'drinks', '瑞幸生椰拿铁');
  let list = NoteMemory.getCategorySuggestions(txs, 'drinks', { nowMs, notePrefs: prefs, limit: 8 });
  assert.equal(list[0].text, '瑞幸生椰拿铁');
  assert.equal(list[0].source, 'custom');
  assert.equal(list[1].text, '霸王茶姬伯牙绝弦');
  assert.equal(list[1].source, 'memory');

  // Remove a default note and a learned note -> both vanish
  prefs = NoteMemory.removeNotePref(prefs, 'drinks', '蜜雪冰城');
  prefs = NoteMemory.removeNotePref(prefs, 'drinks', '霸王茶姬伯牙绝弦');
  list = NoteMemory.getCategorySuggestions(txs, 'drinks', { nowMs, notePrefs: prefs, limit: 10 });
  assert.ok(!list.some(i => i.text === '蜜雪冰城'));
  assert.ok(!list.some(i => i.text === '霸王茶姬伯牙绝弦'));

  // Re-adding a previously removed note restores it as custom
  prefs = NoteMemory.addCustomNotePref(prefs, 'drinks', '霸王茶姬伯牙绝弦');
  list = NoteMemory.getCategorySuggestions(txs, 'drinks', { nowMs, notePrefs: prefs, limit: 10 });
  assert.equal(list[0].text, '霸王茶姬伯牙绝弦');
  assert.equal(list[0].source, 'custom');
  assert.equal(list[0].count, 2);
});

test('LedgerCore: normalizeLedger sanitizes notePrefs cleanly', () => {
  const normalized = LedgerCore.normalizeLedger({
    notePrefs: {
      drinks: { pinned: ['  生椰拿铁  ', ''], hidden: ['蜜雪冰城'] },
      empty: { pinned: [], hidden: [] }
    }
  });
  assert.deepEqual(normalized.notePrefs, {
    drinks: { pinned: ['生椰拿铁'], hidden: ['蜜雪冰城'] }
  });
});

