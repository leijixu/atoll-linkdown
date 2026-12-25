[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$UpstreamRoot,
  [Parameter(Mandatory = $true)][string]$GoRoot,
  [string]$Out = '',
  [string]$CacheRoot = '',
  [string]$PatchRoot = '',
  [string]$ExpectedCommit = 'fb5fca2980622fa8afbbbd8cd6a38bf08c76b6fa'
)

$ErrorActionPreference = 'Stop'
$plugin = Split-Path -Parent $PSScriptRoot
if (-not $Out) { $Out = Join-Path $plugin 'service\pan-engine.exe' }
if (-not $CacheRoot) { $CacheRoot = Join-Path $plugin '.tools\go' }
if (-not $PatchRoot) { $PatchRoot = Join-Path $PSScriptRoot 'patches' }
$UpstreamRoot = (Resolve-Path $UpstreamRoot).Path
$GoRoot = (Resolve-Path $GoRoot).Path
$Go = Join-Path $GoRoot 'bin\go.exe'
if (-not (Test-Path $Go)) { throw "找不到 Go：$Go" }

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
$CacheRoot = [IO.Path]::GetFullPath($CacheRoot)
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Out), $CacheRoot | Out-Null

$env:GOROOT = $GoRoot
$env:GOPATH = Join-Path $CacheRoot 'gopath'
$env:GOMODCACHE = Join-Path $env:GOPATH 'pkg\mod'
$env:GOCACHE = Join-Path $CacheRoot 'cache'
$env:GOTMPDIR = Join-Path $CacheRoot 'tmp'
$env:TMP = $env:GOTMPDIR
$env:TEMP = $env:GOTMPDIR
$env:GOPROXY = 'https://goproxy.cn,direct'
$env:GOSUMDB = 'sum.golang.org'
$env:GOTOOLCHAIN = 'local'
$env:CGO_ENABLED = '0'
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'
New-Item -ItemType Directory -Force -Path $env:GOTMPDIR | Out-Null

# 从固定 commit 导出干净快照，避免上游工作树中被 gitignore 的文件影响构建。
$snapshot = Join-Path $CacheRoot "src-$ExpectedCommit"
$snapshotZip = Join-Path $CacheRoot "src-$ExpectedCommit.zip"
if (Test-Path -LiteralPath $snapshot) { Remove-Item -LiteralPath $snapshot -Recurse -Force }
if (Test-Path -LiteralPath $snapshotZip) { Remove-Item -LiteralPath $snapshotZip -Force }
& git -C $UpstreamRoot archive --format=zip "--output=$snapshotZip" $head
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $snapshotZip)) { throw "导出上游源码快照失败：$head" }
Expand-Archive -LiteralPath $snapshotZip -DestinationPath $snapshot -Force
Remove-Item -LiteralPath $snapshotZip -Force

& git -C $snapshot init -q
& git -C $snapshot add -A
& git -C $snapshot -c user.name=build -c user.email=build@local commit -qm baseline
if (Test-Path -LiteralPath $PatchRoot) {
  $patches = @(Get-ChildItem -LiteralPath $PatchRoot -Filter '*.patch' | Sort-Object Name)
  if ($patches.Count -eq 0) { throw "补丁目录为空，拒绝构建未打补丁的 pan-engine：$PatchRoot" }
  $requiredPatch = '0001-baidu-client-only-transfer.patch'
  if (-not ($patches.Name -contains $requiredPatch)) { throw "缺少必需补丁：$requiredPatch" }
  foreach ($patch in $patches) {
    & git -C $snapshot apply --check --whitespace=nowarn $patch.FullName
    if ($LASTEXITCODE -ne 0) { throw "上游补丁无法应用：$($patch.Name)" }
    & git -C $snapshot apply --whitespace=nowarn $patch.FullName
    if ($LASTEXITCODE -ne 0) { throw "应用上游补丁失败：$($patch.Name)" }
    Write-Host "PATCH  : $($patch.Name)"
  }
  $dirty = (& git -C $snapshot status --porcelain 2>$null | Out-String).Trim()
  if (-not $dirty) { throw "补丁应用后源码没有任何变化，拒绝构建：$PatchRoot" }
} else {
  throw "补丁目录不存在，拒绝构建未打补丁的 pan-engine：$PatchRoot"
}

Push-Location (Join-Path $snapshot 'pan')
try {
  & $Go build -buildvcs=false -mod=readonly -trimpath -ldflags '-s -w' -o $Out ./cmd/pan-engine
  if ($LASTEXITCODE -ne 0) { throw "pan-engine 构建失败（exit $LASTEXITCODE）" }
} finally {
  Pop-Location
}

$file = Get-Item $Out
Write-Host "BUILT  : $($file.FullName)"
Write-Host "BYTES  : $($file.Length)"
Write-Host "SHA256 : $((Get-FileHash $file.FullName -Algorithm SHA256).Hash.ToLower())"
