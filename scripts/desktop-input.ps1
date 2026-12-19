param([Parameter(Mandatory = $true)][string]$InputPath)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'desktop-focus.ps1')
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class HexiGridNativeInput {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mouse;
    [FieldOffset(0)] public KEYBDINPUT keyboard;
  }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION data; }
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT point, uint flags);
  public static bool HasMonitor(int x, int y) {
    return MonitorFromPoint(new POINT { X=x, Y=y }, 0) != IntPtr.Zero;
  }
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
  public const uint INPUT_MOUSE=0, INPUT_KEYBOARD=1;
  public const uint LEFTDOWN=0x0002, LEFTUP=0x0004, RIGHTDOWN=0x0008, RIGHTUP=0x0010, MIDDLEDOWN=0x0020, MIDDLEUP=0x0040, KEYUP=0x0002, UNICODE=0x0004, MOUSEWHEEL=0x0800;

  public static uint Click(uint down, uint up) {
    INPUT[] inputs = new INPUT[2];
    inputs[0].type=INPUT_MOUSE; inputs[0].data.mouse.dwFlags=down;
    inputs[1].type=INPUT_MOUSE; inputs[1].data.mouse.dwFlags=up;
    return SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
  }
  public static uint Press(ushort key) {
    INPUT[] inputs = new INPUT[2];
    inputs[0].type=INPUT_KEYBOARD; inputs[0].data.keyboard.wVk=key;
    inputs[1].type=INPUT_KEYBOARD; inputs[1].data.keyboard.wVk=key; inputs[1].data.keyboard.dwFlags=KEYUP;
    return SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
  }
  public static uint TypeText(string text) {
    INPUT[] inputs = new INPUT[text.Length * 2];
    for (int i=0; i<text.Length; i++) {
      inputs[i*2].type=INPUT_KEYBOARD; inputs[i*2].data.keyboard.wScan=text[i]; inputs[i*2].data.keyboard.dwFlags=UNICODE;
      inputs[i*2+1].type=INPUT_KEYBOARD; inputs[i*2+1].data.keyboard.wScan=text[i]; inputs[i*2+1].data.keyboard.dwFlags=UNICODE | KEYUP;
    }
    return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
  }
  public static uint Scroll(int steps) {
    INPUT[] inputs = new INPUT[1];
    inputs[0].type=INPUT_MOUSE; inputs[0].data.mouse.mouseData=unchecked((uint)(steps * 120)); inputs[0].data.mouse.dwFlags=MOUSEWHEEL;
    return SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
  }
}
'@
$input = Get-Content -LiteralPath $InputPath -Raw -Encoding UTF8 | ConvertFrom-Json
function Stop-StaleDesktopInput([string]$Reason) {
  [Console]::Out.WriteLine((@{ok=$false;code='DESKTOP_FOCUS_CHANGED';reason=$Reason} | ConvertTo-Json -Compress))
  exit 0
}
function Get-EditAtPoint($Cursor) {
  try {
    $point = [System.Windows.Point]::new($Cursor.X, $Cursor.Y)
    $element = [System.Windows.Automation.AutomationElement]::FromPoint($point)
    $current = $element.Current
    if ($current.ControlType -ne [System.Windows.Automation.ControlType]::Edit -or
        $current.IsPassword -or $current.IsOffscreen -or -not $current.IsEnabled) { return $null }
    return ($element.GetRuntimeId() -join ':')
  } catch { return $null }
}
$target = $input.target
if (-not $target.window) { Stop-StaleDesktopInput 'window_unavailable' }
if ($null -eq $target.inputTick -or $target.inputTick -lt 0) { Stop-StaleDesktopInput 'input_unavailable' }
if ($target.inputTick -ne [HexiGridDesktopFocus]::LastInputTick()) { Stop-StaleDesktopInput 'input_changed' }
if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $target.expiresAt) { Stop-StaleDesktopInput 'expired' }
if ($input.kind -in 'key.press','text.type' -and -not $target.keyboard) { Stop-StaleDesktopInput 'keyboard_unavailable' }
if ($input.kind -in 'mouse.move','mouse.click','mouse.scroll') {
  Add-Type -AssemblyName System.Windows.Forms
  $screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
  if (-not (Test-HexiGridMonitors $target.bounds.monitors)) { Stop-StaleDesktopInput 'displays_changed' }
  if ($screen.Left -ne $target.bounds.x -or $screen.Top -ne $target.bounds.y -or
      $screen.Width -ne $target.bounds.width -or $screen.Height -ne $target.bounds.height) { Stop-StaleDesktopInput 'displays_changed' }
  if ($input.kind -eq 'mouse.move' -and -not [HexiGridNativeInput]::HasMonitor([int]$input.x, [int]$input.y)) {
    Stop-StaleDesktopInput 'outside_display'
  }
}
$before = New-Object HexiGridNativeInput+POINT
$after = New-Object HexiGridNativeInput+POINT
if (-not [HexiGridNativeInput]::GetCursorPos([ref]$before)) { throw 'Windows could not read the current cursor position.' }
$clickedEdit = $null
if ($input.kind -in 'mouse.click','mouse.scroll') {
  if (-not $target.cursor -or $target.cursor.x -ne $before.X -or $target.cursor.y -ne $before.Y) { Stop-StaleDesktopInput 'cursor_changed' }
  if ($input.kind -eq 'mouse.click' -and $input.button -eq 'left') { $edit = Get-EditAtPoint $before }
}
$guardFailure = Get-HexiGridObservationFailure $target $target.expiresAt
if ($guardFailure) { Stop-StaleDesktopInput $guardFailure }
# Resolving UI Automation focus can take time. Recheck the cursor after that lookup.
if ($input.kind -in 'mouse.click','mouse.scroll') {
  if (-not [HexiGridNativeInput]::GetCursorPos([ref]$before) -or
      $target.cursor.x -ne $before.X -or $target.cursor.y -ne $before.Y) { Stop-StaleDesktopInput 'cursor_changed' }
}
if ($target.inputTick -ne [HexiGridDesktopFocus]::LastInputTick()) { Stop-StaleDesktopInput 'input_changed' }
if ($target.window -ne [HexiGridDesktopFocus]::Current()) { Stop-StaleDesktopInput 'window_changed' }
if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $target.expiresAt) { Stop-StaleDesktopInput 'expired' }
$eventsSent = 0
$inputTick = $null
switch ([string]$input.kind) {
  'mouse.move' {
    if (-not [HexiGridNativeInput]::SetCursorPos([int]$input.x, [int]$input.y)) { throw 'Windows refused the cursor move.' }
    $inputTick = [HexiGridDesktopFocus]::LastInputTick()
    if (-not [HexiGridNativeInput]::GetCursorPos([ref]$after) -or $after.X -ne [int]$input.x -or $after.Y -ne [int]$input.y) { throw 'Windows did not apply the cursor move.' }
    # Only the immediate move tick can authorize chaining. Never adopt a later input event.
    $target.inputTick = $inputTick
    $guardFailure = Get-HexiGridObservationFailure $target $target.expiresAt
  }
  'mouse.click' {
    $down = 0; $up = 0
    if ($input.button -eq 'left') { $down=[HexiGridNativeInput]::LEFTDOWN; $up=[HexiGridNativeInput]::LEFTUP }
    elseif ($input.button -eq 'right') { $down=[HexiGridNativeInput]::RIGHTDOWN; $up=[HexiGridNativeInput]::RIGHTUP }
    elseif ($input.button -eq 'middle') { $down=[HexiGridNativeInput]::MIDDLEDOWN; $up=[HexiGridNativeInput]::MIDDLEUP }
    else { throw 'Unsupported mouse button.' }
    $eventsSent = [HexiGridNativeInput]::Click($down, $up)
    $clickTick = [HexiGridDesktopFocus]::LastInputTick()
    if ($eventsSent -ne 2) { throw "Windows accepted only $eventsSent of 2 mouse events." }
    if ($edit) {
      # Give the clicked control time to take focus. Never follow a redirect or dialog.
      for ($attempt = 0; $attempt -lt 4; $attempt++) {
        Start-Sleep -Milliseconds 30
        $window = [HexiGridDesktopFocus]::Current()
        if (-not $window -or ($window -replace ':[^:]+$','') -ne ($target.window -replace ':[^:]+$','') -or
            $clickTick -lt 0 -or $clickTick -ne [HexiGridDesktopFocus]::LastInputTick()) { break }
        if ($edit -eq (Get-HexiGridKeyboardTarget) -and $edit -eq (Get-EditAtPoint $before) -and
            $window -eq [HexiGridDesktopFocus]::Current()) {
          $clickedEdit = @{ window = $window; keyboard = $edit; inputTick = $clickTick }
          break
        }
      }
    }
  }
  'mouse.scroll' {
    $eventsSent = [HexiGridNativeInput]::Scroll([int]$input.steps)
    if ($eventsSent -ne 1) { throw "Windows accepted only $eventsSent of 1 scroll event." }
  }
  'key.press' {
    $eventsSent = [HexiGridNativeInput]::Press([UInt16]$input.keyCode)
    if ($eventsSent -ne 2) { throw "Windows accepted only $eventsSent of 2 keyboard events." }
  }
  'text.type' {
    $eventsSent = [HexiGridNativeInput]::TypeText([string]$input.text)
    $expected = ([string]$input.text).Length * 2
    if ($eventsSent -ne $expected) { throw "Windows accepted only $eventsSent of $expected text events." }
  }
  default { throw 'Unsupported computer input.' }
}
if (-not [HexiGridNativeInput]::GetCursorPos([ref]$after)) { throw 'Windows could not verify the cursor position after input.' }
if ($before.X -ne $after.X -or $before.Y -ne $after.Y -or
    ($clickedEdit -and $clickTick -ne [HexiGridDesktopFocus]::LastInputTick())) { $clickedEdit = $null }
[pscustomobject]@{
  ok = $true
  kind = [string]$input.kind
  eventsSent = $eventsSent
  cursorBefore = @{ x = $before.X; y = $before.Y }
  cursorAfter = @{ x = $after.X; y = $after.Y }
  inputTick = $inputTick
  guardFailure = $guardFailure
  clickedEdit = $clickedEdit
} | ConvertTo-Json -Compress
