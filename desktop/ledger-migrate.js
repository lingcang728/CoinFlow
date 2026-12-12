const fs = require('fs');
const path = require('path');

const PRIMARY_NAME = 'coinflow-ledger.json';
const BAK_NAME = 'coinflow-ledger.json.bak';
const DAILY_BACKUP = /^coinflow-ledger-\d{8}\.json$/;
const PRE_SHRINK_BACKUP = /^coinflow-ledger\.pre-shrink-\d{8}-\d{6,9}\.json$/;

function transactionCount(data) {
  return data && Array.isArray(data.transactions) ? data.transactions.length : -1;
}

function legacyLedgerDirs(homeDir, targetDir) {
  const targetKey = path.resolve(targetDir).toLowerCase();
  const seen = new Set();
  return [
    path.join(homeDir, 'CoinFlow', 'Ledger'),
    path.join(homeDir, 'Documents', 'CoinFlow', 'Ledger'),
    path.join(homeDir, 'OneDrive', 'Documents', 'CoinFlow', 'Ledger')
  ].filter((dir) => {
    const key = path.resolve(dir).toLowerCase();
    if (key === targetKey || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function pickMigrationSource(targetCount, candidates) {
  // A ledger that already has records is authoritative. Only an absent,
  // unreadable, or empty file may be replaced by a fuller older copy.
  if (typeof targetCount === 'number' && targetCount > 0) return null;
  const baseline = typeof targetCount === 'number' ? targetCount : -1;
  const usable = candidates.filter((item) => item.count > 0 && item.count > baseline);
  if (usable.length === 0) return null;
  usable.sort((a, b) => b.count - a.count || b.updatedAt - a.updatedAt);
  return usable[0];
}

async function readLedgerMeta(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf8');
  const data = JSON.parse(raw);
  const count = transactionCount(data);
  if (count < 0) throw new Error('transactions is not an array');
  return {
    filePath,
    count,
    updatedAt: Date.parse(data.updatedAt) || 0
  };
}

async function listCandidateFiles(dir) {
  let names;
  try {
    names = await fs.promises.readdir(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const files = [];
  for (const name of names) {
    if (name === PRIMARY_NAME || name === BAK_NAME) files.push(path.join(dir, name));
  }

  try {
    const backupNames = await fs.promises.readdir(path.join(dir, 'Backups'));
    for (const name of backupNames) {
      if (DAILY_BACKUP.test(name) || PRE_SHRINK_BACKUP.test(name)) {
        files.push(path.join(dir, 'Backups', name));
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return files;
}

async function readTargetCount(ledgerPath) {
  if (!fs.existsSync(ledgerPath)) return null;
  try {
    return (await readLedgerMeta(ledgerPath)).count;
  } catch (error) {
    return -1;
  }
}

async function installAdoptedLedger(targetPaths, source) {
  await fs.promises.mkdir(targetPaths.ledgerDir, { recursive: true });
  const staging = `${targetPaths.tempPath}.migration`;
  try {
    await fs.promises.copyFile(source.filePath, staging);
    const staged = await readLedgerMeta(staging);
    if (staged.count !== source.count) throw new Error('迁移暂存文件校验失败');

    const currentCount = await readTargetCount(targetPaths.ledgerPath);
    if (typeof currentCount === 'number' && currentCount > 0 && currentCount >= source.count) {
      return null;
    }

    if (fs.existsSync(targetPaths.ledgerPath)) {
      if (currentCount === 0) {
        await fs.promises.rm(targetPaths.ledgerPath, { force: true });
      } else {
        await fs.promises.mkdir(targetPaths.backupDir, { recursive: true });
        const quarantine = path.join(
          targetPaths.backupDir,
          `coinflow-ledger.unreadable-${Date.now()}.json`
        );
        await fs.promises.rename(targetPaths.ledgerPath, quarantine);
      }
    }

    await fs.promises.rename(staging, targetPaths.ledgerPath);

    const bakCount = await readTargetCount(targetPaths.backupPath);
    if (bakCount === null || bakCount < source.count) {
      await fs.promises.copyFile(targetPaths.ledgerPath, targetPaths.backupPath);
    }

    return {
      source: source.filePath,
      count: source.count,
      replacedEmpty: currentCount === 0,
      replacedUnreadable: currentCount !== null && currentCount < 0
    };
  } finally {
    await fs.promises.rm(staging, { force: true }).catch(() => {});
  }
}

async function migrateLegacyLedger({ homeDir, targetPaths }) {
  const targetCount = await readTargetCount(targetPaths.ledgerPath);
  if (typeof targetCount === 'number' && targetCount > 0) return null;

  const dirs = legacyLedgerDirs(homeDir, targetPaths.ledgerDir);
  dirs.push(targetPaths.ledgerDir);
  const candidates = [];
  for (const dir of dirs) {
    const files = await listCandidateFiles(dir);
    for (const filePath of files) {
      if (path.resolve(filePath).toLowerCase() === path.resolve(targetPaths.ledgerPath).toLowerCase()) {
        continue;
      }
      try {
        candidates.push(await readLedgerMeta(filePath));
      } catch (error) {
        console.warn(`[Ledger] Could not read legacy candidate ${filePath}:`, error.message);
      }
    }
  }

  const source = pickMigrationSource(targetCount, candidates);
  if (!source) return null;
  return installAdoptedLedger(targetPaths, source);
}

module.exports = {
  transactionCount,
  legacyLedgerDirs,
  pickMigrationSource,
  migrateLegacyLedger
};
