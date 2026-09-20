$ErrorActionPreference = 'Stop'

# NSIS 安装版 + 自动更新分发：本次打包产物包含安装包、自动更新元数据与中间套包。
# 本脚本清理 release\ 历史残留，只保留「当前版本」自动更新所需的文件：
#   - CoinFlow-Setup-<version>.exe            安装包
#   - CoinFlow-Setup-<version>.exe.blockmap   增量更新差分索引
#   - latest.yml                              electron-updater 读取的更新清单
#   - win-unpacked\                           打包中间产物（开发自测用）
# latest.yml + 安装包 + blockmap 即需要上传到 GitHub Release 供自动更新下载的三件套。

$ProjectRoot = Split-Path -Parent (Split-Path -Parent $PSCommandPath)
$PackageJsonPath = Join-Path $ProjectRoot 'package.json'
$ReleaseDir = Join-Path $ProjectRoot 'release'

if (-not (Test-Path -LiteralPath $PackageJsonPath)) {
  throw "package.json not found: $PackageJsonPath"
}

if (-not (Test-Path -LiteralPath $ReleaseDir)) {
  Write-Host "COINFLOW_RELEASE_CLEANUP=skipped"
  return
}

$PackageJson = Get-Content -Raw -LiteralPath $PackageJsonPath | ConvertFrom-Json
$Version = $PackageJson.version
$SetupName = "CoinFlow-Setup-$Version.exe"
$SetupPath = Join-Path $ReleaseDir $SetupName

if (-not (Test-Path -LiteralPath $SetupPath)) {
  throw "Current installer not found: $SetupPath"
}

# latest.yml 若存在则必须是当前版本——残留的旧清单会让客户端误判/漏判新版本。
$LatestYmlPath = Join-Path $ReleaseDir 'latest.yml'
if (Test-Path -LiteralPath $LatestYmlPath) {
  $LatestYmlVersion = $null
  foreach ($line in Get-Content -LiteralPath $LatestYmlPath) {
    if ($line -match '^version:\s*(\S+)\s*$') {
      $LatestYmlVersion = $Matches[1]
      break
    }
  }
  if ($LatestYmlVersion -and $LatestYmlVersion -ne $Version) {
    throw "latest.yml version $LatestYmlVersion does not match package.json version $Version"
  }
}

# 需要保留的文件（仅当前版本 + 更新清单）
$KeepFiles = @(
  $SetupName,
  "$SetupName.blockmap",
  'latest.yml'
)

# 1. 删除 release\ 下除 win-unpacked 之外的所有目录
Get-ChildItem -LiteralPath $ReleaseDir -Directory |
  Where-Object { $_.Name -ne 'win-unpacked' } |
  ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Recurse -Force
    Write-Host "COINFLOW_RELEASE_REMOVED=$($_.FullName)"
  }

# 2. 删除 release\ 根目录下不在保留清单中的散落文件
#    （旧版安装包、旧版 blockmap、builder-debug.yml 等）
Get-ChildItem -LiteralPath $ReleaseDir -File |
  Where-Object { $KeepFiles -notcontains $_.Name } |
  ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Force
    Write-Host "COINFLOW_RELEASE_REMOVED=$($_.FullName)"
  }

# 发布核对：输出三件套的 SHA256。GitHub Release 资产与安装包同源托管，
# latest.yml 的 sha512 不构成独立校验——发布 draft 前人工比对这里输出的
# 哈希与 Release 资产一致，是 GH_TOKEN/账号失陷场景下最后一道人工闸。
function Get-Sha256Hex([string]$Path) {
  # Get-FileHash 在部分 Windows PowerShell 5.1 上缺失，回退到 .NET SHA256 流式计算
  if (Get-Command Get-FileHash -ErrorAction SilentlyContinue) {
    return (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
  }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $fs = [System.IO.File]::OpenRead($Path)
  try {
    return ([BitConverter]::ToString($sha.ComputeHash($fs))).Replace('-', '').ToLowerInvariant()
  } finally {
    $fs.Dispose(); $sha.Dispose()
  }
}

foreach ($Asset in @($SetupPath, "$SetupPath.blockmap", $LatestYmlPath)) {
  if (Test-Path -LiteralPath $Asset) {
    $AssetHash = Get-Sha256Hex $Asset
    Write-Host "COINFLOW_RELEASE_SHA256=$(Split-Path -Leaf $Asset) $AssetHash"
  }
}

Write-Host "COINFLOW_RELEASE_CURRENT=$SetupPath"
