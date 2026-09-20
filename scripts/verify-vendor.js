'use strict';

/**
 * Vendor integrity check.
 *
 * vendor/ ships third-party browser bundles that never touch npm audit, so the
 * only integrity anchor is the pinned SHA256 below (mirrored in vendor/README.md).
 * Runs before build:desktop / release:desktop so a tampered or accidentally
 * half-copied vendor file can never silently ship inside an installer.
 *
 * When bumping a vendored lib: replace the file, then update both this map and
 * the README table with the new upstream URL + `sha256sum` of the file.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VENDOR_PINNED = {
  'idb/idb.umd.js': {
    version: 'idb@8.0.3',
    sha256: 'ff4b3763d5b8e7981f606cb3d46df37ac5b7fc1d4b4eca34da129b47219edd59'
  },
  'chartjs/chart.umd.min.js': {
    version: 'chart.js@4.5.1',
    sha256: '48444a82d4edcb5bec0f1965faacdde18d9c17db3063d042abada2f705c9f54a'
  },
  'xlsx/xlsx.full.min.js': {
    version: 'xlsx@0.20.3',
    sha256: 'cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41'
  }
};

const vendorDir = path.join(__dirname, '..', 'vendor');
let failed = false;

for (const [relativePath, pinned] of Object.entries(VENDOR_PINNED)) {
  const filePath = path.join(vendorDir, relativePath);
  if (!fs.existsSync(filePath)) {
    console.error(`[vendor] MISSING ${relativePath} (${pinned.version})`);
    failed = true;
    continue;
  }
  const actual = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  if (actual !== pinned.sha256) {
    console.error(`[vendor] HASH MISMATCH ${relativePath} (${pinned.version})`);
    console.error(`         expected ${pinned.sha256}`);
    console.error(`         actual   ${actual}`);
    failed = true;
  } else {
    console.log(`[vendor] OK ${relativePath} (${pinned.version})`);
  }
}

if (failed) {
  console.error('[vendor] integrity check failed — refusing to package untrusted vendor files');
  process.exit(1);
}
