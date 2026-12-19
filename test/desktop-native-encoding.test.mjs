import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

function run(t, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    t.diagnostic('native helper ' + child.pid);
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Encoding transport did not exit within ten seconds.')); }, 10000);
    child.stdout.setEncoding('utf8'); child.stdout.on('data', data => { stdout += data; });
    child.stderr.setEncoding('utf8'); child.stderr.on('data', data => { stderr += data; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve({ stdout }) : reject(new Error(`Encoding transport exited ${code}: ${stderr}`)); });
  });
}
test('native input rejects a mismatched foreground before Windows receives input', { skip: process.platform !== 'win32' }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-stale-input-'));
  t.after(() => fs.rm(directory, { recursive:true, force:true }));
  const input = path.join(directory, 'request.json');
  // No valid input kind or key is supplied, even if the focus check regresses.
  await fs.writeFile(input, JSON.stringify({ kind:'invalid', target:{window:'impossible', expiresAt:Date.now()+30000} }));
  const script = path.resolve('scripts','desktop-input.ps1');
  const { stdout } = await run(t, ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-InputPath',input]);
  assert.deepEqual(JSON.parse(stdout), {ok:false, code:'DESKTOP_FOCUS_CHANGED', reason:'input_unavailable'});
});

test('native UI Automation refuses all actions without a live foreground observation', { skip: process.platform !== 'win32' }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-stale-input-'));
  t.after(() => fs.rm(directory, { recursive:true, force:true }));
  const input = path.join(directory, 'request.json');
  for (const operation of ['invoke', 'toggle', 'set-value']) {
    await fs.writeFile(input, JSON.stringify({ operation, windowHandle:0, expiresAt:0 }));
    const { stdout } = await run(t, ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.resolve('scripts','desktop-uia.ps1'),'-InputPath',input]);
    const result = JSON.parse(stdout);
    assert.equal(result.ok, false);
    assert.match(result.reason, /active window changed/);
    assert.equal(result.mayHaveApplied, undefined);
  }
});

