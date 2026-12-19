[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$UpstreamRoot,
  [string]$Python = 'python',
  [string]$Out = '',
  [string]$CacheRoot = '',
  [string]$ExpectedCommit = 'fb5fca2980622fa8afbbbd8cd6a38bf08c76b6fa'
)

$ErrorActionPreference = 'Stop'
$plugin = Split-Path -Parent $PSScriptRoot
if (-not $Out) { $Out = Join-Path $plugin 'service\link-core.exe' }
if (-not $CacheRoot) { $CacheRoot = Join-Path $plugin '.tools\pyinstaller' }
$UpstreamRoot = (Resolve-Path $UpstreamRoot).Path

if ($ExpectedCommit -notmatch '^[0-9a-fA-F]{40}$') { throw "ExpectedCommit 必须是 40 位十六进制 commit：$ExpectedCommit" }
$head = (& git -C $UpstreamRoot rev-parse HEAD 2>$null | Out-String).Trim().ToLowerInvariant()
if ($LASTEXITCODE -ne 0 -or -not $head) { throw "无法读取上游 git HEAD：$UpstreamRoot" }
if ($head -ne $ExpectedCommit.ToLowerInvariant()) {
  throw "上游 commit 不符：期望 $($ExpectedCommit.ToLowerInvariant())，实际 $head"
}
$dirty = (& git -C $UpstreamRoot status --porcelain 2>$null | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { throw "无法检查上游工作树状态：$UpstreamRoot" }
if ($dirty) { throw "上游工作树不干净，拒绝构建：$UpstreamRoot" }

$Out = [IO.Path]::GetFullPath($Out)
$work = [IO.Path]::GetFullPath($CacheRoot)
New-Item -ItemType Directory -Force -Path $work, (Split-Path -Parent $Out) | Out-Null

$env:PIP_CACHE_DIR = Join-Path $work 'pip-cache'
$env:TEMP = Join-Path $work 'tmp'
$env:TMP = $env:TEMP
$env:PYINSTALLER_CONFIG_DIR = Join-Path $work 'config'
$env:PYTHONIOENCODING = 'utf-8'
New-Item -ItemType Directory -Force -Path $env:TEMP, $env:PIP_CACHE_DIR | Out-Null

# 从固定 commit 导出干净快照，避免上游工作树中被 gitignore 的文件影响构建。
$snapshot = Join-Path $work "src-$ExpectedCommit"
$snapshotZip = Join-Path $work "src-$ExpectedCommit.zip"
if (Test-Path -LiteralPath $snapshot) { Remove-Item -LiteralPath $snapshot -Recurse -Force }
if (Test-Path -LiteralPath $snapshotZip) { Remove-Item -LiteralPath $snapshotZip -Force }
& git -C $UpstreamRoot archive --format=zip "--output=$snapshotZip" $head
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $snapshotZip)) { throw "导出上游源码快照失败：$head" }
Expand-Archive -LiteralPath $snapshotZip -DestinationPath $snapshot -Force
Remove-Item -LiteralPath $snapshotZip -Force

# 每次构建新建干净 venv，避免复用旧 site-packages 绕过 --require-hashes 校验。
$seed = $Python
$basePython = (& $seed -c "import sys; print(getattr(sys, '_base_executable', '') or sys.executable)" 2>$null | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $basePython)) { throw "无法解析 Python 解释器：$Python" }
$pyInfo = (& $basePython -c "import sys, struct; print('%d.%d-%d' % (sys.version_info.major, sys.version_info.minor, struct.calcsize('P') * 8))" 2>$null | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $pyInfo -ne '3.14-64') {
  throw "link-core 构建要求 CPython 3.14 x64（依赖锁为 cp314 win_amd64），当前：$pyInfo"
}
$venv = Join-Path $work 'venv-build'
if (Test-Path -LiteralPath $venv) { Remove-Item -LiteralPath $venv -Recurse -Force }
& $basePython -m venv $venv
if ($LASTEXITCODE -ne 0) { throw "创建 Python venv 失败（exit $LASTEXITCODE）" }
$python = Join-Path $venv 'Scripts\python.exe'

$lock = Join-Path $PSScriptRoot 'requirements-linkcore.lock.txt'
$requirements = if (Test-Path $lock) { $lock } else { Join-Path $PSScriptRoot 'requirements-linkcore.txt' }
$pipArgs = @('-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '-r', $requirements)
if ($requirements -eq $lock) {
  $pipArgs += '--require-hashes'
} else {
  Write-Warning '未找到 requirements-linkcore.lock.txt，退化为仅直接依赖版本锁（无哈希校验）'
}
& $python @pipArgs
if ($LASTEXITCODE -ne 0) { throw "安装 link-core 依赖失败（exit $LASTEXITCODE）" }

$build = Join-Path $work 'build'
$dist = Join-Path $work 'dist'
$spec = Join-Path $work 'spec'
& $python -m PyInstaller --noconfirm --clean --onefile --name link-core `
  --distpath $dist --workpath $build --specpath $spec `
  --paths $snapshot `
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
