' naru deck helper: start naru-deck-helper.ps1 with no window (docs/specs/deck.md section 9.3).
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & here & "\naru-deck-helper.ps1""", 0, False
