// CoinFlow Excel 与 CSV 导入导出模块
// 深度适配凌苍原有的 "2026年账单 .xlsx" 格式与支付宝 CSV 格式

// 凌苍账单的列索引定义 (0-indexed) - 对应原有的导入格式
const EXCEL_MAPPING = {
  dateCol: 8, // I列: 日期(日)
  categories: [
    { key: 'food', name: '饮食', noteCol: 9, amountCol: 10 },        // J列备注, K列金额
    { key: 'housing', name: '宿舍生活', noteCol: 11, amountCol: 12 }, // L列备注, M列金额
    { key: 'drinks', name: '奶茶零食', noteCol: 13, amountCol: 14 }, // N列备注, O列金额
    { key: 'transport', name: '交通', noteCol: 15, amountCol: 16 },  // P列备注, Q列金额
    { key: 'entertainment', name: '娱乐', noteCol: -1, amountCol: 17 }, // R列直接是金额，无备注
    { key: 'shopping', name: '网购', noteCol: 18, amountCol: 19 }    // S列备注, T列金额
  ]
};

// SheetJS 社区版写出 xlsx 时会忽略 cell.s（字体/填充/边框为 Pro 特性），
// 这里不保留无效的样式定义；cell.z 数字格式在 CE 中有效，导出时仍使用。

const MIN_IMPORT_YEAR = 2000; // 低于该年份的解析结果视为非法日期（如把日号数字误当 Excel 序列号得到的 1900 年）
const MAX_IMPORT_YEAR = 2100;
const MAX_NOTE_LENGTH = 40; // 与录入表单 maxlength 一致 (index.html)
const SKIP_STATUS_KEYWORDS = ['交易关闭', '退款成功', '退款中', '已全额退款', '已退款', '对方已退还'];
// 导入文件大小上限：readAsArrayBuffer + XLSX.read 会把整个文件载入内存，超大文件会 OOM/卡死窗口。
const MAX_IMPORT_FILE_BYTES = 30 * 1024 * 1024;

// SheetJS 历史版本存在经 __proto__ 写入污染 Object.prototype 的 CVE（GHSA-5pgg-2g8v-p4x9）。
// vendor 已升级修复版，这里再做一层兜底：解析不受信文件后，内建原型不应出现可枚举键；
// 发现即删除，防止恶意文件静默篡改渲染进程内所有对象的行为。
function purgePrototypePollution() {
  [Object.prototype, Array.prototype, Function.prototype].forEach(proto => {
    Object.keys(proto).forEach(key => {
      try {
        delete proto[key];
        console.warn(`[Excel] Removed polluted prototype key: ${key}`);
      } catch (_error) {}
    });
  });
}

const GENERIC_IMPORT_HEADERS = {
  date: ['日期', '消费日期', '交易时间', '记账日期', '时间'],
  category: ['分类', '类别', '消费分类', '消费类别', '分类明细', '交易分类', '账单分类'],
  amount: ['金额', '金额(元)', '消费金额', '消费金额(元)', '支出金额', '实付金额'],
  note: ['备注', '说明', '商品说明', '商品', '交易对方', '商户', '账单明细', '明细', '用途'],
  type: ['收/支', '收支', '类型', '交易类型'],
  status: ['交易状态', '当前状态', '状态']
};

function normalizeHeader(value) {
  return String(value || '')
    .replace(/[\s\t\uFEFF]/g, '')
    .replace(/[（(].*?[）)]/g, match => match.includes('元') ? '(元)' : '')
    .toLowerCase();
}

function findColumn(headers, aliases) {
  const normalizedHeaders = headers.map(normalizeHeader);
  for (const alias of aliases) {
    const normalizedAlias = normalizeHeader(alias);
    const exactIndex = normalizedHeaders.indexOf(normalizedAlias);
    if (exactIndex !== -1) return exactIndex;
  }
  return -1;
}

function findGenericHeaderRow(rows) {
  const maxScanRows = Math.min(rows.length, 30);
  for (let i = 0; i < maxScanRows; i += 1) {
    const row = rows[i] || [];
    const indices = {
      date: findColumn(row, GENERIC_IMPORT_HEADERS.date),
      category: findColumn(row, GENERIC_IMPORT_HEADERS.category),
      amount: findColumn(row, GENERIC_IMPORT_HEADERS.amount),
      note: findColumn(row, GENERIC_IMPORT_HEADERS.note),
      type: findColumn(row, GENERIC_IMPORT_HEADERS.type),
      status: findColumn(row, GENERIC_IMPORT_HEADERS.status)
    };
    if (indices.date !== -1 && indices.category !== -1 && indices.amount !== -1) {
      return { index: i, indices };
    }
  }
  return null;
}

