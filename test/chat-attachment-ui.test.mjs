import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { prepareChatAttachments, validChatAttachments } from '../public/chat-attachments.mjs';
import * as HexiGridChatWorkMode from '../public/chat-work-mode.mjs';
import { WORK_MODES } from '../public/policy.mjs';

const read = path => readFile(new URL('../public/' + path, import.meta.url));
const context = vm.createContext({ window: {}, TextEncoder, TextDecoder, btoa });
vm.runInContext((await read('browser-crypto.js')).toString(), context);
const app = (await read('app.js')).toString();
vm.runInContext(app.match(/^const escapeHtml = .*$/m)[0], context);
const chat = (await read('chat-ui.js')).toString();
const work = (await read('chat-work.js')).toString();
vm.runInContext(chat.slice(chat.indexOf('function chatFileSize('), chat.indexOf('function initializeChatFiles(')), context);

test('the composer sends the original image and file bytes and renders only escaped download metadata', async () => {
  const bytes = await read('icon-192.png');
  const originals = [new File([bytes], 'icon.png', { type: 'image/png' }), new File(['Hello'], 'A&B.txt')];
  const encoded = await context.encodeChatFiles(originals);
  assert.deepEqual(Buffer.from(encoded[0].data, 'base64'), bytes);
  assert.equal(Buffer.from(encoded[1].data, 'base64').toString(), 'Hello');
  const attachments = (await prepareChatAttachments(encoded)).map(({ data, ...metadata }) => metadata);
  assert.ok(validChatAttachments(attachments));
  const markup = context.chatFileDownloads({ id: 'room' }, { id: 'message', role: 'user', attachments });
  assert.ok(markup.includes('/api/rooms/room/messages/message/attachments/' + attachments[0].id));
  assert.ok(markup.includes('download="A&amp;B.txt"'));
  assert.equal(markup.match(/<img /g).length, 1);
  assert.ok(!markup.includes(encoded[0].data));
});

test('the composer enforces the original file count, combined byte cap and empty file errors before upload', () => {
  const small = new File(['a'], 'tiny.txt');
  const full = new File([new Uint8Array(6 * 1024 * 1024)], 'full.bin');
  context.validateChatFiles([full]);
  context.validateChatFiles(Array(8).fill(small));
  assert.throws(() => context.validateChatFiles(Array(9).fill(small)), /8 files/);
  assert.throws(() => context.validateChatFiles([small, full]), /6 MiB/);
  assert.throws(() => context.validateChatFiles([new File([], 'empty')]), /nonempty/);
});

test('an unavailable standalone attachment route keeps a file-only draft unsent and displays the reason', async () => {
  const notices = [];
  const room = { id: 'room' };
  const original = new File(['Hello'], 'review.txt');
  const scope = vm.createContext({ window: {}, state: {}, original, room,
    activeRoom: () => room, $: () => ({ value: '' }), isStandaloneBrowser: () => true,
    notify: message => notices.push(message) });
  vm.runInContext(`const roomComposerFiles = new Map([[room.id, [original]]]);
    ${chat.slice(chat.indexOf('async function sendChat('), chat.indexOf('function rememberChatDraftProject('))}`, scope);
  await scope.sendChat({ preventDefault() {} });
  assert.equal(vm.runInContext('roomComposerFiles.get(room.id)[0]', scope), original);
  assert.match(notices[0], /still in the draft/);
});

function fileOnlyComposer() {
  const room = { id: 'source', agentIds: ['reader'], workMode: 'converse', messages: [] };
  const state = { activeRoomId: room.id, data: { rooms: [room], agents: [{ id: 'reader' }],
    policyCatalog: { workModes: Object.values(WORK_MODES) } } };
  const input = { value: '' };
  const notices = [];
  const original = new File(['Private notes'], 'review.txt');
  const document = new EventTarget();
  document.querySelector = selector => selector === '#chatInput' ? input : null;
  const scope = vm.createContext({ state, crypto, AbortController, document, window: { HexiGridChatWorkMode },
    $: document.querySelector, notify: message => notices.push(message) });
  vm.runInContext(app.match(/^(?:function (?:agent|activeRoom|workMode)\(|const isStandaloneBrowser = ).*$/gm).join('\n'), scope);
  vm.runInContext(chat, scope);
  vm.runInContext(work, scope);
  const files = vm.runInContext('roomComposerFiles', scope);
  files.set(room.id, [original]);
  return { room, state, scope, files, original, notices };
}

test('Switch and continue leaves an unsent file-only draft untouched', async () => {
  const { room, scope, files, original, notices } = fileOnlyComposer();
  room.messages.push({ id: 'suggestion', role: 'agent', agentId: 'reader', modeRequest: { from: 'converse', to: 'plan' } });
  await scope.window.HexiGridChatWork.accept({ dataset: { requestMode: 'suggestion', continueMode: 'yes' } });
  assert.match(notices[0], /Finish your draft/);
  assert.equal(room.workMode, 'converse');
  assert.equal(files.get(room.id)[0], original);
});

test('a missing responder stops a mixed file send and keeps the original in its room', async () => {
  const { room, scope, files, original, notices } = fileOnlyComposer();
  room.agentIds.push('removed');
  await scope.sendChat(new Event('submit'));
  assert.match(notices[0], /responders changed/);
  assert.equal(files.get(room.id)[0], original);
});

test('switching to a fork during two quick submissions keeps both file drafts separate', async () => {
  const { room, state, scope, files, original } = fileOnlyComposer();
  const fork = { ...room, id: 'fork' };
  const other = new File(['Other notes'], 'fork.txt');
  state.data.rooms.push(fork);
  files.set(fork.id, [other]);
  const first = scope.sendChat(new Event('submit'));
  const second = scope.sendChat(new Event('submit'));
  state.activeRoomId = fork.id;
  await Promise.all([first, second]);
  assert.equal(files.get(room.id)[0], original);
  assert.equal(files.get(fork.id)[0], other);
  assert.ok(!state.chatTurn);
});

test('standalone and host decoding reject damaged padding', async () => {
  const browser = vm.createContext({ crypto, atob, btoa });
  vm.runInContext((await read('chat-attachments.mjs')).toString().replace(/^export /gm, ''), browser);
  for (const prepare of [prepareChatAttachments, browser.prepareChatAttachments]) {
    const [file] = await prepare([{ name: 'ok.txt', data: 'YQ==' }]);
    assert.ok(validChatAttachments([file]));
    await assert.rejects(prepare([{ name: 'bad.txt', data: 'Yf==' }]));
    await assert.rejects(prepare([{ name: 'bad.txt', data: 'YWL=' }]));
  }
});

test('download names allow emoji but reject lone surrogate characters', async () => {
  const [file] = await prepareChatAttachments([{ name: '🧭.txt', data: 'YQ==' }]);
  assert.ok(validChatAttachments([file]));
  await assert.rejects(prepareChatAttachments([{ name: '\ud800.txt', data: 'YQ==' }]), /filename/);
  assert.equal(validChatAttachments([{ ...file, name: '\udfff.txt' }]), false);
});
