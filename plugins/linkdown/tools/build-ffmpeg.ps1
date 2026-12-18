[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Zip,
  [Parameter(Mandatory = $true)][string]$Sha256,
  [string]$Out = '',
  [string]$CacheRoot = ''
)

$ErrorActionPreference = 'Stop'
if ($Sha256 -notmatch '^[0-9a-fA-F]{64}$') { throw '-Sha256 必须是 64 位十六进制' }
$plugin = Split-Path -Parent $PSScriptRoot
if (-not $Out) { $Out = Join-Path $plugin 'service\ffmpeg' }
if (-not $CacheRoot) { $CacheRoot = Join-Path $plugin '.tools\ffmpeg' }
$Zip = (Resolve-Path -LiteralPath $Zip).Path
$Out = [IO.Path]::GetFullPath($Out).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
$repoRoot = [IO.Path]::GetFullPath((Join-Path $plugin '..\..'))
if ((Split-Path -Leaf $Out) -ne 'ffmpeg') {
  throw '-Out 必须是名为 ffmpeg 的目录（默认 plugins\linkdown\service\ffmpeg），避免误删'
}
$extractGuard = Join-Path ([IO.Path]::GetFullPath($CacheRoot)) 'extract'
foreach ($protected in @($repoRoot, $plugin, $PSScriptRoot, $CacheRoot, $extractGuard, $Zip)) {
  $p = [IO.Path]::GetFullPath($protected)
  if ($p -ieq $Out -or $p.StartsWith($Out + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw "-Out 与受保护路径重叠：$p"
  }
}
$actual = (Get-FileHash -LiteralPath $Zip -Algorithm SHA256).Hash.ToLower()
Write-Host "ZIP_SHA256 : $actual"
if ($actual -ne $Sha256.ToLower()) { throw 'ffmpeg ZIP SHA-256 不匹配' }

$extract = Join-Path ([IO.Path]::GetFullPath($CacheRoot)) 'extract'
if (Test-Path -LiteralPath $extract) { Remove-Item -LiteralPath $extract -Recurse -Force }
New-Item -ItemType Directory -Force -Path $extract | Out-Null
Expand-Archive -Path $Zip -DestinationPath $extract -Force

$ffmpegHits = @(Get-ChildItem -LiteralPath $extract -Recurse -File -Filter 'ffmpeg.exe')
if ($ffmpegHits.Count -ne 1) { throw "ZIP 里应恰好有 1 个 ffmpeg.exe，实际 $($ffmpegHits.Count) 个" }
$bin = $ffmpegHits[0].DirectoryName
$ffprobe = Join-Path $bin 'ffprobe.exe'
if (-not (Test-Path -LiteralPath $ffprobe -PathType Leaf)) { throw '缺少 ffprobe.exe' }
$dlls = @(Get-ChildItem -LiteralPath $bin -File -Filter '*.dll')
if ($dlls.Count -eq 0) { throw 'ffmpeg 目录缺少运行时 DLL' }
$license = @(Get-ChildItem -LiteralPath $extract -Recurse -File | Where-Object { $_.Name -match '^LICENSE.*\.txt$' })
if ($license.Count -lt 1) { throw 'ZIP 里找不到 LICENSE*.txt（GPL-3.0 义务）' }

$map = [ordered]@{}
$map['ffmpeg.exe'] = $ffmpegHits[0].FullName
$map['ffprobe.exe'] = $ffprobe
foreach ($dll in $dlls) { $map[$dll.Name] = $dll.FullName }
$map['LICENSE.txt'] = $license[0].FullName

# 先写临时目录，再整体替换输出目录，避免旧版本 DLL 残留混装或半成品。
$parent = Split-Path -Parent $Out
New-Item -ItemType Directory -Force -Path $parent | Out-Null
$stage = "$Out.new-$PID-$(Get-Random)"
New-Item -ItemType Directory -Force -Path $stage | Out-Null
try {
  foreach ($name in $map.Keys) {
    Copy-Item -LiteralPath $map[$name] -Destination (Join-Path $stage $name) -Force
  }
  $old = $null
  if (Test-Path -LiteralPath $Out) {
    $old = "$Out.old-$PID-$(Get-Random)"
    Move-Item -LiteralPath $Out -Destination $old
  }
  try {
    Move-Item -LiteralPath $stage -Destination $Out
  } catch {
    if ($old) {
      try { Move-Item -LiteralPath $old -Destination $Out -ErrorAction Stop }
      catch { throw "切换到新目录失败，旧目录保留在 $old" }
    }
    throw
  }
  if ($old) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue }
} catch {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
  throw
}
$files = Get-ChildItem -LiteralPath $Out -File
Write-Host "COPIED : $($files.Count) files"
Write-Output ("TOTAL_MB : " + [math]::Round((($files | Measure-Object Length -Sum).Sum / 1MB), 2))
