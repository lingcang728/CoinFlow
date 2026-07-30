'use strict';

/**
 * electron-builder afterPack hook.
 *
 * Why not win.signAndEditExecutable=true?
 * On this machine, electron-builder's winCodeSign extract fails creating
 * darwin symlink files without admin/Developer Mode privileges.
 * So we keep signAndEditExecutable=false and embed icon/metadata with rcedit.
 *
 * This is what Windows Search / Start Menu use (exe resource icon index 0).
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function resolveRcedit(projectDir) {
  const candidates = [
    path.join(projectDir, 'node_modules', 'electron-winstaller', 'vendor', 'rcedit.exe'),
    path.join(projectDir, 'node_modules', '@electron', 'rcedit', 'bin', 'rcedit-x64.exe'),
    path.join(projectDir, 'node_modules', 'rcedit', 'bin', 'rcedit.exe')
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') {
    return;
  }

  const projectDir = context.packager.projectDir;
  const exeName = `${context.packager.appInfo.productFilename}.exe`;
  const exePath = path.join(context.appOutDir, exeName);
  const iconPath = path.join(projectDir, 'assets', 'icons', 'icon.ico');
  const rceditPath = resolveRcedit(projectDir);

  if (!fs.existsSync(exePath)) {
    throw new Error(`afterPack: executable not found: ${exePath}`);
  }
  if (!fs.existsSync(iconPath)) {
    throw new Error(`afterPack: icon not found: ${iconPath}`);
  }
  if (!rceditPath) {
    throw new Error('afterPack: rcedit.exe not found under node_modules');
  }

  const version = context.packager.appInfo.version;
  // rcedit on Windows is sensitive to non-ASCII in CLI args under some code pages;
  // keep version-string values ASCII-safe.
  const args = [
    exePath,
    '--set-icon', iconPath,
    '--set-version-string', 'ProductName', 'CoinFlow',
    '--set-version-string', 'FileDescription', 'CoinFlow',
    '--set-version-string', 'InternalName', 'CoinFlow',
    '--set-version-string', 'OriginalFilename', 'CoinFlow.exe',
    '--set-version-string', 'CompanyName', 'Linc',
    '--set-version-string', 'LegalCopyright', 'Copyright Linc',
    '--set-file-version', version,
    '--set-product-version', version
  ];

  console.log(`[afterPack] embedding icon + version ${version} into ${exePath}`);
  console.log(`[afterPack] rcedit=${rceditPath}`);
  execFileSync(rceditPath, args, { stdio: 'inherit' });
  console.log('[afterPack] CoinFlow.exe icon/metadata updated');
};
