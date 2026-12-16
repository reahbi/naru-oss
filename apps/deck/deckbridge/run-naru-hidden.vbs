' naru deck (M15): start the patched DeckBridge with no window (closing a console window stops it),
' then make sure the Elgato app runs: swapping DeckBridge can take it down, and DeckBridge does not relaunch it.
' Runs run-naru.cmd from this script's own folder, so the folder can live under any user.
' The stock DeckBridge from the Run key can start after this task on a slow logon; it then wins the
' single-instance check (the deck falls back to 8 keys, DeckBridge text widgets and a squeezed strip).
' So for a few minutes after start, whenever the patched one (tjs.exe) is not running: the stock one
' won, or nothing runs: run-naru.cmd swaps it in again (at most 3 times).
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
Set wmi = GetObject("winmgmts:")
here = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "cmd /c """ & here & "\run-naru.cmd"""
sh.Run cmd, 0, False
WScript.Sleep 10000
Set procs = wmi.ExecQuery("select * from Win32_Process where Name='StreamDeck.exe'")
If procs.Count = 0 Then sh.Run """C:\Program Files\Elgato\StreamDeck\StreamDeck.exe"" --runinbk", 1, False

swaps = 0
For i = 1 To 36
  WScript.Sleep 5000
  Set patched = wmi.ExecQuery("select * from Win32_Process where Name='tjs.exe'")
  If patched.Count = 0 And swaps < 3 Then
    swaps = swaps + 1
    sh.Run cmd, 0, False
    WScript.Sleep 10000
    Set procs = wmi.ExecQuery("select * from Win32_Process where Name='StreamDeck.exe'")
    If procs.Count = 0 Then sh.Run """C:\Program Files\Elgato\StreamDeck\StreamDeck.exe"" --runinbk", 1, False
  End If
Next
