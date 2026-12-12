// CoinFlow 智能备注记忆引擎（支持高频自动记忆 + 用户自定义增删置顶词条，纯逻辑可单测）
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.CoinFlowNoteMemory = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const DEFAULT_SHORTCUTS = {
    food: ['正餐', '外卖', '饭堂', '麦当劳', '麻辣香锅'],
    drinks: ['一点点', '霸王茶姬', '瑞幸咖啡', '蜜雪冰城', '零食'],
    shopping: ['拼多多', '淘宝', '京东', '日用品', '买衣服'],
    housing: ['电费', '水费', '网费', '宿舍杂物'],
    entertainment: ['电影', '网易云', '游戏充值', '看展'],
    transport: ['公交车', '地铁', '共享单车', '打车'],
    social: ['聚餐', '请客', '生日礼物', '聚会'],
    study: ['买书', '文具', '打印资料', '考证网课']
  };

  function normalizeText(value) {
    return String(value || '').trim().slice(0, 40);
  }

  function normalizeKey(value) {
    return normalizeText(value).toLowerCase();
  }

  function parseDayTimestamp(dateStr, createdAt) {
    if (typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      const parsed = Date.parse(`${dateStr}T12:00:00Z`);
      if (Number.isFinite(parsed)) return parsed;
    }
    const ts = Number(createdAt);
    return Number.isFinite(ts) && ts > 0 ? ts : 0;
  }

  function getCategoryPrefs(notePrefs, categoryKey) {
    const entry = notePrefs && categoryKey && notePrefs[categoryKey];
    return {
      pinned: Array.isArray(entry && entry.pinned) ? entry.pinned.map(normalizeText).filter(Boolean) : [],
      hidden: Array.isArray(entry && entry.hidden) ? entry.hidden.map(normalizeText).filter(Boolean) : []
    };
  }

  /**
   * 纯函数：向指定分类添加自定义常用备注词（自动去重并解除隐藏）。
   */
  function addCustomNotePref(notePrefs, categoryKey, rawText) {
    const text = normalizeText(rawText);
    if (!categoryKey || !text) return notePrefs || {};
    const norm = text.toLowerCase();
    const next = { ...(notePrefs || {}) };
    const current = getCategoryPrefs(next, categoryKey);
    const nextPinned = [text].concat(current.pinned.filter(item => item.toLowerCase() !== norm)).slice(0, 40);
    const nextHidden = current.hidden.filter(item => item.toLowerCase() !== norm);
    next[categoryKey] = { pinned: nextPinned, hidden: nextHidden };
    return next;
  }

  /**
   * 纯函数：从指定分类移除/隐藏某条备注词（无论是自定义词、自动记忆词还是默认词）。
   */
  function removeNotePref(notePrefs, categoryKey, rawText) {
    const text = normalizeText(rawText);
    if (!categoryKey || !text) return notePrefs || {};
    const norm = text.toLowerCase();
    const next = { ...(notePrefs || {}) };
    const current = getCategoryPrefs(next, categoryKey);
    const nextPinned = current.pinned.filter(item => item.toLowerCase() !== norm);
    const nextHidden = current.hidden.some(item => item.toLowerCase() === norm)
      ? current.hidden
      : [text].concat(current.hidden).slice(0, 80);
    next[categoryKey] = { pinned: nextPinned, hidden: nextHidden };
    return next;
  }

  /**
   * 统计某个分类下的高频 + 近期常用备注。
   * 权重公式：每条记录贡献 1 + 3 * exp(-daysAgo / 7)，
   * 近两天频繁输入的词会立刻浮到最前，兼顾历史高频与近期习惯。
   */
  function buildMemoryRanking(transactions, categoryKey, options = {}) {
    const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
    const excludeNames = new Set(
      (options.excludeNames || [])
        .map(normalizeKey)
        .filter(Boolean)
    );
    const map = new Map();

    (Array.isArray(transactions) ? transactions : []).forEach((tx) => {
      if (!tx || typeof tx !== 'object') return;
      if (categoryKey && tx.category !== categoryKey) return;
      const note = normalizeText(tx.note);
      if (!note) return;
      const norm = note.toLowerCase();
      if (excludeNames.has(norm)) return;

      const ts = parseDayTimestamp(tx.date, tx.createdAt);
      const daysAgo = ts > 0 ? Math.max(0, (nowMs - ts) / 86400000) : 30;
      const recencyBoost = 3 * Math.exp(-daysAgo / 7);
      const weight = 1 + recencyBoost;

      const existing = map.get(norm);
      if (existing) {
        existing.count += 1;
        existing.score += weight;
        if (ts >= existing.lastUsedAt) {
          existing.lastUsedAt = ts;
          existing.text = note;
        }
        if (daysAgo <= 7) {
          existing.recentCount += 1;
        }
      } else {
        map.set(norm, {
          text: note,
          norm,
          count: 1,
          recentCount: daysAgo <= 7 ? 1 : 0,
          score: weight,
          lastUsedAt: ts,
          source: 'memory'
        });
      }
    });

    return Array.from(map.values()).sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.001) return b.score - a.score;
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
      return b.count - a.count;
    });
  }

  /**
   * 获取指定分类的智能快捷标签：
   * 1) 用户自定义置顶词（pinned）优先保留（并叠加历史使用频次）
   * 2) 自动高频/近期记忆词（memory）按衰减分值排序
   * 3) 默认快捷词（default）补齐
   * 所有被用户删减过的词（hidden）一律过滤不弹射。
   */
  function getCategorySuggestions(transactions, categoryKey, options = {}) {
    const limit = Number.isFinite(options.limit) ? options.limit : 10;
    const query = normalizeKey(options.query);
    const prefs = getCategoryPrefs(options.notePrefs, categoryKey);
    const hiddenSet = new Set(prefs.hidden.map(normalizeKey));
    const defaults = Array.isArray(options.defaults)
      ? options.defaults
      : (DEFAULT_SHORTCUTS[categoryKey] || []);

    const rankedMemory = buildMemoryRanking(transactions, categoryKey, options);
    const memoryByNorm = new Map(rankedMemory.map(item => [item.norm, item]));
    const seen = new Set();
    const combined = [];

    // 1. 用户自定义常驻词条
    prefs.pinned.forEach((text) => {
      const norm = text.toLowerCase();
      if (!text || seen.has(norm) || hiddenSet.has(norm)) return;
      seen.add(norm);
      const mem = memoryByNorm.get(norm);
      combined.push({
        text,
        norm,
        count: mem ? mem.count : 0,
        recentCount: mem ? mem.recentCount : 0,
        score: mem ? mem.score + 20 : 20,
        lastUsedAt: mem ? mem.lastUsedAt : 0,
        source: 'custom'
      });
    });

    // 2. 自动记忆高频词条
    rankedMemory.forEach((item) => {
      if (seen.has(item.norm) || hiddenSet.has(item.norm)) return;
      seen.add(item.norm);
      combined.push(item);
    });

    // 3. 分类默认词条
    defaults.forEach((text) => {
      const clean = normalizeText(text);
      const norm = clean.toLowerCase();
      if (!clean || seen.has(norm) || hiddenSet.has(norm)) return;
      seen.add(norm);
      combined.push({
        text: clean,
        norm,
        count: 0,
        recentCount: 0,
        score: 0,
        lastUsedAt: 0,
        source: 'default'
      });
    });

    let filtered = combined;
    if (query) {
      const rankSource = (s) => (s === 'custom' ? 2 : s === 'memory' ? 1 : 0);
      filtered = combined
        .filter(item => item.norm.includes(query))
        .sort((a, b) => {
          const aPrefix = a.norm.startsWith(query) ? 1 : 0;
          const bPrefix = b.norm.startsWith(query) ? 1 : 0;
          if (aPrefix !== bPrefix) return bPrefix - aPrefix;
          if (Math.abs(b.score - a.score) > 0.001) return b.score - a.score;
          return rankSource(b.source) - rankSource(a.source);
        });
    }

    return filtered.slice(0, limit);
  }

  return {
    DEFAULT_SHORTCUTS,
    getCategoryPrefs,
    addCustomNotePref,
    removeNotePref,
    buildMemoryRanking,
    getCategorySuggestions
  };
});
