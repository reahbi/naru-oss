# naru deck "desktop" key (docs/specs/deck.md section 9.3), Windows side.
# Asks Explorer to toggle the desktop (what Win+D does). Typed Win+D from Elgato is dropped by
# Windows while an administrator window is in front; Explorer itself is not stopped by that.
$ErrorActionPreference = 'Stop'
(New-Object -ComObject Shell.Application).ToggleDesktop()
'desktop'
