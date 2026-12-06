' naru deck (M15): start the patched DeckBridge with no window (closing a console window stops it),
' then make sure the Elgato app runs: swapping DeckBridge can take it down, and DeckBridge does not relaunch it.
' Runs run-naru.cmd from this script's own folder, so the folder can live under any user.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
sh.Run "cmd /c """ & here & "\run-naru.cmd""", 0, False
WScript.Sleep 10000
Set procs = GetObject("winmgmts:").ExecQuery("select * from Win32_Process where Name='StreamDeck.exe'")
If procs.Count = 0 Then sh.Run """C:\Program Files\Elgato\StreamDeck\StreamDeck.exe"" --runinbk", 1, False
