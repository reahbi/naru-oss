# naru deck helper (docs/specs/deck.md section 9.3): install for the signed-in user, from an elevated PowerShell:
#   powershell -NoProfile -ExecutionPolicy Bypass -File install-helper.ps1 [-User <name>]
# Copies the helper into Program Files (only administrators can change it there), registers the
# logon task "naru-deck-helper" (highest privileges, hidden) and starts it now.
param([string]$User = $env:USERNAME)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$dest = Join-Path $env:ProgramFiles 'naru-deck'

# Stop a running helper before replacing its files.
Stop-ScheduledTask -TaskName 'naru-deck-helper' -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -match 'naru-deck-helper\.ps1' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }

New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item (Join-Path $here 'naru-deck-helper.ps1'), (Join-Path $here 'run-helper.vbs') $dest -Force
Write-Output "[deck] helper in $dest"

$principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Highest
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $User
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$dest\run-helper.vbs`""
Register-ScheduledTask -TaskName 'naru-deck-helper' -Description 'naru deck: window switching and Win+D as administrator (only those)' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName 'naru-deck-helper'
Write-Output '[deck] task naru-deck-helper registered and started'
