// Bake the supplied canvas artwork for Plymouth, which starts before WebKit.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const browser = process.argv[2];
if (!browser) throw new Error('Pass a Chromium executable to export the reference artwork.');
const root = path.dirname(fileURLToPath(import.meta.url));
const theme = path.join(root, 'config/includes.chroot/usr/share/plymouth/themes/hexos');
const ASSEMBLY_FRAMES = 256;
const VIEWER_SHEET_COLUMNS = 16;
const VIEWER_SHEET_ROWS = 16;
const VIEWER_FRAME_WIDTH = 192;
const VIEWER_FRAME_HEIGHT = 224;
const temp = await mkdtemp(path.join(tmpdir(), 'hexos-art-'));
try {
  const reference = await readFile(path.join(root, 'design-reference/desktop.html'), 'utf8');
  const hook = 'if (reduced) renderStatic(); else startLoop();';
  if (reference.split(hook).length !== 2) throw new Error('Cannot locate the reference renderer.');
  const capture = `
    const frames = [];
    const scaled = document.createElement('canvas');
    scaled.width = scaled.height = 256;
    const g = scaled.getContext('2d');
    const assembly = [];
    const scene = document.createElement('canvas');
    scene.width = 384; scene.height = 448;
    const paint = scene.getContext('2d');
    const sheet = document.createElement('canvas');
    sheet.width = ${VIEWER_FRAME_WIDTH} * ${VIEWER_SHEET_COLUMNS}; sheet.height = ${VIEWER_FRAME_HEIGHT} * ${VIEWER_SHEET_ROWS};
    const sheetPaint = sheet.getContext('2d');
    for (let i = 0; i < ${ASSEMBLY_FRAMES}; i++) {
      const fraction = i / ${ASSEMBLY_FRAMES - 1};
      assemblyFraction = fraction;
      const elapsed = 1500 + Math.round(fraction * 7000);
      logo.draw({ ...stateAt(started + elapsed), elapsed });
      wordmark.draw(1800 + Math.round(fraction * 7000), 0);
      paint.clearRect(0, 0, scene.width, scene.height);
      paint.drawImage(logoCanvas, 32, 0, 320, 320);
      const wordWidth = 340;
      const wordHeight = wordWidth * wordCanvas.height / wordCanvas.width;
      paint.drawImage(wordCanvas, (scene.width - wordWidth) / 2, 370 - wordHeight / 2, wordWidth, wordHeight);
      assembly.push(scene.toDataURL());
      sheetPaint.drawImage(scene, (i % ${VIEWER_SHEET_COLUMNS}) * ${VIEWER_FRAME_WIDTH}, Math.floor(i / ${VIEWER_SHEET_COLUMNS}) * ${VIEWER_FRAME_HEIGHT}, ${VIEWER_FRAME_WIDTH}, ${VIEWER_FRAME_HEIGHT});
    }
    assemblyFraction = null;
    const rotation = document.createElement('canvas');
    rotation.width = 1280; rotation.height = 960;
    const rotationPaint = rotation.getContext('2d');
    for (let i = 0; i < 48; i++) {
      logo.draw(stateAt(started + 1500 + i * (2 * Math.PI / .00018 / 48)));
      g.clearRect(0, 0, 256, 256);
      g.drawImage(logoCanvas, 0, 0, 256, 256);
      frames.push(scaled.toDataURL());
      rotationPaint.drawImage(scaled, (i % 8) * 160, Math.floor(i / 8) * 160, 160, 160);
    }
    wordmark.draw(3000, 0);
    const word = wordCanvas.toDataURL();
    backdrop.draw(started + 3000);
    const background = document.createElement('canvas');
    background.width = innerWidth; background.height = innerHeight;
    const bg = background.getContext('2d');
    bg.fillStyle = '#08111e'; bg.fillRect(0, 0, innerWidth, innerHeight);
    for (const layer of loader.querySelectorAll('canvas')) {
      if (layer === logoCanvas || layer === wordCanvas || layer === monitorCanvas) continue;
      bg.globalAlpha = Number(getComputedStyle(layer).opacity);
      bg.drawImage(layer, 0, 0, innerWidth, innerHeight);
    }
    bg.globalAlpha = 1;
    const size = Math.min(innerHeight * .42, innerWidth * .6);
    bg.drawImage(logoCanvas, (innerWidth-size)/2, innerHeight*.24-size/2, size, size);
    const titleWidth = Math.min(innerWidth*.4, 340);
    bg.drawImage(wordCanvas, (innerWidth-titleWidth)/2, innerHeight*.37, titleWidth, titleWidth*wordCanvas.height/wordCanvas.width);
    const heartbeat = [];
    monitor.setProgress(.82, true);
    const strip = document.createElement('canvas');
    strip.width = 240 * 24;
    strip.height = 36;
    const stripContext = strip.getContext('2d');
    for (let i = 0; i < 24; i++) {
      monitor.update(860 / 24);
      monitor.draw();
      heartbeat.push(monitorCanvas.toDataURL());
      stripContext.drawImage(monitorCanvas, i * 240, 0, 240, 36);
    }
    const black = document.createElement('canvas');
    black.width = black.height = 8;
    const blackContext = black.getContext('2d');
    blackContext.fillStyle = '#000';
    blackContext.fillRect(0, 0, 8, 8);
    scaled.getContext('2d').clearRect(0, 0, 256, 256);
    scaled.getContext('2d').drawImage(logoCanvas, 0, 0, 256, 256);
    document.body.textContent = 'HEXOS_ART_BEGIN' + JSON.stringify({frames, word, heartbeat, assembly, sheet:sheet.toDataURL('image/webp', .92), rotation:rotation.toDataURL('image/webp', .9), strip:strip.toDataURL('image/webp', .85), boot:black.toDataURL(), login:background.toDataURL()}) + 'HEXOS_ART_END';
    return;`;
  const file = path.join(temp, 'render.html');
  const animation = reference
    .replace('let lowPower = false;', 'let lowPower = false; let assemblyFraction = null;')
    .replace('const push = stagger * (inner ? .18 : .72);', `const assembling = assemblyFraction !== null && !inner;
        const fitted = assembling ? smoothstep((assemblyFraction - unlockRank[f] * .038) / .24) : 1;
        ctx.globalAlpha = assembling ? .25 * assemblyFraction + .75 * fitted : 1;
        const push = (assembling ? 1 - fitted : stagger) * (inner ? .12 : .4)`)
    .replace('const turn = (unlockRank[f] % 2 ? -1 : 1) * stagger * .2;', 'const turn = (unlockRank[f] % 2 ? -1 : 1) * stagger * .1;')
    .replace('function drawMesh(size, scale, alpha, unlockElapsed, time, inner, heat) {', 'function drawMesh(size, scale, alpha, unlockElapsed, time, inner, heat) { ctx.save();')
    .replace(/\n    }\s+function drawCore\(/, '\n      ctx.restore();\n    }\n\n    function drawCore(')
    .replace('const place = (g, k, dx) => {', `const place = (g, k, dx) => {
        ctx.globalAlpha = assemblyFraction === null ? 1 : smoothstep((assemblyFraction - glyphs.indexOf(g) * .15) / .23);`)
    .replace('// Scanlines carve the glyphs;', 'ctx.globalAlpha = 1; // Scanlines carve the glyphs;');
  await writeFile(file, animation.replace(hook, capture));
  const { stdout } = await promisify(execFile)(browser, [
    '--headless', '--disable-gpu', '--disable-extensions', '--disable-background-networking',
    '--no-first-run', '--no-default-browser-check', '--user-data-dir=' + path.join(temp, 'profile'),
    '--window-size=1280,800', '--dump-dom', pathToFileURL(file).href + '#manual',
  ], { maxBuffer: 48 * 1024 * 1024, timeout: 60000, windowsHide: true });
  const data = JSON.parse(stdout.match(/<body[^>]*>HEXOS_ART_BEGIN(.*?)HEXOS_ART_END/s)?.[1] ?? 'null');
  if (data?.frames.length !== 48 || new Set(data.frames).size !== 48) throw new Error('Incomplete splash animation.');
  if (data.assembly?.length !== ASSEMBLY_FRAMES || new Set(data.assembly).size !== ASSEMBLY_FRAMES || !data.sheet.startsWith('data:image/webp')) throw new Error('Incomplete assembly animation.');
  if (data.heartbeat?.length !== 24 || new Set(data.heartbeat).size !== 24) throw new Error('Incomplete heartbeat animation.');
  await writeFile(path.join(theme, 'boot.png'), Buffer.from(data.boot.split(',')[1], 'base64'));
  for (const [i, png] of data.heartbeat.entries()) {
    await writeFile(path.join(theme, 'heartbeat-' + i + '.png'), Buffer.from(png.split(',')[1], 'base64'));
  }
  for (const [i, png] of data.assembly.entries()) {
    await writeFile(path.join(theme, `assembly-${i}.png`), Buffer.from(png.split(',')[1], 'base64'));
  }
  await writeFile(path.join(theme, '../../../backgrounds/hexos-login.png'), Buffer.from(data.login.split(',')[1], 'base64'));
  for (const [index, png] of [...data.frames, data.word].entries()) {
    await writeFile(path.join(theme, index === 48 ? 'wordmark.png' : 'mesh-' + index + '.png'), Buffer.from(png.split(',')[1], 'base64'));
  }
  const viewer = path.join(root, '../../public');
  for (const [filename, image] of [['hexos-assembly.webp', data.sheet], ['hexos-rotation.webp', data.rotation], ['hexos-heartbeat.webp', data.strip]]) {
    await writeFile(path.join(viewer, filename), Buffer.from(image.split(',')[1], 'base64'));
  }
  const sharedCss = path.join(viewer, 'boot-layer.css');
  const css = await readFile(sharedCss, 'utf8');
  const pruned = css.replace(/\r?\n\/\* HexOS viewer artwork: generated \*\/[\s\S]*?\/\* End HexOS viewer artwork \*\/\r?\n?/g, '');
  if (pruned !== css) await writeFile(sharedCss, pruned.trimEnd() + '\n');
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
}
