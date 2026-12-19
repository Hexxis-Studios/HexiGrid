# Identify targets without reading names, window titles or field contents.
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class HexiGridDesktopFocus {
  [StructLayout(LayoutKind.Sequential)] struct GUI {
    public int size, flags;
    public IntPtr active, focus, capture, menuOwner, moveSize, caret;
    public int left, top, right, bottom;
  }
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint size, time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO input);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUI gui);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  public static void UsePhysicalPixels() {
    if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero &&
        SetThreadDpiAwarenessContext(new IntPtr(-3)) == IntPtr.Zero)
      throw new InvalidOperationException("Windows could not enable per-monitor desktop coordinates.");
  }
  public static long LastInputTick() {
    LASTINPUTINFO input = new LASTINPUTINFO { size = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
    return GetLastInputInfo(ref input) ? (long)input.time : -1;
  }
  public static string Current() {
    IntPtr window = GetForegroundWindow();
    if (window == IntPtr.Zero) return null;
    uint process;
    uint thread = GetWindowThreadProcessId(window, out process);
    GUI gui = new GUI { size = Marshal.SizeOf(typeof(GUI)) };
    if (thread == 0 || !GetGUIThreadInfo(thread, ref gui) || gui.active != window) return null;
    return process + ":" + thread + ":" + window.ToInt64() + ":" + gui.focus.ToInt64();
  }
}
// Compile the cursor and focus interop together to avoid launching a second compiler per frame.
public static class HexiGridCursorCapture {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT ptScreenPos; }
  [StructLayout(LayoutKind.Sequential)] public struct ICONINFO { public bool fIcon; public int xHotspot; public int yHotspot; public IntPtr hbmMask; public IntPtr hbmColor; }
  [DllImport("user32.dll")] public static extern bool GetCursorInfo(ref CURSORINFO info);
  [DllImport("user32.dll")] public static extern bool GetIconInfo(IntPtr icon, out ICONINFO info);
  [DllImport("user32.dll")] public static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int width, int height, uint step, IntPtr brush, uint flags);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr handle);
  public const int CURSOR_SHOWING = 1;
  public const uint DI_NORMAL = 0x0003;
}
'@
[HexiGridDesktopFocus]::UsePhysicalPixels()

function Get-HexiGridMonitors {
  foreach ($display in ([System.Windows.Forms.Screen]::AllScreens | Sort-Object DeviceName)) {
    $rect = $display.Bounds
    @{ x = $rect.Left; y = $rect.Top; width = $rect.Width; height = $rect.Height; primary = $display.Primary }
  }
}

function Test-HexiGridMonitors($Expected) {
  $current = @(Get-HexiGridMonitors)
  if (-not $current.Count -or $current.Count -ne $Expected.Count) { return $false }
  for ($index = 0; $index -lt $current.Count; $index++) {
    foreach ($key in 'x','y','width','height','primary') {
      if ($current[$index][$key] -ne $Expected[$index].$key) { return $false }
    }
  }
  return $true
}

function Get-HexiGridKeyboardTarget {
  try {
    $element = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $element -or $element.Current.IsPassword -or -not $element.Current.IsEnabled) { return $null }
    return ($element.GetRuntimeId() -join ':')
  } catch { return $null }
}

function Get-HexiGridObservation {
  return @{
    inputTick = [HexiGridDesktopFocus]::LastInputTick()
    window = [HexiGridDesktopFocus]::Current()
    keyboard = Get-HexiGridKeyboardTarget
  }
}

function Get-HexiGridPixelBounds($Bounds) {
  # Match Math.round in the bridge, including half-pixels to the left of the primary display.
  return @{
    x = [math]::Floor($Bounds.X + 0.5); y = [math]::Floor($Bounds.Y + 0.5)
    width = [math]::Floor($Bounds.Width + 0.5); height = [math]::Floor($Bounds.Height + 0.5)
  }
}

function Get-HexiGridObservationFailure($Target, [long]$ExpiresAt = [long]::MaxValue) {
  # The session input tick can wrap or go backwards. Any change invalidates the observation.
  if (-not $Target.window) { return 'window_unavailable' }
  if ($null -eq $Target.inputTick -or $Target.inputTick -lt 0) { return 'input_unavailable' }
  if ($ExpiresAt -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { return 'expired' }
  if ($Target.inputTick -ne [HexiGridDesktopFocus]::LastInputTick()) { return 'input_changed' }
  $keyboard = Get-HexiGridKeyboardTarget
  if ($Target.window -ne [HexiGridDesktopFocus]::Current()) { return 'window_changed' }
  if ($Target.inputTick -ne [HexiGridDesktopFocus]::LastInputTick()) { return 'input_changed' }
  if ($Target.keyboard -ne $keyboard) { return 'keyboard_changed' }
  if ($ExpiresAt -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { return 'expired' }
  # Windows PowerShell serializes an implicit no-output result as {} in frame and move JSON.
  return $null
}

function Test-HexiGridObservation($Target, [long]$ExpiresAt = [long]::MaxValue) {
  return -not (Get-HexiGridObservationFailure $Target $ExpiresAt)
}
