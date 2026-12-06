# naru deck helper (docs/specs/deck.md section 9.3): window switching and Win+D for the deck,
# run as administrator at logon (task "naru-deck-helper", highest privileges, hidden).
#
# Why: some desktop apps run as administrator. While an elevated window is in front, Windows drops typed keys
# from normal programs (Elgato's Win+D) and refuses their window switches (the plugin's front.ps1,
# naru's own focus). An administrator process is not stopped by that.
#
# What it does, and only this: the plugin (normal rights) writes a request file into
# %LOCALAPPDATA%\naru\deck-helper\ ("front<TAB>program name<TAB>window title" or "desktop"),
# the helper brings that program's window forward or sends Win+D, writes "<request>.res" with
# one word (front | front-refused | none | desktop) and deletes the request. It never starts a
# program (that stays with the plugin, so nothing opens as administrator) and never runs text
# from a request. Lives in Program Files, so only an administrator can change it.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class NaruFront {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr h, bool altTab);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public MOUSEINPUT mi; }

  static HashSet<uint> Set(int[] pids) { var set = new HashSet<uint>(); foreach (var p in pids) set.Add((uint)p); return set; }

  // The taskbar's rule: a visible, titled window that is either unowned and not a tool window,
  // or marked WS_EX_APPWINDOW. Old VB6 programs keep their real form owned by a
  // hidden-looking ThunderRT6Main tool window, so "unowned only" missed them.
  // Top-level windows come in Z order, so the first match is the one used last.
  public static IntPtr Find(int[] pids, string title) {
    var set = Set(pids);
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!set.Contains(pid) || !IsWindowVisible(h) || GetWindowTextLength(h) == 0) return true;
      int ex = GetWindowLong(h, -20);
      bool app = (ex & 0x40000) != 0, tool = (ex & 0x80) != 0, owned = GetWindow(h, 4) != IntPtr.Zero;
      if (!app && (owned || tool)) return true;
      if (title.Length > 0) { var t = new StringBuilder(512); GetWindowText(h, t, 512); if (t.ToString() != title) return true; }
      int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true; // other desktop / hidden
      found = h; return false;
    }, IntPtr.Zero);
    return found;
  }

  // Minimized with the form hidden (VB6 may minimize its owner window instead): restore what is iconic.
  public static bool RestoreIconic(int[] pids) {
    var set = Set(pids);
    bool any = false;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (set.Contains(pid) && IsWindowVisible(h) && IsIconic(h)) { ShowWindow(h, 9); any = true; }
      return true;
    }, IntPtr.Zero);
    return any;
  }

  public static bool Front(IntPtr h) {
    IntPtr owner = GetWindow(h, 4);
    if (owner != IntPtr.Zero && IsIconic(owner)) ShowWindow(owner, 9);
    if (IsIconic(h)) ShowWindow(h, 9);
    // Windows lets only the process that got the last input take the foreground; an empty
    // mouse input makes that us (the same trick PowerToys uses).
    var input = new INPUT[] { new INPUT { type = 0 } };
    SendInput(1, input, Marshal.SizeOf(typeof(INPUT)));
    SetForegroundWindow(h);
    if (GetForegroundWindow() == h) return true;
    // Second way: share the input state of the window in front for a moment.
    IntPtr fg = GetForegroundWindow();
    uint ignored;
    uint fgThread = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out ignored);
    uint me = GetCurrentThreadId();
    if (fgThread != 0 && fgThread != me) AttachThreadInput(me, fgThread, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    if (fgThread != 0 && fgThread != me) AttachThreadInput(me, fgThread, false);
    if (GetForegroundWindow() == h) return true;
    // Last way: what Alt+Tab does.
    SwitchToThisWindow(h, true);
    Thread.Sleep(150);
    return GetForegroundWindow() == h;
  }
}
'@

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NaruKeys {
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  static INPUT Key(ushort vk, bool up) { var i = new INPUT { type = 1 }; i.u.ki.vk = vk; i.u.ki.flags = up ? 2u : 0u; return i; }
  // Win+D as if typed: from an administrator process Windows does not drop it.
  public static uint WinD() {
    var keys = new INPUT[] { Key(0x5B, false), Key(0x44, false), Key(0x44, true), Key(0x5B, true) };
    return SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(INPUT)));
  }
  public static uint ForegroundPid() { uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); return pid; }
}
'@

$dir = Join-Path $env:LOCALAPPDATA 'naru\deck-helper'
New-Item -ItemType Directory -Force $dir | Out-Null
$alive = Join-Path $dir 'alive'
$log = Join-Path $dir 'helper.log'
function Note($text) {
  try {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 256KB) { Move-Item $log "$log.1" -Force }
    Add-Content $log ((Get-Date).ToString('s') + ' ' + $text)
  } catch {}
}

function Handle($line) {
  $parts = $line -split "`t"
  if ($parts[0] -eq 'desktop') { [void][NaruKeys]::WinD(); return 'desktop' }
  if ($parts[0] -ne 'front' -or $parts.Count -lt 2) { return 'bad' }
  # A program name only: no folders, no extension (the request never names a file to run).
  $name = [IO.Path]::GetFileNameWithoutExtension(($parts[1] -replace '[\\/]', '/').Split('/')[-1].Trim('"'))
  $title = if ($parts.Count -ge 3) { $parts[2].Trim() } else { '' }
  $pids = @(Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  if ($pids.Count -eq 0) { return 'none' }
  $h = [NaruFront]::Find([int[]]$pids, $title)
  if ($h -eq [IntPtr]::Zero -and -not $title -and [NaruFront]::RestoreIconic([int[]]$pids)) { Start-Sleep -Milliseconds 300; $h = [NaruFront]::Find([int[]]$pids, $title) }
  if ($h -eq [IntPtr]::Zero) { return 'none' }
  if ($h -eq [NaruFront]::GetForegroundWindow()) { return 'front' }
  if ([NaruFront]::Front($h)) { return 'front' } else { return 'front-refused' }
}

Note 'started'
# A cheap look every 80 ms (FileSystemWatcher.WaitForChanged did not wake for renamed files here).
$beat = [DateTime]::MinValue
while ($true) {
  if (([DateTime]::UtcNow - $beat).TotalSeconds -ge 5) { $beat = [DateTime]::UtcNow; Set-Content $alive $beat.ToString('o') }
  foreach ($path in [IO.Directory]::GetFiles($dir, '*.req')) {
    $result = 'error'
    try {
      $line = ([IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)).Trim()
      $result = Handle $line
      Note ($result + ' ' + ($line -split "`t")[0])
    } catch { Note ('error ' + $_.Exception.Message) }
    try { [IO.File]::WriteAllText(($path -replace '\.req$', '.res'), $result) } catch {}
    Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 80
}
