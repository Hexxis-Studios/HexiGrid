const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const scratch = process.env.HEXIGRID_VISUALIZER_FIXTURE;
if (!scratch) throw new Error('A disposable browser profile is required.');
app.setPath('userData', path.join(scratch, 'profile'));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('mute-audio');
const source = name => readFileSync(path.join(__dirname, '../../public', name), 'utf8');
const html = `<!doctype html><style>${source('themes.css')}</style>
  <div class="media-visualizer-wrap"><canvas style="width:240px;height:128px"></canvas><div>Meters</div></div>
  <div style="height:200vh"></div>`;
let phase = 'launch';
setTimeout(() => { console.error('Visualizer fixture timed out during', phase); app.exit(2); }, 15_000);

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true, backgroundThrottling: false } });
  phase = 'load';
  await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
  const run = code => {
    phase = code.trim().slice(0, 70);
    return win.webContents.executeJavaScript(code, true);
  };
  await run(source('media-audio-engine.js') + '\n' + source('media-visualizer.js'));
  await run(`
    const canvas = document.querySelector('canvas');
    const visualizer = new HexiGridMediaVisualizer(canvas);
    let samples = 0, signal = 0;
    class MeasuredEngine extends HexiGridAudioEngine {
      sample() {
        const data = super.sample();
        samples++;
        signal = Math.max(signal, data.rms);
        return data;
      }
    }
    const engine = new MeasuredEngine(new Audio());
    const oscillator = engine.context.createOscillator();
    oscillator.connect(engine.filters[0]);
    oscillator.start();
    const frames = async n => { while (n--) await new Promise(requestAnimationFrame); };
    visualizer.start(engine);
    engine.resume();
  `);
  await run('frames(12)');
  assert.ok(await run('samples > 0 && signal > 0'), 'visible spectrum samples a live tone');
  assert.ok(await run('const id = visualizer.frame; visualizer.start(engine); id && visualizer.frame === id'));
  await run('scrollTo(0, innerHeight); frames(4)');
  const before = await run('samples');
  await run('frames(12)');
  assert.equal(await run('samples'), before, 'offscreen spectrum stops sampling');
  assert.equal(await run('visualizer.frame'), 0);
  assert.equal(await run('engine.context.state'), 'running');
  await run("document.documentElement.dataset.theme = 'system-light'; visualizer.setMode('wave'); scrollTo(0, 0); frames(6)");
  assert.ok(await run('samples') > before, 'scrolling back resumes without another play event');
  assert.deepEqual(await run('[...visualizer.context.getImageData(0, 0, 1, 1).data]'), [255, 255, 255, 255]);
  await run("canvas.style.height = '0'; frames(4)");
  assert.equal(await run('visualizer.frame'), 0, 'zero height stops frames');
  await run("canvas.style.height = '150px'; visualizer.setMode('radial'); frames(6)");
  assert.ok(await run('visualizer.frame'));
  await run('canvas.parentElement.hidden = true; frames(4)');
  const stopped = await run('samples');
  await run('visualizer.stop(); canvas.parentElement.hidden = false; frames(6)');
  assert.equal(await run('samples'), stopped, 'visibility changes cannot restart paused playback');
  await run('visualizer.start(engine); frames(4)');
  await run('visualizer.destroy(); oscillator.stop(); engine.destroy(); frames(4)');
  assert.equal(await run('visualizer.frame'), 0);
  console.log('No samples in 12 offscreen frames. Scroll, resize, theme, stop and teardown passed.');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
