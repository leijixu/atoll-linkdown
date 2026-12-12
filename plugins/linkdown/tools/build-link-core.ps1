[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$UpstreamRoot,
  [string]$Python = 'python',
  [string]$Out = '',
  [string]$CacheRoot = ''
)

$ErrorActionPreference = 'Stop'
$plugin = Split-Path -Parent $PSScriptRoot
if (-not $Out) { $Out = Join-Path $plugin 'service\link-core.exe' }
if (-not $CacheRoot) { $CacheRoot = Join-Path $plugin '.tools\pyinstaller' }
$UpstreamRoot = (Resolve-Path $UpstreamRoot).Path
$Out = [IO.Path]::GetFullPath($Out)
$work = [IO.Path]::GetFullPath($CacheRoot)
$venv = Join-Path $work 'venv'
$python = if (Test-Path (Join-Path $venv 'Scripts\python.exe')) { Join-Path $venv 'Scripts\python.exe' } else { $Python }
New-Item -ItemType Directory -Force -Path $work, (Split-Path -Parent $Out) | Out-Null

if (-not (Test-Path (Join-Path $venv 'Scripts\python.exe'))) {
  & $python -m venv $venv
  if ($LASTEXITCODE -ne 0) { throw "创建 Python venv 失败（exit $LASTEXITCODE）" }
}
$python = Join-Path $venv 'Scripts\python.exe'
$env:PIP_CACHE_DIR = Join-Path $work 'pip-cache'
$env:TEMP = Join-Path $work 'tmp'
$env:TMP = $env:TEMP
$env:PYINSTALLER_CONFIG_DIR = Join-Path $work 'config'
$env:PYTHONIOENCODING = 'utf-8'
New-Item -ItemType Directory -Force -Path $env:TEMP, $env:PIP_CACHE_DIR | Out-Null

& $python -m pip install --disable-pip-version-check --no-input -r (Join-Path $PSScriptRoot 'requirements-linkcore.txt')
if ($LASTEXITCODE -ne 0) { throw "安装 link-core 依赖失败（exit $LASTEXITCODE）" }

$build = Join-Path $work 'build'
$dist = Join-Path $work 'dist'
$spec = Join-Path $work 'spec'
& $python -m PyInstaller --noconfirm --clean --onefile --name link-core `
  --distpath $dist --workpath $build --specpath $spec `
  --paths $UpstreamRoot `
  --hidden-import app.core --hidden-import app.config --hidden-import app.bilibili `
  --hidden-import app.collection --hidden-import app.core_update --hidden-import app.danmaku `
  --hidden-import app.runtime_update --hidden-import app.secure_store --hidden-import app.extractors `
  --hidden-import app.fastdl --hidden-import app.fastfd `
  --collect-submodules yt_dlp --collect-all yt_dlp_ejs --collect-all curl_cffi `
  --collect-data certifi --collect-submodules Cryptodome --collect-all segno (Join-Path $PSScriptRoot 'link_core.py')
if ($LASTEXITCODE -ne 0) { throw "link-core 构建失败（exit $LASTEXITCODE）" }

$built = Join-Path $dist 'link-core.exe'
if (-not (Test-Path $built)) { throw "找不到构建产物：$built" }
Copy-Item $built $Out -Force
$file = Get-Item $Out
Write-Host "BUILT  : $($file.FullName)"
Write-Host "BYTES  : $($file.Length)"
Write-Host "SHA256 : $((Get-FileHash $file.FullName -Algorithm SHA256).Hash.ToLower())"