test('native UIA discovers and uniquely resolves deeply nested buttons in the running HexiGrid window', {
  skip: process.platform !== 'win32' || !process.env.HEXIGRID_UIA_TEST_PID
}, async t => {
  // Explicit opt-in to read only this shell. Never focus it, invoke controls or log labels.
  const script = `$ErrorActionPreference = 'Stop'
    . ./scripts/desktop-focus.ps1
    . ./scripts/desktop-uia-tree.ps1
    $shell = Get-Process -Id ([int]$env:HEXIGRID_UIA_TEST_PID)
    if ($shell.ProcessName -ne 'HexiGrid' -or $shell.MainWindowHandle -eq [IntPtr]::Zero) { throw 'Expected a visible HexiGrid shell.' }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($shell.MainWindowHandle)
    $tree = Get-HexiGridUiaControls $root
    $buttons = @($tree.controls | Where-Object { $_.supports.invoke -and $_.depth -gt 8 })
    $resolved = 0
    foreach ($button in $buttons) {
      $request = $button | ConvertTo-Json -Depth 8 | ConvertFrom-Json
      $found = Find-HexiGridUiaTarget $root $request.runtimeId
      if ($found.Count -eq 1 -and ($found[0].GetRuntimeId() -join ',') -eq ($button.runtimeId -join ',')) { $resolved++ }
    }
    @{ buttons=$buttons.Count; resolved=$resolved; total=$tree.controls.Count; truncated=$tree.truncated;
       depth=($tree.controls.depth | Measure-Object -Maximum).Maximum; first=$tree.controls[0].supports } | ConvertTo-Json -Compress`;
  const { stdout } = await run(t, ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')]);
  const result = JSON.parse(stdout);
  t.diagnostic(JSON.stringify(result));
  assert.ok(result.total <= 128 && result.depth <= 32);
  assert.ok(result.buttons > 0);
  assert.equal(result.buttons, result.resolved);
  assert.ok(result.first.invoke || result.first.toggle || result.first.setValue);
});

test('native RGB frame retains every pixel and the Windows cursor through PNG transport', { skip: process.platform !== 'win32' }, async t => {
  // Exercise only the capture bitmap and encoder against a shipped image, never the live desktop.
  const source = await fs.readFile(new URL('../scripts/desktop-capture.ps1', import.meta.url), 'utf8');
  const bitmap = source.split(/\r?\n/).find(line => line.startsWith('$bitmap = '));
  const save = source.split(/\r?\n/).find(line => line.trimStart().startsWith('$bitmap.Save('));
  assert.ok(bitmap && save);
  const script = `$ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Windows.Forms
    . ./scripts/desktop-focus.ps1
    function Get-RgbHash($image) {
      $rect = [System.Drawing.Rectangle]::new(0, 0, $image.Width, $image.Height)
      $bits = $image.LockBits($rect, 'ReadOnly', [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
      try {
        $bytes = [byte[]]::new($bits.Stride * $image.Height)
        [Runtime.InteropServices.Marshal]::Copy($bits.Scan0, $bytes, 0, $bytes.Length)
        return [Convert]::ToBase64String([Security.Cryptography.SHA256]::Create().ComputeHash($bytes))
      } finally { $image.UnlockBits($bits) }
    }
    $image = [System.Drawing.Bitmap]::FromFile((Resolve-Path -LiteralPath 'public/icon-512.png'))
    $screen = $image.Size
    ${bitmap}
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.DrawImageUnscaled($image, 0, 0)
    $before = Get-RgbHash $bitmap
    $device = $graphics.GetHdc()
    try {
      $drawn = [HexiGridCursorCapture]::DrawIconEx($device, 20, 20, [System.Windows.Forms.Cursors]::Arrow.Handle, 0, 0, 0, [IntPtr]::Zero, [HexiGridCursorCapture]::DI_NORMAL)
    } finally { $graphics.ReleaseHdc($device) }
    $graphics.Dispose()
    $stream = [System.IO.MemoryStream]::new()
    ${save}
    $stream.Position = 0
    $decoded = [System.Drawing.Bitmap]::FromStream($stream)
    $withCursor = Get-RgbHash $bitmap
    @{ cursor = $drawn -and $before -ne $withCursor; exact = $withCursor -eq (Get-RgbHash $decoded)
       dimensions = $decoded.Size -eq $screen; pngColorType = $stream.ToArray()[25] } | ConvertTo-Json -Compress
    $decoded.Dispose(); $stream.Dispose(); $bitmap.Dispose(); $image.Dispose()`;
  const { stdout } = await run(t, ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')]);
  assert.deepEqual(JSON.parse(stdout), { cursor: true, exact: true, dimensions: true, pngColorType: 2 });
});

test('a verified Windows observation serializes as null for both native frame and move guards', { skip: process.platform !== 'win32' }, async t => {
  const script = `$ErrorActionPreference = 'Stop'
    . (Resolve-Path -LiteralPath 'scripts/desktop-focus.ps1')
    $observation = Get-HexiGridObservation
    if (-not $observation.window) { Write-Output 'no-window'; exit 0 }
    $failure = Get-HexiGridObservationFailure $observation
    if ($failure) { Write-Output 'unstable'; exit 0 }
    $frame = @{ guardFailure = $failure }
    $move = [pscustomobject]@{ guardFailure = $failure }
    ConvertTo-Json -InputObject @($frame,$move) -Compress`;
  const { stdout } = await run(t, ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')]);
  if (['no-window','unstable'].includes(stdout.trim())) return t.skip('Needs a stable foreground desktop.');
  assert.deepEqual(JSON.parse(stdout), [{ guardFailure: null }, { guardFailure: null }]);
});

test('native desktop rejects stale input ticks and agrees with frame pixels at fractional display scaling', { skip: process.platform !== 'win32' }, async t => {
  // Read only the Windows input tick. The impossible tick stops the guard before foreground access.
  const script = `$ErrorActionPreference = 'Stop'
    . (Resolve-Path -LiteralPath 'scripts/desktop-focus.ps1')
    if ([HexiGridDesktopFocus]::LastInputTick() -lt 0) { throw 'Windows input tick unavailable.' }
    if (Test-HexiGridObservation @{ window='impossible'; inputTick=4294967296 }) { throw 'Stale observation accepted.' }
    Get-HexiGridPixelBounds ([System.Windows.Rect]::new(-1201.5,-12.5,20.5,21.5)) | ConvertTo-Json -Compress`;
  const { stdout } = await run(t, ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')]);
  assert.deepEqual(JSON.parse(stdout), {
    x: Math.round(-1201.5), y: Math.round(-12.5), width: Math.round(20.5), height: Math.round(21.5)
  });
});

test('native desktop JSON transport preserves Unicode without exercising desktop APIs', { skip: process.platform !== 'win32' }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hexigrid-encoding-'));
  try {
    const value = 'Café 日本語 العربية 🌿 "quoted" \\ path';
    const inputPath = path.join(directory, 'request.json');
    await fs.writeFile(inputPath, JSON.stringify({ value }), 'utf8');
    for (const name of ['desktop-uia.ps1', 'desktop-input.ps1']) {
      const source = await fs.readFile(new URL(`../scripts/${name}`, import.meta.url), 'utf8');
      // Execute only the actual transport lines, never UIA, SendInput or a desktop action.
      const encoding = source.split(/\r?\n/).find(line => line.startsWith('[Console]::OutputEncoding ='));
      const read = source.split(/\r?\n/).find(line => /^\$(request|input) = Get-Content/.test(line));
      assert.ok(encoding); assert.ok(read);
      const variable = name === 'desktop-uia.ps1' ? '$request' : '$input';
      const script = path.join(directory, 'transport.ps1');
      await fs.writeFile(script, `param([string]$InputPath)\n$ErrorActionPreference = 'Stop'\n${encoding}\n${read}\n[Console]::Out.WriteLine((${variable} | ConvertTo-Json -Compress))\nexit 0\n`, 'utf8');
      const { stdout } = await run(t, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script, '-InputPath', inputPath]);
      assert.equal(JSON.parse(stdout).value, value, name);
    }
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

