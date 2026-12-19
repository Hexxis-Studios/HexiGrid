param([Parameter(Mandatory = $true)][string]$OutputPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
. (Join-Path $PSScriptRoot 'desktop-focus.ps1')
$screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
$monitors = @(Get-HexiGridMonitors)
# The composed desktop is opaque. Keep all RGB pixels without encoding an alpha channel.
$bitmap = [System.Drawing.Bitmap]::new($screen.Width, $screen.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$stream = $null
try {
  $cursor = New-Object HexiGridCursorCapture+CURSORINFO
  $cursor.cbSize = [Runtime.InteropServices.Marshal]::SizeOf($cursor)
  # If the desktop changed during the read, replace both pixels and metadata once.
  # Never refresh the observation under an existing image or retry an action.
  for ($attempt = 0; $attempt -lt 2; $attempt++) {
    $observation = Get-HexiGridObservation
    $graphics.CopyFromScreen($screen.Left, $screen.Top, 0, 0, $bitmap.Size)
    $hasCursor = [HexiGridCursorCapture]::GetCursorInfo([ref]$cursor)
    $guardFailure = Get-HexiGridObservationFailure $observation
    if (-not $guardFailure) { break }
    $observation = $null
  }
  if ($hasCursor -and ($cursor.flags -band [HexiGridCursorCapture]::CURSOR_SHOWING)) {
    $icon = New-Object HexiGridCursorCapture+ICONINFO
    $hotX = 0; $hotY = 0
    if ([HexiGridCursorCapture]::GetIconInfo($cursor.hCursor, [ref]$icon)) {
      $hotX = $icon.xHotspot; $hotY = $icon.yHotspot
      if ($icon.hbmMask -ne [IntPtr]::Zero) { [void][HexiGridCursorCapture]::DeleteObject($icon.hbmMask) }
      if ($icon.hbmColor -ne [IntPtr]::Zero) { [void][HexiGridCursorCapture]::DeleteObject($icon.hbmColor) }
    }
    $device = $graphics.GetHdc()
    try { [void][HexiGridCursorCapture]::DrawIconEx($device, $cursor.ptScreenPos.X - $screen.Left - $hotX, $cursor.ptScreenPos.Y - $screen.Top - $hotY, $cursor.hCursor, 0, 0, 0, [IntPtr]::Zero, [HexiGridCursorCapture]::DI_NORMAL) }
    finally { $graphics.ReleaseHdc($device) }
  }
  $stream = New-Object System.IO.FileStream($OutputPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
  $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  $stream.Flush()
  @{
    bounds = @{ x = $screen.Left; y = $screen.Top; width = $screen.Width; height = $screen.Height; monitors = $monitors }
    window = $observation.window
    keyboard = $observation.keyboard
    inputTick = $observation.inputTick
    guardFailure = $guardFailure
    cursor = if ($hasCursor) { @{ x = $cursor.ptScreenPos.X; y = $cursor.ptScreenPos.Y } }
  } | ConvertTo-Json -Compress -Depth 5
} finally {
  if ($stream) { $stream.Dispose() }
  if ($graphics) { $graphics.Dispose() }
  if ($bitmap) { $bitmap.Dispose() }
}
