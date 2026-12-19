param([Parameter(Mandatory = $true)][string]$InputPath)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'desktop-focus.ps1')
. (Join-Path $PSScriptRoot 'desktop-uia-tree.ps1')
$null = Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HexiGridUiaNativeWindow {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
$request = Get-Content -LiteralPath $InputPath -Raw -Encoding UTF8 | ConvertFrom-Json
function Send-Fallback([string]$Reason, [bool]$MayHaveApplied = $false) {
  $result = @{ ok = $false; fallback = 'screenshot-coordinate'; reason = $Reason }
  if ($MayHaveApplied) { $result.mayHaveApplied = $true }
  [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress -Depth 8))
}
function Get-ForegroundRoot {
  $handle = [HexiGridUiaNativeWindow]::GetForegroundWindow()
  if ($handle -eq [IntPtr]::Zero) { return $null }
  try { $root = [System.Windows.Automation.AutomationElement]::FromHandle($handle) } catch { return $null }
  if ($null -eq $root) { return $null }
  return @{ handle = [int64]$handle.ToInt64(); root = $root }
}
function Test-ActionTarget($Element, $Request) {
  $current = $Element.Current
  $fingerprint = $Request.fingerprint
  if ($null -eq $fingerprint -or $current.IsOffscreen -or -not $current.IsEnabled -or $current.IsPassword -or
      ($Request.requireUniqueName -and -not [string]::Equals($current.Name, $fingerprint.name, [StringComparison]::Ordinal)) -or
      ($Element.GetRuntimeId() -join ',') -ne ($Request.runtimeId -join ',') -or
      (Limit-Text ([string]$current.Name) 160) -cne [string]$fingerprint.name -or
      (Limit-Text ([string]$current.AutomationId) 100) -cne [string]$fingerprint.automationId -or
      [string]$current.ControlType.ProgrammaticName -cne [string]$fingerprint.controlType) { return $false }
  $bounds = Get-HexiGridPixelBounds $current.BoundingRectangle
  foreach ($key in 'x','y','width','height') {
    if ($bounds[$key] -ne $fingerprint.bounds.$key) { return $false }
  }
  return (Test-HexiGridObservation $Request.observation $Request.expiresAt)
}
if ([string]$request.operation -eq 'inspect') {
  $observation = Get-HexiGridObservation
  $active = Get-ForegroundRoot
  if ($null -eq $active) { Send-Fallback 'Windows did not expose an accessible active window.'; exit 0 }
  try {
    $window = $active.root.Current
    $tree = Get-HexiGridUiaControls $active.root $observation
    $controls = $tree.controls
    if ($controls.Count -eq 0) { Send-Fallback 'The active window did not expose usable accessible controls.'; exit 0 }
    if (-not (Test-HexiGridObservation $observation)) {
      Send-Fallback 'Focus or desktop input changed during inspection. Inspect the active window again.'; exit 0
    }
    $result = @{ ok = $true; operation = 'inspect'; windowHandle = $active.handle; observation = $observation; windowName = (Limit-Text ([string]$window.Name) 160); controls = $controls; truncated = $tree.truncated }
    [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress -Depth 12))
    exit 0
  } catch { Send-Fallback 'The active window UI Automation tree could not be read safely.'; exit 0 }
}
if ([string]$request.operation -notin @('toggle', 'set-value', 'invoke')) { Send-Fallback 'That UI Automation operation is not supported.'; exit 0 }
if (-not (Test-HexiGridObservation $request.observation $request.expiresAt)) {
  Send-Fallback 'The active window changed, input occurred or the inspection expired. Inspect it again before acting.'; exit 0
}
$active = Get-ForegroundRoot
if ($null -eq $active -or $active.handle -ne [int64]$request.windowHandle) { Send-Fallback 'The active window changed after inspection. Inspect it again before acting.'; exit 0 }
try {
  $wantedId = (@($request.runtimeId | ForEach-Object { [int]$_ }) -join ',')
  if (-not $wantedId -or $wantedId.Length -gt 160) { Send-Fallback 'The inspected control identifier is invalid.'; exit 0 }
  $matches = Find-HexiGridUiaTarget $active.root $request.runtimeId
  if ($matches.Count -ne 1) { Send-Fallback 'The inspected control is missing or ambiguous. Inspect the active window again.'; exit 0 }
  $element = $matches[0]
  $fingerprint = $request.fingerprint
  $stale = 'The inspected control, focus or input changed. Inspect the active window again.'
  if (-not (Test-ActionTarget $element $request)) { Send-Fallback $stale; exit 0 }
  $changed = $false
  $actionAttempted = $false
  if ([string]$request.operation -eq 'invoke') {
    if ($element.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button) { Send-Fallback 'Only inspected buttons can be invoked.'; exit 0 }
    if ($request.requireUniqueName) {
      # The public inspection is byte-limited. Check for duplicates outside that response as well.
      $byName = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, [string]$fingerprint.name)
      $byType = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
      $condition = [System.Windows.Automation.AndCondition]::new($byName, $byType)
      $buttons = $active.root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
      if ($buttons.Count -ne 1 -or ($buttons[0].GetRuntimeId() -join ',') -ne $wantedId) {
        Send-Fallback 'Button name is missing or ambiguous. Inspect the window and choose a unique targetKey.'; exit 0
      }
    }
    $pattern = $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    if ($null -eq $pattern -or -not (Test-ActionTarget $element $request)) { Send-Fallback $stale; exit 0 }
    $actionAttempted = $true
    $pattern.Invoke()
    [Console]::Out.WriteLine('{"ok":true,"operation":"invoke","verified":true,"dispatched":true}')
    exit 0
  } elseif ([string]$request.operation -eq 'toggle') {
    if (-not (Test-Pattern $element ([System.Windows.Automation.TogglePattern]::Pattern))) { Send-Fallback 'The control no longer supports a toggle action.'; exit 0 }
    $pattern = $element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    $expected = if ($request.expected -eq $true) { [System.Windows.Automation.ToggleState]::On } else { [System.Windows.Automation.ToggleState]::Off }
    $state = $pattern.Current.ToggleState
    if ($state -notin @([System.Windows.Automation.ToggleState]::On, [System.Windows.Automation.ToggleState]::Off)) { Send-Fallback 'Three-state toggles are not changed by this provider.'; exit 0 }
    if (-not (Test-ActionTarget $element $request)) { Send-Fallback $stale; exit 0 }
    if ($state -ne $expected) { $actionAttempted = $true; $pattern.Toggle(); $changed = $true }
    if ($element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -ne $expected) { Send-Fallback 'Windows did not confirm the requested toggle state.' $actionAttempted; exit 0 }
  } else {
    if (-not (Test-ValueWritable $element)) { Send-Fallback 'The control no longer supports a writable value action.'; exit 0 }
    $pattern = $element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    if ($pattern.Current.IsReadOnly -or -not (Test-ActionTarget $element $request)) { Send-Fallback $stale; exit 0 }
    $actionAttempted = $true; $pattern.SetValue([string]$request.value); $changed = $true
    if ($element.Current.IsPassword) { Send-Fallback 'The field became sensitive. Inspect the active window again.' $actionAttempted; exit 0 }
    if ($element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -cne [string]$request.value) { Send-Fallback 'Windows did not confirm the requested text.' $actionAttempted; exit 0 }
  }
  $result = @{ ok = $true; operation = [string]$request.operation; verified = $true; changed = $changed }
  [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress -Depth 4))
} catch { Send-Fallback 'The active UI Automation action could not be verified.' $actionAttempted }