function parseAmountValue(value) {
  if (typeof value === 'number') return Math.abs(value);
  const text = String(value || '')
    .replace(/[￥¥,\s]/g, '')
    .replace(/[()（）]/g, '-')
    .trim();
  const match = text.match(/-?\d+(?:\.\d+)?/);
  if (!match) return NaN;
  return Math.abs(parseFloat(match[0]));
}

function formatDateParts(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function isPlausibleDateParts(year, month, day) {
  if (year < MIN_IMPORT_YEAR || year > MAX_IMPORT_YEAR || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() + 1 === month && date.getDate() === day;
}

function parseDateValue(value, XLSX) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    if (!isPlausibleDateParts(value.getFullYear(), value.getMonth() + 1, value.getDate())) return '';
    return formatDateParts(value.getFullYear(), value.getMonth() + 1, value.getDate());
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    // 数字一律按 Excel 序列号纪元 (1899-12-30) 解释；日号(1~31)会落在 1900 年被年份下限挡掉
    let parsed = null;
    if (XLSX && XLSX.SSF && typeof XLSX.SSF.parse_date_code === 'function') {
      parsed = XLSX.SSF.parse_date_code(value);
    } else if (value >= 1) {
      const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
      parsed = { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
    }
    if (parsed && isPlausibleDateParts(parsed.y, parsed.m, parsed.d)) {
      return formatDateParts(parsed.y, parsed.m, parsed.d);
    }
    return '';
  }

  const text = String(value || '').trim();
  const normalized = text
    .split(/\s+/)[0]
    .replace(/[年月./]/g, '-')
    .replace(/[日号]/g, '');

  let year;
  let month;
  let day;
  const yearFirst = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (yearFirst) {
    year = parseInt(yearFirst[1], 10);
    month = parseInt(yearFirst[2], 10);
    day = parseInt(yearFirst[3], 10);
  } else {
    // 年份在后的写法只在能明确区分月/日时接受，避免 05/06/2026 这类歧义被误读
    const yearLast = normalized.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
    if (!yearLast) return '';
    const first = parseInt(yearLast[1], 10);
    const second = parseInt(yearLast[2], 10);
    if (first > 12 && second <= 12) {
      day = first;
      month = second;
    } else if (second > 12 && first <= 12) {
      month = first;
      day = second;
    } else {
      return '';
    }
    year = parseInt(yearLast[3], 10);
  }

  if (!isPlausibleDateParts(year, month, day)) return '';
  return formatDateParts(year, month, day);
}

// 收支列存在时采用白名单：只放行明确的「支出」流水；
// 「收入」「不计收支」「中性交易」以及空值都不是消费记录，一律跳过。
function shouldSkipByTypeOrStatus(row, indices) {
  const hasTypeColumn = indices.type !== -1;
  const type = hasTypeColumn ? String(row[indices.type] || '').trim() : '';
  const status = indices.status !== -1 ? String(row[indices.status] || '').trim() : '';
  if (hasTypeColumn && !type.includes('支出')) return true;
  if (status && SKIP_STATUS_KEYWORDS.some(keyword => status.includes(keyword))) return true;
  return false;
}

async function saveImportedTransactions(rawTransactions, invalidRowCount = 0) {
  const categoryNames = rawTransactions.map(tx => tx.categoryName);
  // 先做纯内存的分类规划，分类变更与交易追加合并为一次账本写入：
  // 写盘失败时两边都不会落库，不会留下无人引用的孤儿分类。
  await window.CoinFlowCategories.init();
  const plan = window.CoinFlowCategories.planCategoryMap(categoryNames);
  // 分类名解析失败时兜底到第一个可见分类，而不是硬编码 'shopping'
  // （内置分类可能已被删除，落到已删分类上的记录只在「全部」筛选下可见）。
  const fallbackEntry = window.CoinFlowCategories.getCategoryEntries()[0];
  const fallbackKey = fallbackEntry ? fallbackEntry[0] : '';
  const transactions = rawTransactions.map(tx => {
    const normalizedName = window.CoinFlowCategories.normalizeName(tx.categoryName);
    const categoryKey = plan.keysByName[normalizedName] || fallbackKey;
    return {
      amount: tx.amount,
      category: categoryKey,
      note: tx.note || normalizedName,
      date: tx.date
    };
  });
  const saved = await window.CoinFlowDB.applyImportBatch({
    categories: plan.restoredCategories.concat(plan.createdCategories),
    transactions
  });
  window.CoinFlowCategories.applyCategoryPlan(plan);

  return {
    successCount: saved.length,
    skippedCount: invalidRowCount + (saved.skippedCount || 0),
    createdCategories: plan.createdCategories,
    restoredCategories: plan.restoredCategories,
    savedTransactions: saved
  };
}

function extractGenericTransactionsFromRows(rows, XLSX) {
  const header = findGenericHeaderRow(rows);
  if (!header) return null;

  const transactions = [];
  let invalidCount = 0;
  for (let i = header.index + 1; i < rows.length; i += 1) {
    const row = rows[i] || [];
    // 日期与金额列都空的行是分隔/说明行，不算「无效数据行」。
    const looksLikeDataRow = String(row[header.indices.date] || '').trim() !== '' ||
      String(row[header.indices.amount] || '').trim() !== '';
    if (!looksLikeDataRow) continue;
    if (shouldSkipByTypeOrStatus(row, header.indices)) continue;

    const categoryName = window.CoinFlowCategories.normalizeName(row[header.indices.category]);
    const amount = parseAmountValue(row[header.indices.amount]);
    const date = parseDateValue(row[header.indices.date], XLSX);
    if (!categoryName || !date || !Number.isFinite(amount) || amount <= 0) {
      invalidCount += 1;
      continue;
    }

    const note = header.indices.note !== -1 ? String(row[header.indices.note] || '').trim().slice(0, MAX_NOTE_LENGTH) : '';
    transactions.push({ amount, categoryName, note, date });
  }

  transactions.invalidCount = invalidCount;
  return transactions;
}

function getReportCategoryEntries(stats) {
  return window.CoinFlowCategories.getStatsCategoryEntries(stats).filter(([key, cat]) => {
    const spent = stats.categorySpent[key] || 0;
    const budget = stats.categoryBudgets[key] || 0;
    return !cat.deleted || spent > 0 || budget > 0;
  });
}

// 凌苍月度 sheet 命名可能是「1月」「1」「2026年1月」「总结1月」：
// 先抓「数字+月」模式，再退化为纯数字表名；抓不到就不是月份表。
function parseLegacySheetMonth(sheetName) {
  const text = String(sheetName || '').trim();
  const monthMatch = text.match(/(\d{1,2})\s*月/);
  if (monthMatch) {
    const month = parseInt(monthMatch[1], 10);
    return month >= 1 && month <= 12 ? month : null;
  }
  const numeric = parseInt(text, 10);
  if (!Number.isNaN(numeric) && numeric >= 1 && numeric <= 12) return numeric;
  return null;
}

// 凌苍专用格式：I 列是日号(1~31)，J~T 列为各分类的 备注/金额 对。
function extractLegacySheetTransactions(sheet, XLSX, year, month) {
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const transactions = [];

  for (let r = 11; r <= range.e.r; r++) {
    const dateCellRef = XLSX.utils.encode_cell({ r, c: EXCEL_MAPPING.dateCol });
    const dateCell = sheet[dateCellRef];
    if (!dateCell || dateCell.v === undefined || dateCell.v === null) {
      continue;
    }

    const day = parseInt(dateCell.v, 10);
    // 真实日期回验：2026-02-31 这类不存在的日子直接拒掉，
    // 否则入库后任何月度区间都查不到它，成为账本里的幽灵记录。
    if (!isPlausibleDateParts(year, month, day)) {
      continue;
    }
    const dateStr = formatDateParts(year, month, day);

    EXCEL_MAPPING.categories.forEach(cat => {
      const amtCell = sheet[XLSX.utils.encode_cell({ r, c: cat.amountCol })];
      if (!amtCell || amtCell.v === undefined || amtCell.v === null) return;

      const amount = parseAmountValue(amtCell.v);
      if (!Number.isFinite(amount) || amount <= 0) return;

      let note = '';
      if (cat.noteCol !== -1) {
        const noteCell = sheet[XLSX.utils.encode_cell({ r, c: cat.noteCol })];
        if (noteCell && noteCell.v !== undefined && noteCell.v !== null) {
          note = String(noteCell.v).trim();
        }
      }

      transactions.push({
        amount,
        category: cat.key,
        note: (note || cat.name).slice(0, MAX_NOTE_LENGTH),
        date: dateStr
      });
    });
  }

  return transactions;
}

/**
 * 导入 Excel 账单主函数
 */
function importFromExcel(file, defaultYear) {
  return new Promise((resolve, reject) => {
    if (file && file.size > MAX_IMPORT_FILE_BYTES) {
      reject(new Error('文件过大（超过 30MB），请拆分后再导入'));
      return;
    }
    const reader = new FileReader();

    // 只认 19xx/20xx 的合理年份（避免 abc1234.xlsx 被当成 1234 年）；
    // 文件名没有年份时回退到真实当前年，而不是页面正在浏览的年份。
    const yearMatch = file.name.match(/(?:19|20)\d{2}/);
    const year = yearMatch
      ? parseInt(yearMatch[0], 10)
      : (Number.isInteger(defaultYear) ? defaultYear : new Date().getFullYear());

    reader.onload = async (e) => {
      try {
        const XLSX = await window.CoinFlowRuntime.ensureXlsx();
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });

        const legacyTransactions = [];
        const genericTransactions = [];
        let legacySheetsProcessed = 0;
        let genericSheetsProcessed = 0;
        let genericInvalidCount = 0;

        for (const sheetName of workbook.SheetNames) {
          const sheet = workbook.Sheets[sheetName];
          if (!sheet || !sheet['!ref']) continue;

          // 月份命名的 sheet 优先走凌苍专用解析；识别不到数据时再退回通用表头识别。
          // 两条路径并存而非互斥：任一 sheet 命中通用别名不再导致月份表被整体跳过。
          const month = parseLegacySheetMonth(sheetName);
          if (month !== null) {
            const extracted = extractLegacySheetTransactions(sheet, XLSX, year, month);
            if (extracted.length > 0) {
              legacySheetsProcessed += 1;
              legacyTransactions.push(...extracted);
              continue;
            }
          }

          const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
          const extracted = extractGenericTransactionsFromRows(rows, XLSX);
          if (extracted !== null) {
            genericSheetsProcessed += 1;
            genericInvalidCount += extracted.invalidCount || 0;
            genericTransactions.push(...extracted);
          }
        }

        purgePrototypePollution();

        // 合并凌苍格式与通用格式，通过一次原子写入落盘
        await window.CoinFlowCategories.init();
        const plan = genericTransactions.length > 0
          ? window.CoinFlowCategories.planCategoryMap(genericTransactions.map(tx => tx.categoryName))
          : { keysByName: {}, createdCategories: [], restoredCategories: [] };
        const fallbackEntry = window.CoinFlowCategories.getCategoryEntries()[0];
        const fallbackKey = fallbackEntry ? fallbackEntry[0] : '';

        const mappedGeneric = genericTransactions.map(tx => {
          const normalizedName = window.CoinFlowCategories.normalizeName(tx.categoryName);
          const categoryKey = plan.keysByName[normalizedName] || fallbackKey;
          return {
            amount: tx.amount,
            category: categoryKey,
            note: tx.note || normalizedName,
            date: tx.date
          };
        });

        const combinedTransactions = legacyTransactions.concat(mappedGeneric);
        const saved = combinedTransactions.length > 0 || plan.createdCategories.length > 0 || plan.restoredCategories.length > 0
          ? await window.CoinFlowDB.applyImportBatch({
            categories: plan.restoredCategories.concat(plan.createdCategories),
            transactions: combinedTransactions
          })
          : [];
        if (genericTransactions.length > 0) {
          window.CoinFlowCategories.applyCategoryPlan(plan);
        }

        resolve({
          successCount: saved.length,
          skippedCount: genericInvalidCount + (saved.skippedCount || 0),
          sheetsCount: legacySheetsProcessed + genericSheetsProcessed,
          importType: legacyTransactions.length > 0
            ? (genericTransactions.length > 0 ? 'mixed' : 'legacy-excel')
            : 'generic',
          createdCategoryCount: plan.createdCategories.length,
          createdCategories: plan.createdCategories,
          restoredCategoryCount: plan.restoredCategories.length,
          restoredCategories: plan.restoredCategories,
          savedTransactions: saved
        });
      } catch (err) {
        reject(err);
      }
    };

    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsArrayBuffer(file);
  });
}

