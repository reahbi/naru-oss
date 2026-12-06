# naru deck "open or bring forward" (docs/specs/deck.md §9.1), Windows side.
# If a window of the program is already open, bring its most recent one forward
# (restore it if minimized); if that window is already in front, or none is open, start the program.
# -OnlyFront (window keys, section 9.2): bring forward only, never start; prints none when no window is open.
# -Title limits it to the window with exactly that title (KakaoTalk: the main window, not a chat room);
# when that window is hidden (closed to the tray) starting the program shows it again.
# Prints one word: front | front-refused | opened | none.
param([Parameter(Mandatory = $true)][string]$Exe, [switch]$OnlyFront, [string]$Title = '')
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

$exe = $Exe.Trim().Trim('"')
$name = [IO.Path]::GetFileNameWithoutExtension($exe)
$pids = @(Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
if ($pids.Count -gt 0) {
  $h = [NaruFront]::Find([int[]]$pids, $Title.Trim())
  # Only without -Title: with one, the named window is found even when minimized (and this could open a chat room).
  if ($h -eq [IntPtr]::Zero -and -not $Title.Trim() -and [NaruFront]::RestoreIconic([int[]]$pids)) { Start-Sleep -Milliseconds 300; $h = [NaruFront]::Find([int[]]$pids, $Title.Trim()) }
  if ($h -ne [IntPtr]::Zero -and $h -ne [NaruFront]::GetForegroundWindow()) {
    if ([NaruFront]::Front($h)) { 'front' } else { 'front-refused' }
    exit 0
  }
  if ($OnlyFront -and $h -ne [IntPtr]::Zero) { 'front'; exit 0 }
}
if ($OnlyFront) { 'none'; exit 0 }
# Start it in its own folder, as a shortcut does (never in the plugin folder: see front.js).
$folder = Split-Path $exe -Parent
if (-not $folder -or -not (Test-Path $folder)) { $folder = $env:USERPROFILE }
Start-Process -FilePath $exe -WorkingDirectory $folder
'opened'
