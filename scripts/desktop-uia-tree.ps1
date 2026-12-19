function Test-Pattern($Element, $Pattern) {
  try { return $null -ne $Element.GetCurrentPattern($Pattern) } catch { return $false }
}
function Test-ValueWritable($Element) {
  try { return -not $Element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.IsReadOnly } catch { return $false }
}
function Limit-Text([string]$Value, [int]$Length) {
  if ($null -eq $Value) { return '' }
  $clean = ($Value -replace '[\x00-\x1f\x7f]', ' ').Trim()
  if ($clean.Length -gt $Length) { return $clean.Substring(0, $Length) }
  return $clean
}
function Get-Node($Element, [int]$Depth) {
  try {
    $current = $Element.Current
    if ($current.IsOffscreen -or -not $current.IsEnabled) { return $null }
    if ($current.IsPassword) { return $null }
    $runtime = @($Element.GetRuntimeId() | ForEach-Object { [int]$_ })
    if ($runtime.Count -lt 1 -or $runtime.Count -gt 16) { return $null }
    $bounds = $current.BoundingRectangle
    if ($bounds.IsEmpty -or $bounds.Width -le 0 -or $bounds.Height -le 0) { return $null }
    return [ordered]@{
      runtimeId = $runtime
      name = Limit-Text ([string]$current.Name) 160
      exactName = [string]::Equals($current.Name, (Limit-Text ([string]$current.Name) 160), [StringComparison]::Ordinal)
      automationId = Limit-Text ([string]$current.AutomationId) 100
      controlType = [string]$current.ControlType.ProgrammaticName
      bounds = Get-HexiGridPixelBounds $bounds
      enabled = [bool]$current.IsEnabled
      supports = @{
        setValue = (Test-ValueWritable $Element)
        toggle = (Test-Pattern $Element ([System.Windows.Automation.TogglePattern]::Pattern))
        invoke = ($current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
          (Test-Pattern $Element ([System.Windows.Automation.InvokePattern]::Pattern)))
      }
      depth = $Depth
    }
  } catch { return $null }
}

function Get-HexiGridUiaControls($Root, $Observation = $null) {
  # The first UIA request can start the Chromium accessibility provider.
  # Re-read a small, empty shell only. Never replay an action or extend a lease.
  $tree = Read-HexiGridUiaTree $Root
  if ($Root.Current.ClassName -notlike 'Chrome_WidgetWin*') { return $tree }
  foreach ($delay in 180, 420, 650) {
    if ($tree.truncated -or $tree.controls.Count -gt 24) { break }
    foreach ($node in $tree.controls) {
      if ($node.supports.invoke -or $node.supports.toggle -or $node.supports.setValue) { return $tree }
    }
    Start-Sleep -Milliseconds $delay
    if ($null -ne $Observation -and -not (Test-HexiGridObservation $Observation)) { break }
    $tree = Read-HexiGridUiaTree $Root
  }
  return $tree
}

function Read-HexiGridUiaTree($Root) {
  # Electron can place the document itself eight levels down. Limit total work
  # independently of response size so pane wrappers cannot crowd out buttons.
  $queue = [System.Collections.Generic.Queue[object]]::new()
  $queue.Enqueue(@{ element = $Root; depth = 0 })
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $actions = [System.Collections.Generic.List[object]]::new()
  $other = [System.Collections.Generic.List[object]]::new()
  $remaining = 1024
  $truncated = $false
  while ($queue.Count -gt 0) {
    $item = $queue.Dequeue()
    if ($item.depth -gt 0) {
      $node = Get-Node $item.element $item.depth
      if ($null -ne $node) {
        if ($node.supports.invoke -or $node.supports.toggle -or $node.supports.setValue) {
          $actions.Add($node)
          if ($actions.Count -ge 128) { $truncated = $true; break }
        } elseif ($other.Count -lt 128) {
          $other.Add($node)
        } else { $truncated = $true }
      }
    }
    if ($remaining -eq 0) { $truncated = $true; continue }
    try { $child = $walker.GetFirstChild($item.element) } catch { $truncated = $true; continue }
    if ($item.depth -ge 32) {
      if ($null -ne $child) { $truncated = $true }
      continue
    }
    while ($null -ne $child) {
      $queue.Enqueue(@{ element = $child; depth = ($item.depth + 1) })
      $remaining--
      if ($remaining -eq 0) { $truncated = $true; break }
      try { $child = $walker.GetNextSibling($child) } catch { $truncated = $true; break }
    }
  }
  $controls = $actions.ToArray() + $other.ToArray()
  if ($controls.Count -gt 128) { $controls = $controls[0..127]; $truncated = $true }
  return @{ controls = $controls; truncated = $truncated }
}

function Find-HexiGridUiaTarget($Root, [int[]]$RuntimeId) {
  # Resolve only within the observed window. A clipped tree cannot prove uniqueness.
  $condition = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::RuntimeIdProperty, $RuntimeId)
  return ,$Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
}