/**
 * 智能解析 CSV 辅助函数
 */
// 逐字符状态机解析：引号内的逗号与换行都算作字段内容，"" 是字面量双引号。
function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  const pushRow = () => {
    row.push(cell);
    cell = '';
    // 完全空白的行不保留
    if (row.length === 1 && row[0].trim() === '') {
      row = [];
      return;
    }
    rows.push(row.map(value => value.replace(/^["\s\t\uFEFF]+|["\s\t]+$/g, '')));
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      pushRow();
    } else {
      cell += char;
    }
  }
  pushRow();
  return rows;
}

function decodeCSVBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  // UTF-16 BOM 优先：这类文件按 UTF-8 解码会全是 U+FFFD，走到 GBK 兜底也只会得到乱码
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    return new TextDecoder('utf-16be').decode(bytes);
  }
  const hasUtf8Bom = bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF;
  const utf8Text = new TextDecoder('utf-8').decode(bytes);
  const looksUtf8 = hasUtf8Bom || (
    (utf8Text.match(/\uFFFD/g) || []).length === 0 &&
    /交易时间|日期|分类|金额|CoinFlow/.test(utf8Text)
  );
  if (looksUtf8) return utf8Text;

  try {
    return new TextDecoder('gb18030').decode(bytes);
  } catch (_error) {
    return utf8Text;
  }
}

