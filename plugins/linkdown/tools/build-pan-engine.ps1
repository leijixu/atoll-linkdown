[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$UpstreamRoot,
  [Parameter(Mandatory = $true)][string]$GoRoot,
  [string]$Out = '',
  [string]$CacheRoot = ''
)

$ErrorActionPreference = 'Stop'
$plugin = Split-Path -Parent $PSScriptRoot
if (-not $Out) { $Out = Join-Path $plugin 'service\pan-engine.exe' }
if (-not $CacheRoot) { $CacheRoot = Join-Path $plugin '.tools\go' }
$UpstreamRoot = (Resolve-Path $UpstreamRoot).Path
$GoRoot = (Resolve-Path $GoRoot).Path
$Go = Join-Path $GoRoot 'bin\go.exe'
if (-not (Test-Path $Go)) { throw "找不到 Go：$Go" }
$Out = [IO.Path]::GetFullPath($Out)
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

Push-Location (Join-Path $UpstreamRoot 'pan')
try {
  & $Go build -trimpath -ldflags '-s -w' -o $Out ./cmd/pan-engine
  if ($LASTEXITCODE -ne 0) { throw "pan-engine 构建失败（exit $LASTEXITCODE）" }
} finally {
  Pop-Location
}

$file = Get-Item $Out
Write-Host "BUILT  : $($file.FullName)"
Write-Host "BYTES  : $($file.Length)"
Write-Host "SHA256 : $((Get-FileHash $file.FullName -Algorithm SHA256).Hash.ToLower())"
