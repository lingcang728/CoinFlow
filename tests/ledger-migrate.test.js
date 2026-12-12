const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  legacyLedgerDirs,
  pickMigrationSource,
  migrateLegacyLedger
} = require('../desktop/ledger-migrate.js');

function ledger(count, updatedAt) {
  return `${JSON.stringify({
    updatedAt,
    transactions: Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      amount: 1,
      date: '2026-01-01',
      category: 'food',
      note: 'item'
    }))
  }, null, 2)}\n`;
}

function targetPaths(dir) {
  return {
    ledgerDir: dir,
    ledgerPath: path.join(dir, 'coinflow-ledger.json'),
    backupPath: path.join(dir, 'coinflow-ledger.json.bak'),
    tempPath: path.join(dir, 'coinflow-ledger.json.tmp'),
    backupDir: path.join(dir, 'Backups')
  };
}

test('legacy ledger dirs skip the current authoritative directory', () => {
  const home = path.join('C:', 'Users', 'demo');
  const target = path.join(home, 'OneDrive', 'Documents', 'CoinFlow', 'Ledger');
  const dirs = legacyLedgerDirs(home, target).map((dir) => path.resolve(dir));
  assert.equal(dirs.some((dir) => dir.toLowerCase() === path.resolve(target).toLowerCase()), false);
  assert.equal(dirs.some((dir) => dir.endsWith(path.join('CoinFlow', 'Ledger'))), true);
  assert.equal(dirs.some((dir) => dir.includes(`${path.sep}Documents${path.sep}`)), true);
});

test('an empty ledger loses to the fullest older copy', () => {
  const chosen = pickMigrationSource(0, [
    { filePath: 'empty-bak', count: 0, updatedAt: 3 },
    { filePath: 'older-full', count: 10, updatedAt: 2 },
    { filePath: 'newer-smaller', count: 4, updatedAt: 9 }
  ]);
  assert.equal(chosen.filePath, 'older-full');
});

test('a ledger that already has records is not replaced', () => {
  assert.equal(pickMigrationSource(8, [
    { filePath: 'bigger', count: 20, updatedAt: 5 }
  ]), null);
  assert.equal(pickMigrationSource(null, [
    { filePath: 'empty', count: 0, updatedAt: 5 }
  ]), null);
});

test('migration replaces an empty authoritative ledger and leaves a fuller one alone', async () => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'coinflow-migrate-'));
  const home = path.join(root, 'home');
  const legacyDir = path.join(home, 'CoinFlow', 'Ledger');
  const currentDir = path.join(home, 'OneDrive', 'Documents', 'CoinFlow', 'Ledger');
  await fs.promises.mkdir(path.join(legacyDir, 'Backups'), { recursive: true });
  await fs.promises.mkdir(currentDir, { recursive: true });
  await fs.promises.writeFile(path.join(legacyDir, 'coinflow-ledger.json'), ledger(4, '2026-12-12T00:00:00.000Z'));
  await fs.promises.writeFile(
    path.join(legacyDir, 'Backups', 'coinflow-ledger-20261211.json'),
    ledger(3, '2026-12-11T00:00:00.000Z')
  );
  await fs.promises.writeFile(path.join(currentDir, 'coinflow-ledger.json'), ledger(0, '2026-09-23T00:00:00.000Z'));
  await fs.promises.writeFile(path.join(currentDir, 'coinflow-ledger.json.bak'), ledger(2, '2026-09-22T00:00:00.000Z'));

  const paths = targetPaths(currentDir);
  const adopted = await migrateLegacyLedger({ homeDir: home, targetPaths: paths });
  assert.equal(adopted.count, 4);
  assert.equal(adopted.replacedEmpty, true);
  const current = JSON.parse(await fs.promises.readFile(paths.ledgerPath, 'utf8'));
  const bak = JSON.parse(await fs.promises.readFile(paths.backupPath, 'utf8'));
  assert.equal(current.transactions.length, 4);
  assert.equal(bak.transactions.length, 4);
  assert.equal(fs.existsSync(path.join(legacyDir, 'coinflow-ledger.json')), true);

  const second = await migrateLegacyLedger({ homeDir: home, targetPaths: paths });
  assert.equal(second, null);
  await fs.promises.rm(root, { recursive: true, force: true });
});
