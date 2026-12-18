# Speech-to-text (dictation) for naru on this Windows PC: whisper.cpp's own server, CPU only.
#
#   powershell -ExecutionPolicy Bypass -File scripts\naru-voice-windows.ps1 install    download (pinned, SHA-256 checked), register and start the task
#   powershell -ExecutionPolicy Bypass -File scripts\naru-voice-windows.ps1 uninstall  stop and remove the task and naru's lines in .env (keeps the download)
#   powershell -ExecutionPolicy Bypass -File scripts\naru-voice-windows.ps1 status
#   ... install -Language en     dictation language (default ko; "auto" detects it)
#   ... install -NoRestart       leave the naru server running (install-windows.ps1 restarts it itself; naru's
#                                first-run "speak to type" step and Settings > Voice run it this way and reread .env)
#
# Only dictation: the desktop screen sends what you say as text. Reading answers aloud is for the
# phone app; Settings > Voice lists voice models that also run without a graphics card.
# Task Scheduler task "naru-voice": current user, at logon, a hidden console running a loop that
# restarts whisper-server when it exits. It listens on 127.0.0.1:3011 only (never the network).
# naru reaches it through VOICE_API_BASE_URL; VOICE_STT_FIT_CONTEXT=1 lets naru shrink whisper's
# 30-second window for short clips (1-8 s: ~11 s -> ~3.5 s on a Ryzen 7 5700X, same text), and
# VOICE_TTS=off tells naru this engine does not read aloud (no read-aloud button).
# Files: %LOCALAPPDATA%\naru\voice (about 600 MB, mostly the model), logs: %LOCALAPPDATA%\naru\logs.
param(
  [Parameter(Position = 0)][string]$Command = 'status',
  [string]$Language = 'ko',
  [switch]$NoRestart
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$TaskName = 'naru-voice'
$Port = 3011
$Repo = Split-Path -Parent $PSScriptRoot
$Web = Join-Path $Repo 'apps\web'
$EnvFile = if ($env:NARU_ENV_FILE) { $env:NARU_ENV_FILE } else { Join-Path $Web '.env' }
$Support = Join-Path $env:LOCALAPPDATA 'naru'
$Logs = Join-Path $Support 'logs'
$VoiceDir = Join-Path $Support 'voice'
$Loop = Join-Path $Support 'run-voice.ps1'
$EnvMark = '# naru-voice-windows (dictation engine on this PC)'
$EnvLines = @("VOICE_API_BASE_URL=http://127.0.0.1:$Port/v1", 'VOICE_STT_FIT_CONTEXT=1', 'VOICE_TTS=off')

# whisper.cpp b5907 (= v1.9.6, MIT). The x64 build picks the fastest CPU backend (AVX2, AVX-512...) itself.
$WhisperTag = 'b5907'
$Arm = $env:PROCESSOR_ARCHITECTURE -eq 'ARM64'
$Zip = if ($Arm) {
  @{ Name = 'whisper-bin-win-cpu-arm64.zip'; Sha = '4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd' }
} else {
  @{ Name = 'whisper-bin-x64.zip'; Sha = 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b' }
}
# large-v3-turbo, 5-bit: the same model as the Mac voice server, a third of the size; Korean measured exact.
$Model = @{ Name = 'ggml-large-v3-turbo-q5_0.bin'; Sha = '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2' }
$BinDir = Join-Path $VoiceDir "whisper-$WhisperTag"
$ServerExe = Join-Path $BinDir 'Release\whisper-server.exe'
$ModelPath = Join-Path $VoiceDir $Model.Name

function Say($text) { Write-Output "== $text" }
# naru's server reads `== step <name>` lines to show where an install is (voice-setup.ts).
function Step($name) { Write-Output "== step $name" }

# curl.exe ships with Windows 10 1803+. Downloads go to a file and are checked before use.
function Get-Checked($url, $dest, $sha) {
  if ((Test-Path $dest) -and ((Get-FileHash $dest -Algorithm SHA256).Hash -eq $sha.ToUpper())) { return }
  $part = "$dest.part"
  & curl.exe -fsSL --retry 3 -o $part $url
  if ($LASTEXITCODE -ne 0) { throw "download failed: $url" }
  $got = (Get-FileHash $part -Algorithm SHA256).Hash
  if ($got -ne $sha.ToUpper()) { Remove-Item -Force $part; throw "checksum mismatch for $url (got $got)" }
  Move-Item -Force $part $dest
}

function Health {
  try { return (Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 3).StatusCode -eq 200 } catch { return $false }
}

function Stop-Voice {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.CommandLine -like "*$Loop*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Get-CimInstance Win32_Process -Filter "Name='whisper-server.exe'" |
    Where-Object { $_.ExecutablePath -like "$VoiceDir*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Read-EnvLines { if (Test-Path $EnvFile) { return @(Get-Content $EnvFile) } else { return @() } }

# Returns $true when .env changed (the naru server must restart to read it).
function Add-EnvLines {
  $lines = Read-EnvLines
  $current = $lines | Where-Object { $_ -match '^VOICE_API_BASE_URL=' } | Select-Object -First 1
  if ($current) {
    if ($current -ne "VOICE_API_BASE_URL=http://127.0.0.1:$Port/v1") {
      Write-Output "  .env already has $current - left as it is (naru keeps using that voice backend)."
    }
    return $false
  }
  if (-not (Test-Path $EnvFile)) { throw "$EnvFile is missing: install the naru server first (scripts\naru-server-windows.ps1 install)." }
  Add-Content -Path $EnvFile -Encoding ascii -Value (@($EnvMark) + $EnvLines)
  return $true
}

# Removes only the mark and the exact lines this script wrote.
function Remove-EnvLines {
  $lines = Read-EnvLines
  if ($lines -notcontains $EnvMark) { return $false }
  $keep = $lines | Where-Object { $_ -ne $EnvMark -and $EnvLines -notcontains $_ }
  Set-Content -Path $EnvFile -Encoding ascii -Value $keep
  return $true
}

function Restart-Naru {
  if ($NoRestart) { return }
  $server = Join-Path $PSScriptRoot 'naru-server-windows.ps1'
  if (-not (Get-ScheduledTask -TaskName 'naru' -ErrorAction SilentlyContinue)) {
    Write-Output '  naru server task not found: start naru to use dictation.'
    return
  }
  Say 'restarting the naru server so it reads .env (conversations that were running stop)'
  & $server install
}

function Write-LoopScript {
  New-Item -ItemType Directory -Force -Path $Logs | Out-Null
  # Physical cores, 2..8: whisper gains little from SMT threads.
  $cores = (Get-CimInstance Win32_Processor | Measure-Object -Property NumberOfCores -Sum).Sum
  $threads = [Math]::Max(2, [Math]::Min(8, [int]$cores))
  @"
# Generated by scripts\naru-voice-windows.ps1. Restarts the dictation engine whenever it exits.
`$exe = '$ServerExe'
`$wargs = @('-m', '$ModelPath', '--host', '127.0.0.1', '--port', '$Port', '-l', '$Language', '-t', '$threads', '--inference-path', '/v1/audio/transcriptions')
while (`$true) {
  `$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  Add-Content -Path '$Logs\voice-supervisor.log' -Value "`$stamp starting whisper-server"
  & `$exe @wargs *>> '$Logs\voice.log'
  `$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  Add-Content -Path '$Logs\voice-supervisor.log' -Value "`$stamp whisper-server exited (`$LASTEXITCODE); restarting in 5s"
  Start-Sleep -Seconds 5
}
"@ | Set-Content -Path $Loop -Encoding utf8
}

switch ($Command) {
  'install' {
    if ($Language -notmatch '^[a-z]{2,3}$|^auto$') { throw "-Language must be a language code such as ko, en, ja, or auto (got '$Language')." }
    $busy = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($busy) {
      $owner = (Get-Process -Id $busy[0].OwningProcess -ErrorAction SilentlyContinue).ProcessName
      if ($owner -ne 'whisper-server') { throw "port $Port is used by another program ($owner, pid $($busy[0].OwningProcess))." }
    }
    Step 'prepare'
    New-Item -ItemType Directory -Force -Path $VoiceDir | Out-Null
    Say "dictation engine: whisper.cpp $WhisperTag ($($Zip.Name))"
    $zipPath = Join-Path $VoiceDir $Zip.Name
    Get-Checked "https://github.com/ggml-org/whisper.cpp/releases/download/$WhisperTag/$($Zip.Name)" $zipPath $Zip.Sha
    Stop-Voice
    if (-not (Test-Path $ServerExe)) { Expand-Archive -Force -Path $zipPath -DestinationPath $BinDir }
    if (-not (Test-Path $ServerExe)) { throw "whisper-server.exe is not in $($Zip.Name)" }
    Step 'download'
    Say "speech model: $($Model.Name) (574 MB, once)"
    Get-Checked "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$($Model.Name)" $ModelPath $Model.Sha
    Step 'start'
    Write-LoopScript
    $action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$Loop`"" -WorkingDirectory $VoiceDir
    $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName $TaskName
    $up = $false
    for ($i = 0; $i -lt 60 -and -not $up; $i++) { Start-Sleep -Seconds 1; $up = Health }
    if (-not $up) { throw "dictation engine did not answer on 127.0.0.1:$Port; see $Logs\voice.log" }
    Write-Output "dictation engine answering on 127.0.0.1:$Port (language $Language)"
    if (Add-EnvLines) { Write-Output "  added VOICE_API_BASE_URL to $EnvFile"; Restart-Naru }
  }
  'uninstall' {
    Stop-Voice
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item -Force $Loop -ErrorAction SilentlyContinue
    Write-Output "removed task $TaskName (the download stays in $VoiceDir; delete that folder to free the space)"
    if (Remove-EnvLines) { Write-Output "  removed naru's voice lines from $EnvFile"; Restart-Naru }
  }
  'status' {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($task) { Write-Output "task $TaskName : $($task.State)" } else { Write-Output "task $TaskName not registered" }
    Write-Output ("engine on 127.0.0.1:${Port}: " + $(if (Health) { 'answering' } else { 'not answering' }))
    $line = Read-EnvLines | Where-Object { $_ -match '^VOICE_API_BASE_URL=' } | Select-Object -First 1
    Write-Output ("naru .env: " + $(if ($line) { $line } else { 'no VOICE_API_BASE_URL (dictation off)' }))
  }
  default { Get-Content $PSCommandPath -TotalCount 7 | Select-Object -Skip 1 }
}
