# Install naru on this Windows PC from a release (docs/specs/update-release.md).
# Needs nothing else: the release brings its own Node, the server, the screen and the desktop app.
#
#   Invoke-WebRequest -UseBasicParsing -OutFile "$env:TEMP\naru-install.ps1" https://github.com/reahbi/naru-oss/releases/latest/download/install.ps1
#   powershell -ExecutionPolicy Bypass -File "$env:TEMP\naru-install.ps1"
#   (download, then run: antivirus blocks piping a downloaded script into iex)
#
# Options through environment variables (set them before running it):
#   $env:NARU_PORT = '3002'          another port            $env:NARU_NO_DESKTOP = '1'   no desktop app
#   $env:NARU_TASK = 'naru'          task name               $env:NARU_RELEASE_ROOT = ... install folder
#   $env:NARU_RELEASE_FEED = ...     another release folder or URL (tests)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$feed = if ($env:NARU_RELEASE_FEED) { $env:NARU_RELEASE_FEED } else { 'https://github.com/reahbi/naru-oss/releases/latest/download/' }
if (-not $feed.EndsWith('/') -and -not $feed.EndsWith('\')) { $feed = "$feed/" }
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
$key = "win32-$arch"

function Get-FeedFile([string]$name, [string]$dest) {
  if ($feed -match '^https?://') { Invoke-WebRequest -UseBasicParsing -Uri "$feed$name" -OutFile $dest }
  else { Copy-Item -LiteralPath (Join-Path ($feed -replace '^file:///', '' -replace '/', '\') $name) -Destination $dest }
}

$tmp = Join-Path $env:TEMP ("naru-install-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
try {
  Write-Output "== naru for $key"
  Get-FeedFile 'manifest.json' (Join-Path $tmp 'manifest.json')
  $manifest = Get-Content (Join-Path $tmp 'manifest.json') -Raw | ConvertFrom-Json
  $asset = $manifest.assets.$key
  if (-not $asset) { throw "there is no naru release for $key yet" }

  Write-Output "== downloading $($asset.file) ($([math]::Round($asset.size / 1MB)) MB)"
  $archive = Join-Path $tmp $asset.file
  Get-FeedFile $asset.file $archive
  $got = (Get-FileHash -Algorithm SHA256 $archive).Hash.ToLower()
  if ($got -ne $asset.sha256) { throw "the download does not match the release list (expected $($asset.sha256), got $got)" }

  Write-Output '== unpacking'
  $bundle = Join-Path $tmp 'bundle'
  New-Item -ItemType Directory -Force -Path $bundle | Out-Null
  & "$env:SystemRoot\System32\tar.exe" -xzf $archive -C $bundle
  if ($LASTEXITCODE -ne 0) { throw 'unpacking failed' }

  if (-not (Get-Command claude -ErrorAction SilentlyContinue) -and -not (Get-Command codex -ErrorAction SilentlyContinue) -and -not (Get-Command agy -ErrorAction SilentlyContinue)) {
    Write-Output 'note: no AI CLI (claude, codex or agy) found. naru works with them: install Claude Code from https://code.claude.com'
  }

  Write-Output '== installing'
  $installArgs = @((Join-Path $bundle 'scripts\naru-release.mjs'), 'install', '--feed', $feed, '--bundle-dir', $bundle, '--archive-sha', $asset.sha256)
  if ($env:NARU_PORT) { $installArgs += @('--port', $env:NARU_PORT) }
  if ($env:NARU_TASK) { $installArgs += @('--task', $env:NARU_TASK) }
  if ($env:NARU_NO_DESKTOP) { $installArgs += '--no-desktop' }
  if ($env:NARU_NO_SERVICE) { $installArgs += '--no-service' }
  if ($env:NARU_DESKTOP_DIR) { $installArgs += @('--desktop-dir', $env:NARU_DESKTOP_DIR) }
  & (Join-Path $bundle 'node\node.exe') @installArgs
  if ($LASTEXITCODE -ne 0) { throw "naru install exited $LASTEXITCODE" }
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
