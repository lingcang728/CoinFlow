$ErrorActionPreference = 'Stop'

# NSIS 安装版分发：正式桌面快捷方式应优先指向用户目录中的安装版。
# release\win-unpacked\CoinFlow.exe 仅作为本地打包自测兜底，不作为正式双击入口。
# 同时同步「开始」菜单快捷方式图标，避免 Windows 搜索仍显示 Electron 默认图标。

$ProjectRoot = Split-Path -Parent (Split-Path -Parent $PSCommandPath)
$ReleaseDir = Join-Path $ProjectRoot 'release'
$InstalledPath = Join-Path $env:LOCALAPPDATA 'Programs\CoinFlow\CoinFlow.exe'

if (-not (Test-Path -LiteralPath $ReleaseDir)) {
  throw "Release directory not found: $ReleaseDir"
}

$UnpackedPath = Join-Path $ReleaseDir 'win-unpacked\CoinFlow.exe'

if (Test-Path -LiteralPath $InstalledPath) {
  $TargetExe = Get-Item -LiteralPath $InstalledPath
} elseif (Test-Path -LiteralPath $UnpackedPath) {
  # 未安装正式版时允许指向 win-unpacked 便于本地自测，但必须亮明——避免
  # 桌面/开始菜单长期静默指向随时会被清理的打包中间产物。
  Write-Host "COINFLOW_SHORTCUT_WARNING=installed app not found; falling back to win-unpacked dev build"
  $TargetExe = Get-Item -LiteralPath $UnpackedPath
} else {
  throw "No CoinFlow executable found. Installed path: $InstalledPath; release path: $UnpackedPath"
}

$IconPath = Join-Path $ProjectRoot 'assets\icons\icon.ico'
# 优先用 exe 内嵌图标（signAndEditExecutable 写入）；若构建未嵌入则回退到项目 icon.ico
$IconLocation = if (Test-Path -LiteralPath $IconPath) {
  # 安装后的 exe 应已带内嵌图标；桌面/开始菜单统一用 TargetExe,0
  # 开发兜底：若仍是 electron 默认元数据，显式指向 icon.ico
  $vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($TargetExe.FullName)
  if ($vi.ProductName -eq 'Electron' -or $vi.OriginalFilename -eq 'electron.exe') {
    "$IconPath,0"
  } else {
    "$($TargetExe.FullName),0"
  }
} else {
  "$($TargetExe.FullName),0"
}

$Shell = New-Object -ComObject WScript.Shell

function Set-CoinFlowShortcut {
  param(
    [Parameter(Mandatory = $true)][string]$ShortcutPath,
    [Parameter(Mandatory = $true)][string]$Description
  )

  $dir = Split-Path -Parent $ShortcutPath
  if (-not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }

  $Shortcut = $Shell.CreateShortcut($ShortcutPath)
  $Shortcut.TargetPath = $TargetExe.FullName
  $Shortcut.WorkingDirectory = $TargetExe.DirectoryName
  $Shortcut.Description = $Description
  $Shortcut.IconLocation = $IconLocation
  $Shortcut.Save()

  Write-Host "COINFLOW_SHORTCUT=$ShortcutPath"
  Write-Host "COINFLOW_SHORTCUT_ICON=$IconLocation"
}

$DesktopDir = [Environment]::GetFolderPath('DesktopDirectory')
if ([string]::IsNullOrWhiteSpace($DesktopDir)) {
  throw 'Unable to resolve the Windows desktop directory.'
}

Set-CoinFlowShortcut -ShortcutPath (Join-Path $DesktopDir 'CoinFlow.lnk') -Description 'Open the installed CoinFlow desktop app'

$StartMenuPrograms = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
Set-CoinFlowShortcut -ShortcutPath (Join-Path $StartMenuPrograms 'CoinFlow.lnk') -Description 'CoinFlow 桌面端本地记账应用'

Write-Host "COINFLOW_SHORTCUT_TARGET=$($TargetExe.FullName)"