/**
 * 从支付宝 CSV 文件导入账单
 */
function importFromCSV(file) {
  return new Promise((resolve, reject) => {
    if (file && file.size > MAX_IMPORT_FILE_BYTES) {
      reject(new Error('文件过大（超过 30MB），请拆分后再导入'));
      return;
    }
    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const text = decodeCSVBuffer(e.target.result);
        const rows = parseCSV(text);

        // 支付宝账单的特征表头是「交易时间」+「收/支」，必须先于 generic 通道识别：
        // generic 的表头别名同样命中支付宝表头，但它只排除「收入」行——
        // 「不计收支」的账户互转会被当成支出入账，商户关键词分类映射也会失效。
        let headerIndex = -1;
        for (let i = 0; i < rows.length; i++) {
          if (rows[i].includes('交易时间') && rows[i].includes('收/支')) {
            headerIndex = i;
            break;
          }
        }

        if (headerIndex === -1) {
          const genericTransactions = extractGenericTransactionsFromRows(rows, null);
          if (genericTransactions !== null) {
            const saved = await saveImportedTransactions(genericTransactions, genericTransactions.invalidCount || 0);
            resolve({
              successCount: saved.successCount,
              skippedCount: saved.skippedCount,
              sheetsCount: 1,
              importType: 'generic',
              createdCategoryCount: saved.createdCategories.length,
              createdCategories: saved.createdCategories,
              restoredCategoryCount: saved.restoredCategories.length,
              restoredCategories: saved.restoredCategories,
              savedTransactions: saved.savedTransactions
            });
            return;
          }

          // 兼容缺少「收/支」列的旧式支付宝导出：退回宽松的表头探测。
          for (let i = 0; i < rows.length; i++) {
            if (rows[i].includes('交易时间') && (rows[i].includes('金额') || rows[i].includes('金额(元)'))) {
              headerIndex = i;
              break;
            }
          }

          if (headerIndex === -1) {
            reject(new Error('未找到支付宝 CSV 账单的有效表头'));
            return;
          }
        }
        
        const headers = rows[headerIndex];
        // 微信与支付宝的字段名不同（如 微信「当前状态」/「商品」 vs 支付宝「交易状态」/「商品说明」），统一走别名匹配
        const colIndices = {
          date: findColumn(headers, ['交易时间', '付款时间', '交易日期', '日期']),
          merchant: findColumn(headers, ['交易对方']),
          note: findColumn(headers, ['商品说明', '商品', '备注']),
          type: findColumn(headers, ['收/支', '收支']),
          amount: findColumn(headers, ['金额(元)', '金额', '交易金额']),
          status: findColumn(headers, ['交易状态', '当前状态', '状态'])
        };
        
        if (colIndices.date === -1 || colIndices.amount === -1) {
          reject(new Error('CSV 缺少必要的列 (交易时间 或 金额)'));
          return;
        }
        
        const allTransactions = [];
        const keywords = {
          food: ['美团', '饿了么', '外卖', '餐', '食', '麦当劳', '肯德基', '饭', '面', '粥', '菜', '饭堂'],
          transport: ['滴滴', '高德', '打车', '地铁', '公交', '出行', '铁路', '12306', '骑行', '单车'],
          drinks: ['茶', '咖啡', '蜜雪', '瑞幸', '星巴克', '奶茶', '零食', '果汁', 'coco', '甜品'],
          shopping: ['淘宝', '天猫', '京东', '拼多多', '闲鱼', '1688', '网购', '快递'],
          entertainment: ['游戏', '网易', '腾讯', '充值', '电影', '视频', '音乐', '爱奇艺', 'bilibili'],
          housing: ['电费', '水费', '网费', '话费', '日用', '超市', '便利店'],
          social: ['红包', '转账', '聚餐', '礼物', '请客'],
          study: ['书', '文具', '教育', '课程', '考试', '打印']
        };
        
        for (let i = headerIndex + 1; i < rows.length; i++) {
          const row = rows[i];
          if (row.length < headers.length) continue;
          
          // 与通用路径同一套白名单：收支列存在时仅放行「支出」，
          // 收入/不计收支/中性交易/空值与各类退款状态一律跳过。
          if (shouldSkipByTypeOrStatus(row, { type: colIndices.type, status: colIndices.status })) continue;

          const amount = parseAmountValue(row[colIndices.amount]);
          if (!Number.isFinite(amount) || amount <= 0) continue;
          
          const rawDate = row[colIndices.date];
          const date = parseDateValue(rawDate, null);
          if (!date) continue;
          
          const merchant = colIndices.merchant !== -1 ? row[colIndices.merchant] : '';
          const note = colIndices.note !== -1 ? row[colIndices.note] : '';
          
          const visibleEntries = window.CoinFlowCategories.getCategoryEntries();
          const fallbackCategory = visibleEntries.some(([k]) => k === 'shopping')
            ? 'shopping'
            : (visibleEntries[0] ? visibleEntries[0][0] : 'food');
          let matchedCategory = fallbackCategory;
          let found = false;
          const searchStr = (merchant + ' ' + note).toLowerCase();
          
          for (const [catKey, catKeywords] of Object.entries(keywords)) {
            if (!visibleEntries.some(([k]) => k === catKey)) continue;
            for (const kw of catKeywords) {
              if (searchStr.includes(kw.toLowerCase())) {
                matchedCategory = catKey;
                found = true;
                break;
              }
            }
            if (found) break;
          }
          
          allTransactions.push({
            amount: amount,
            category: matchedCategory,
            note: (note || merchant || window.CoinFlowCategories.getCategory(matchedCategory).name).slice(0, MAX_NOTE_LENGTH),
            date: date
          });
        }
        
        let saved = [];
        if (allTransactions.length > 0) {
          saved = await window.CoinFlowDB.addTransactions(allTransactions);
        }

        resolve({
          successCount: saved.length,
          skippedCount: allTransactions.length - saved.length,
          sheetsCount: 1,
          importType: 'alipay-csv',
          createdCategoryCount: 0,
          createdCategories: [],
          restoredCategoryCount: 0,
          restoredCategories: [],
          savedTransactions: saved
        });
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(new Error('CSV 读取失败'));
    reader.readAsArrayBuffer(file);
  });
}

