import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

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

test('desktop room context uses saved room events and truthful responder states', () => {
  assert.match(html, /<aside\b(?=[^>]*class="room-context")(?=[^>]*aria-label="Room context")[^>]*>/, 'room context remains a labeled complementary landmark');
  assert.match(html, /id="roomActivity"/);
  assert.match(html, /id="roomMembers"/);
  assert.match(identityCss, /#view-room\s+\.room-layout\s*\{[^}]*grid-template-columns:\s*clamp\([^)]*\)\s+minmax\(\s*0,\s*1fr\s*\)\s+clamp\(/);
  assert.match(identityCss, /@media\s*\(\s*max-width:\s*900px\s*\)[\s\S]*?#view-room\s+\.room-context\s*\{\s*display:\s*none/);
  assert.match(roomUi, /selectedRoom\.messages[^;]*slice\(-4\)\.reverse\(\)/);
  assert.match(roomUi, /\{ running: 'Working', waiting: 'Waiting', ready: 'Queued' \}/);
  assert.match(roomUi, /const status = activityLabel \|\| responderState \|\| outcome \|\| \(linked \? 'Paired' : 'In room'\)/);
});
