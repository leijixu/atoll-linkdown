[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Zip,
  [string]$Out = '',
  [string]$Sha256 = '',
  [string]$CacheRoot = ''
)

$ErrorActionPreference = 'Stop'
$plugin = Split-Path -Parent $PSScriptRoot
if (-not $Out) { $Out = Join-Path $plugin 'service\ffmpeg' }
if (-not $CacheRoot) { $CacheRoot = Join-Path $plugin '.tools\ffmpeg' }
$Zip = (Resolve-Path $Zip).Path
$Out = [IO.Path]::GetFullPath($Out)
$actual = (Get-FileHash $Zip -Algorithm SHA256).Hash.ToLower()
Write-Host "ZIP_SHA256 : $actual"
if ($Sha256 -and $actual -ne $Sha256.ToLower()) { throw 'ffmpeg ZIP SHA-256 不匹配' }

$extract = Join-Path ([IO.Path]::GetFullPath($CacheRoot)) 'extract'
if (Test-Path $extract) { Remove-Item $extract -Recurse -Force }
New-Item -ItemType Directory -Force -Path $extract, $Out | Out-Null
Expand-Archive -Path $Zip -DestinationPath $extract -Force
$bin = (Get-ChildItem $extract -Recurse -Filter ffmpeg.exe | Select-Object -First 1).DirectoryName
if (-not $bin) { throw 'ZIP 里找不到 ffmpeg.exe' }
foreach ($name in @('ffmpeg.exe', 'ffprobe.exe')) {
  $source = Join-Path $bin $name
  if (-not (Test-Path $source)) { throw "缺少 $name" }
  Copy-Item $source (Join-Path $Out $name) -Force
}
Get-ChildItem $bin -Filter '*.dll' | ForEach-Object { Copy-Item $_.FullName (Join-Path $Out $_.Name) -Force }
$license = Get-ChildItem $extract -Recurse -File | Where-Object { $_.Name -match '^LICENSE.*\.txt$' } | Select-Object -First 1
if ($license) { Copy-Item $license.FullName (Join-Path $Out 'LICENSE.txt') -Force }
$files = Get-ChildItem $Out -File
Write-Host "COPIED : $($files.Count) files"
Write-Output ("TOTAL_MB : " + [math]::Round((($files | Measure-Object Length -Sum).Sum / 1MB), 2))