function autoFitColumns(sheet) {
  if (!sheet || !sheet['!ref'] || !window.XLSX) return;

  const range = window.XLSX.utils.decode_range(sheet['!ref']);
  const widths = [];

  for (let c = range.s.c; c <= range.e.c; c++) {
    let maxChars = 8;
    for (let r = range.s.r; r <= range.e.r; r++) {
      const cellRef = window.XLSX.utils.encode_cell({ r, c });
      const cell = sheet[cellRef];
      if (!cell || cell.v === undefined || cell.v === null) continue;

      const value = String(cell.w || cell.v);
      const wideChars = (value.match(/[^\x00-\xff]/g) || []).length;
      const width = value.length + wideChars;
      maxChars = Math.max(maxChars, width);
    }
    widths[c] = { wch: Math.min(Math.max(maxChars + 2, 10), 36) };
  }

  sheet['!cols'] = widths;
}

function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@]/.test(text)) {
    text = `'${text}`;
  }
  if (text.includes(',') || text.includes('\n') || text.includes('"')) {
    text = `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * 导出 CSV 账单
 */
async function exportToCSV(year, month) {
  try {
    const stats = await window.CoinFlowDB.getMonthlyStats(year, month);
    const transactions = stats.transactions;
    const formattedMonth = String(month).padStart(2, '0');
    const title = `CoinFlow_${year}年${formattedMonth}月账单`;
    
    let csvContent = '\ufeff'; 
    csvContent += '序号,日期,分类,金额(元),备注\n';
    
    transactions.forEach((tx, idx) => {
      const catInfo = window.CoinFlowCategories.getCategory(tx.category);
      const row = [
        idx + 1,
        tx.date,
        catInfo.name,
        tx.amount.toFixed(2),
        tx.note || ''
      ];
      csvContent += `${row.map(csvCell).join(',')}\n`;
    });
    
    const result = await window.CoinFlowRuntime.saveFile({
      defaultPath: `${title}.csv`,
      filters: [{ name: 'CSV 文件', extensions: ['csv'] }],
      data: csvContent,
      encoding: 'utf8',
      mimeType: 'text/csv;charset=utf-8;'
    });
    return !result.canceled;
  } catch (error) {
    console.error('导出 CSV 失败:', error);
    throw error;
  }
}

/**
 * 导出精美排版 Excel 报表
 */
async function exportToExcel(year, month) {
  try {
    const XLSX = await window.CoinFlowRuntime.ensureXlsx();
    const stats = await window.CoinFlowDB.getMonthlyStats(year, month);
    const budgetConfig = await window.CoinFlowDB.getBudgetConfig();
    const transactions = stats.transactions;
    const reportCategoryEntries = getReportCategoryEntries(stats);

    const formattedMonth = String(month).padStart(2, '0');
    const title = `CoinFlow_${year}年${formattedMonth}月账单`;

    const wb = XLSX.utils.book_new();

    // ----------------------------------------------------
    // Sheet 1: 月度总览
    // ----------------------------------------------------
    const summaryRows = [
      [`${year}年${formattedMonth}月 CoinFlow 记账月度报告`],
      [],
      ['月度收支与预算概览'],
      ['本月生活费(收入)', budgetConfig.monthlyIncome, '储蓄目标额', budgetConfig.savingsTarget, '可用总预算(可支配)', stats.totalBudget],
      ['本月实际支出', stats.totalSpent, '剩余预算结余', stats.remainingBudget, '预算使用率', (stats.progressPercent / 100)],
      [],
      ['各消费分类汇总统计'],
      ['分类名称', '分类图标', '实际支出(元)', '分类预算(元)', '预算结余(元)', '支出占比']
    ];

    // 添加分类汇总数据
    reportCategoryEntries.forEach(([key, cat]) => {
      const spent = stats.categorySpent[key] || 0;
      const budget = stats.categoryBudgets[key] || 0;
      const balance = budget - spent;
      const percent = stats.totalSpent > 0 ? (spent / stats.totalSpent) : 0;
      summaryRows.push([
        cat.name,
        cat.emoji,
        spent,
        budget,
        balance,
        percent
      ]);
    });

    // 加上总计行
    summaryRows.push([
      '合计',
      '',
      stats.totalSpent,
      Object.values(stats.categoryBudgets).reduce((a, b) => a + b, 0),
      Object.values(stats.categoryBudgets).reduce((a, b) => a + b, 0) - stats.totalSpent,
      stats.totalSpent > 0 ? 1 : 0
    ]);

    const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);

    // 合并标题行
    wsSummary['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 5 } } // A1:F1
    ];

    // 卡片网格数字格式 (A4:F5)
    for (let c = 0; c < 6; c++) {
      const valueCell = wsSummary[XLSX.utils.encode_cell({ r: 4, c })];
      if (valueCell && typeof valueCell.v === 'number') {
        valueCell.t = 'n';
        valueCell.z = c < 5 ? '"¥"#,##0.00' : '0.0%';
      }
    }

    const summaryDataStartRow = 8;
    const summaryTotalRow = summaryDataStartRow + reportCategoryEntries.length;

    // 数据行与合计行的数字列格式 (C:F)
    for (let r = summaryDataStartRow; r <= summaryTotalRow; r++) {
      for (let c = 2; c <= 5; c++) {
        const cell = wsSummary[XLSX.utils.encode_cell({ r, c })];
        if (!cell || typeof cell.v !== 'number') continue;
        cell.t = 'n';
        cell.z = c === 5 ? '0.0%' : '"¥"#,##0.00';
      }
    }

    autoFitColumns(wsSummary);
    XLSX.utils.book_append_sheet(wb, wsSummary, '月度总览');

    // ----------------------------------------------------
    // Sheet 2: 分类明细
    // ----------------------------------------------------
    const categoryRows = [];
    const catGroups = {};
    
    // 初始化分组
    reportCategoryEntries.forEach(([k]) => {
      catGroups[k] = [];
    });
    
    transactions.forEach(tx => {
      if (!catGroups[tx.category]) {
        catGroups[tx.category] = [];
      }
      catGroups[tx.category].push(tx);
    });

    let currentR = 0;
    const mergeRanges = [];

    Object.keys(catGroups).forEach(key => {
      const txs = catGroups[key];
      if (txs.length === 0) return; // 只列出有交易的分类

      const cat = window.CoinFlowCategories.getCategory(key);
      const spent = txs.reduce((sum, item) => sum + item.amount, 0);

      // 分类区块头
      categoryRows.push([`${cat.emoji} ${cat.name}明细统计 (共 ${txs.length} 笔, 合计: ¥${spent.toFixed(2)})`]);
      mergeRanges.push({ s: { r: currentR, c: 0 }, e: { r: currentR, c: 3 } });
      currentR++;

      // 表头
      categoryRows.push(['序号', '日期', '消费金额(元)', '备注说明']);
      currentR++;

      // 数据行
      txs.forEach((tx, idx) => {
        categoryRows.push([
          idx + 1,
          tx.date,
          tx.amount,
          tx.note
        ]);
        currentR++;
      });

      // 间隔空行
      categoryRows.push([]);
      categoryRows.push([]);
      currentR += 2;
    });

    if (categoryRows.length === 0) {
      categoryRows.push(['本月无任何记账记录']);
    }

    const wsCategory = XLSX.utils.aoa_to_sheet(categoryRows);
    wsCategory['!merges'] = mergeRanges;

    // 金额列 (C) 数字格式
    const catRange = wsCategory['!ref'] ? XLSX.utils.decode_range(wsCategory['!ref']) : null;
    if (catRange) {
      for (let r = catRange.s.r; r <= catRange.e.r; r++) {
        const numCell = wsCategory[XLSX.utils.encode_cell({ r, c: 2 })];
        if (numCell && typeof numCell.v === 'number') {
          numCell.t = 'n';
          numCell.z = '"¥"#,##0.00';
        }
      }
    }

    autoFitColumns(wsCategory);
    XLSX.utils.book_append_sheet(wb, wsCategory, '分类明细');

    // ----------------------------------------------------
    // Sheet 3: 逐日明细
    // ----------------------------------------------------
    const detailData = transactions.map((tx, idx) => {
      const catInfo = window.CoinFlowCategories.getCategory(tx.category);
      return [
        idx + 1,
        tx.date,
        catInfo.name,
        tx.amount,
        tx.note
      ];
    });

    const detailHeaders = ['序号', '日期', '消费分类', '金额 (元)', '备注'];
    const detailRows = [
      [`${year}年${formattedMonth}月 账单记账流水清单`],
      [],
      detailHeaders,
      ...detailData,
      ['合计', '', '', stats.totalSpent, '']
    ];

    const wsDetail = XLSX.utils.aoa_to_sheet(detailRows);
    wsDetail['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 4 } }
    ];

    // 金额列 (D) 数字格式，含最后一行合计
    const detailTotalRow = 3 + detailData.length;
    for (let r = 3; r <= detailTotalRow; r++) {
      const cell = wsDetail[XLSX.utils.encode_cell({ r, c: 3 })];
      if (!cell || typeof cell.v !== 'number') continue;
      cell.t = 'n';
      cell.z = '"¥"#,##0.00';
    }

    autoFitColumns(wsDetail);
    XLSX.utils.book_append_sheet(wb, wsDetail, '逐日明细');

    // 4. 保存文件
    const workbookData = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const result = await window.CoinFlowRuntime.saveFile({
      defaultPath: `${title}.xlsx`,
      filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
      data: workbookData,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    return !result.canceled;
  } catch (error) {
    console.error('导出 Excel 失败:', error);
    throw error;
  }
}

// 暴露 API
window.CoinFlowExcel = {
  importFromExcel,
  importFromCSV,
  exportToCSV,
  exportToExcel
};
