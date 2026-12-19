import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
const identityCss = await readFile(new URL('../public/identity.css', import.meta.url), 'utf8');
const roomUi = await readFile(new URL('../public/chat-ui.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');

test('chat messages follow the selected theme and keep desktop replies readable', () => {
  const userBubble = css.match(/\.message\.user \.message-content\s*\{([^}]*)\}/)?.[1];
  const message = css.match(/\.message\s*\{([^}]*)\}/)?.[1];
  assert.ok(userBubble, 'user message bubble rule exists');
  assert.match(userBubble, /border-color:\s*color-mix\([^;]*var\(--violet\)[^;]*\)/);
  assert.match(userBubble, /background:\s*color-mix\([^;]*var\(--violet-soft\)[^;]*\)/);
  assert.match(userBubble, /color:\s*var\(--text\)/);
  assert.doesNotMatch(userBubble, /#[0-9a-f]{3,8}\b/i, 'bubble colors come from the active theme');
  assert.match(message, /max-width:\s*min\(82%,\s*68ch\)/, 'desktop bubbles cap line length');
});

test('mobile chat layout keeps the composer in the phone viewport', () => {
  assert.doesNotMatch(html, /class="topbar"/);
  assert.match(identityCss, /@media\s*\(max-width:\s*650px\)[\s\S]*?#view-room\.active-view\s+\.room-intro\s*\{\s*display:\s*none/);
  assert.match(identityCss, /#view-room\.active-view\s+\.room-layout\s*\{[^}]*height:\s*clamp\(400px,\s*calc\(100dvh\s*-\s*210px\),\s*760px\)/);
});

test('Chat and the agent editor fit when the keyboard shrinks only the visual viewport', {
  skip: process.env.HEXIGRID_NATIVE_BROWSER_TEST !== '1',
}, async t => {
  const temp = await realpath(tmpdir());
  const scratch = await mkdtemp(path.join(temp, 'hexigrid-mobile-editors-'));
  try {
    const electron = fileURLToPath(new URL(process.platform === 'win32'
      ? '../node_modules/electron/dist/electron.exe' : '../node_modules/electron/dist/electron', import.meta.url));
    const fixture = fileURLToPath(new URL('./fixtures/mobile-editor-layout.cjs', import.meta.url));
    const child = spawn(electron, [fixture], { windowsHide: true,
      env: { ...process.env, HEXIGRID_MOBILE_EDITOR_FIXTURE: scratch } });
    t.diagnostic(`Electron PID ${child.pid}, disposable profile ${scratch}`);
    let notes = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { notes += chunk; });
    const exit = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    assert.deepEqual(exit, { code: 0, signal: null }, notes);
    t.diagnostic(notes.trim());
  } finally {
    if (path.dirname(await realpath(scratch)) === temp) await rm(scratch, { recursive: true, maxRetries: 5, retryDelay: 150 });
  }
});

test('desktop room context uses saved room events and truthful responder states', () => {
  assert.match(html, /<aside\b(?=[^>]*class="room-context")(?=[^>]*aria-label="Room context")[^>]*>/, 'room context remains a labeled complementary landmark');
  assert.match(html, /id="roomActivity"/);
  assert.match(html, /id="roomMembers"/);
  assert.match(identityCss, /#view-room\s+\.room-layout\s*\{[^}]*grid-template-columns:\s*clamp\([^)]*\)\s+minmax\(\s*0,\s*1fr\s*\)\s+clamp\(/);
  assert.match(identityCss, /@media\s*\(\s*max-width:\s*900px\s*\)[\s\S]*?#view-room\s+\.room-context\s*\{\s*display:\s*none/);
  assert.match(roomUi, /const \{ roomMessages,[^}]+\} = roomMessageSummary\(room\?\.messages \|\| \[\]\)/);
  assert.match(roomUi, /const recent = roomMessages\.slice\(-4\)\.reverse\(\)/);
  assert.match(roomUi, /\{ running: 'Working', waiting: 'Waiting', ready: 'Queued' \}/);
  assert.match(roomUi, /const status = activityLabel[^;]+waitingApproval && 'Needs approval'[^;]+linkStatus \|\| responderState \|\| outcome \|\| standing\.label/);
  assert.match(roomUi, /queued: 'Awaiting reply', offered: 'Awaiting reply', acknowledged: 'Awaiting reply'/);
});
