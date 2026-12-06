# naru deck: the system volume for knob 4 (docs/specs/deck.md §8), Windows side.
# One long-lived process: reads "get" | "set <0-100>" | "mute" lines on stdin and answers each with
# "vol <0-100> <0|1>" (level, muted) or "err <message>". Core Audio through COM, no extra programs.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float level, Guid context);
  int j();
  int GetMasterVolumeLevelScalar(out float level);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid context);
  int GetMute(out bool mute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int clsCtx, int activationParams, out IAudioEndpointVolume aev); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }
public static class NaruVolume {
  static IAudioEndpointVolume Endpoint() {
    var e = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
    IMMDevice dev; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out dev));
    var id = typeof(IAudioEndpointVolume).GUID; IAudioEndpointVolume v;
    Marshal.ThrowExceptionForHR(dev.Activate(ref id, 23, 0, out v));
    return v;
  }
  public static string State() {
    var v = Endpoint(); float level; bool mute;
    Marshal.ThrowExceptionForHR(v.GetMasterVolumeLevelScalar(out level));
    Marshal.ThrowExceptionForHR(v.GetMute(out mute));
    return "vol " + (int)Math.Round(level * 100) + " " + (mute ? 1 : 0);
  }
  public static string Set(int pct) {
    var v = Endpoint();
    Marshal.ThrowExceptionForHR(v.SetMasterVolumeLevelScalar(Math.Max(0, Math.Min(100, pct)) / 100f, Guid.Empty));
    if (pct > 0) Marshal.ThrowExceptionForHR(v.SetMute(false, Guid.Empty));
    return State();
  }
  public static string ToggleMute() {
    var v = Endpoint(); bool mute;
    Marshal.ThrowExceptionForHR(v.GetMute(out mute));
    Marshal.ThrowExceptionForHR(v.SetMute(!mute, Guid.Empty));
    return State();
  }
}
'@

while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $parts = $line.Trim().Split(' ')
    switch ($parts[0]) {
      'set' { [Console]::Out.WriteLine([NaruVolume]::Set([int]$parts[1])) }
      'mute' { [Console]::Out.WriteLine([NaruVolume]::ToggleMute()) }
      default { [Console]::Out.WriteLine([NaruVolume]::State()) }
    }
  } catch {
    [Console]::Out.WriteLine('err ' + ($_.Exception.Message -replace '\s+', ' '))
  }
  [Console]::Out.Flush()
}
