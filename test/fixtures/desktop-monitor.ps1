param([int]$ScreenIndex)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName PresentationFramework
. (Join-Path $PSScriptRoot '../../scripts/desktop-focus.ps1')
$screens = @([System.Windows.Forms.Screen]::AllScreens | Sort-Object { $_.Bounds.X })
if ($ScreenIndex -ge $screens.Count) { throw 'Missing requested display' }
$area = $screens[$ScreenIndex].WorkingArea
$form = [Windows.Window]::new()
$form.Title = "HexiGrid native test $PID"
$form.Width = 390
$form.Height = 170
$form.Topmost = $true
$panel = [Windows.Controls.StackPanel]::new()
$panel.Margin = 18
$form.Content = $panel
$button = [Windows.Controls.Button]::new()
$button.Content = "Verify $PID"
$button.Height = 36
$entry = [Windows.Controls.TextBox]::new()
[Windows.Automation.AutomationProperties]::SetName($entry, "Input $PID")
$entry.Height = 28
$entry.Margin = [Windows.Thickness]::new(0,20,0,0)
$null = $panel.Children.Add($button)
$null = $panel.Children.Add($entry)
$button.Add_Click({ [Console]::WriteLine('invoked') })
$entry.Add_TextChanged({ if ($entry.Text -ceq "test-$PID") { [Console]::WriteLine('typed') } })
$ready = [Windows.Threading.DispatcherTimer]::new()
$ready.Interval = [TimeSpan]::FromMilliseconds(200)
$helper = [Windows.Interop.WindowInteropHelper]::new($form)
$form.Tag = 0
$ready.Add_Tick({
  $form.Tag++
  if ($form.Tag -eq 1) { $null = $form.Activate() }
  if (-not ([HexiGridDesktopFocus]::Current() -like "${PID}:*:$($helper.Handle.ToInt64()):*")) {
    if ($form.Tag -eq 5) {
      [Console]::Error.WriteLine("Focus required for test window $PID handle $($helper.Handle.ToInt64())")
    }
    return
  }
  $ready.Stop()
  $null = $button.Focus()
  [Console]::WriteLine((@{ pid=$PID; displayX=$area.X; count=$screens.Count; handle=$helper.Handle.ToInt64() } | ConvertTo-Json -Compress))
})
$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromSeconds(60)
$timer.Add_Tick({ $form.Close() })
$timer.Start()
$ready.Start()
$form.Add_Loaded({
  $dpi = [Windows.Media.VisualTreeHelper]::GetDpi($form)
  $form.Left = ($area.X+150)/$dpi.DpiScaleX
  $form.Top = ($area.Y+150)/$dpi.DpiScaleY
  $null = $form.Activate()
})
try { $null = $form.ShowDialog() } finally { $timer.Stop(); $ready.Stop() }
