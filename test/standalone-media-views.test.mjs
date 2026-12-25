import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as agentFiles from '../public/workspace-agent-files.mjs';
import { standaloneDimensions } from '../public/standalone-dimensions.mjs';
import { DOMParser } from '@xmldom/xmldom';

const read = name => readFile(new URL('../public/' + name, import.meta.url), 'utf8');
const file = (area, path, bytes) => ({ area, path, data: bytes.toString('base64'), size: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex') });

test('standalone Chat preserves originals, limits recipients and delivers each image in provider request bodies', async t => {
  const events = new EventTarget();
  const context = vm.createContext({ URL, Blob, Uint8Array, atob, btoa, TextEncoder, TextDecoder, structuredClone,
    crypto: webcrypto, location: { origin: 'https://localhost' }, CustomEvent, dispatchEvent: events.dispatchEvent.bind(events) });
  context.window = context;
  for (const script of ['browser-crypto.js', 'browser-vault.js', 'browser-providers.js', 'on-device-chat.js', 'on-device-inference.js', 'standalone-runtime.js']) {
    const source = (await read(script))
      .replace("'/chat-attachments.mjs'", JSON.stringify(new URL('../public/chat-attachments.mjs', import.meta.url).href))
      .replace("'/vendor/web-llm.js'", JSON.stringify(new URL('../public/vendor/web-llm.js', import.meta.url).href))
      .replace('window.HexiGridBrowserProviders =', 'window.buildProviderRequest = completionRequest; window.HexiGridBrowserProviders =');
    vm.runInContext(source, context, { filename: script, importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
  }
  const { HexiGridStandalone: runtime, HexiGridBrowserVault: vault, HexiGridBrowserChat: chat } = context;
  await vault.selectWorkspace('temporary');
  t.after(() => vault.lock());
  const agentId = 'agent-local';
  const roomId = 'room-local';
  const route = '/api/rooms/' + roomId + '/messages/';
  const model = 'provider:local:vision';
  await vault.setup('public-disposable-QA-fixture-only', {
    rooms: [{ id: roomId, agentIds: [agentId, 'other'], messages: [] }], settings: {}, usage: [],
    agents: [{ id: agentId, model }, { id: 'other', model }, { id: 'linked', name: 'Unpaired', transport: 'agent-link' }],
    providers: [{ id: 'local', kind: 'browser-cloud', baseUrl: 'https://localhost/v1', modelIds: ['vision'] }]
  });
  const send = (attachments, agentIds = [agentId]) => runtime.request(route + 'user', {
    method: 'POST', body: JSON.stringify({ attachments, agentIds })
  });
  const image = { name: 'workspace.webp', mimeType: 'image/webp',
    data: (await readFile(new URL('../public/help/workspace.webp', import.meta.url))).toString('base64') };
  const second = { ...image, name: 'heartbeat.webp',
    data: (await readFile(new URL('../public/hexos-heartbeat.webp', import.meta.url))).toString('base64') };
  const text = { name: 'note.txt', mimeType: 'text/plain', data: Buffer.from('Owner note 🗒\r\n').toString('base64') };
  const attachments = [image, text, second];
  await assert.rejects(send([text], [agentId, 'linked']), /Choose a connected model for Unpaired before attaching files/);
  await assert.rejects(send([{ ...text, data: 'AA==' }]), /UTF-8/);
  await assert.rejects(send([{ ...text, mimeType: 'application/octet-stream', name: 'archive.zip' }]), /UTF-8/);
  await assert.rejects(chat.checkLocalAttachments('text-only', [image]), /vision model/);
  await assert.rejects(chat.checkLocalAttachments('Phi-3.5-vision-instruct-q4f16_1-MLC', [image], { tokenBudget7d: 10 }), /token budget/);
  assert.equal(vault.read().rooms[0].messages.length, 0);
  const { room, ownerMessageId } = await send(attachments);
  const parent = room.messages[0];
  assert.equal(parent.id, ownerMessageId);
  assert.deepEqual([...parent.attachmentRecipients], [agentId]);
  assert.equal(parent.attachments.length, 3);
  assert.equal(parent.attachments.some(file => 'data' in file), false);
  assert.equal(vault.read().privateFiles.files.length, 3);
  const input = await chat.checkLocalAttachments('Phi-3.5-vision-instruct-q4f16_1-MLC', attachments);
  const messages = [{ role: 'user', content: parent.content }];
  assert.throws(() => chat.attachModelFiles(messages, parent, 'other', input), /recipients changed/);
  assert.throws(() => chat.attachModelFiles(messages, parent, agentId, { ...input, files: [...input.files].reverse() }), /recipients changed/);
  chat.attachModelFiles(messages, parent, agentId, input);
  assert.match(messages[0].content[0].text, /Owner note 🗒/);
  for (const apiStyle of ['openai-chat', 'anthropic', 'google-gemini', 'openai-responses', 'grok-oauth']) {
    const { body } = context.buildProviderRequest({ baseUrl: 'https://localhost/v1', apiStyle }, '', 'vision', messages);
    const parts = body.contents?.[0]?.parts || (body.input || body.messages)[0].content;
    assert.equal(parts.length, 3);
    for (const [index, original] of [image, second].entries()) {
      const part = parts[index + 1];
      const data = part.inlineData?.data || part.source?.data || (part.image_url?.url || part.image_url).split(',')[1];
      assert.equal(data === original.data, true, apiStyle);
    }
  }
  const originalId = parent.attachments[0].id;
  const url = runtime.chatAttachmentUrl(roomId, ownerMessageId, originalId);
  assert.equal((await fetch(url)).headers.get('content-type'), 'image/webp');
  assert.equal(runtime.downloadChunk(url).filename, 'workspace.webp');
  const download = route + ownerMessageId + '/attachments/' + originalId;
  assert.equal((await runtime.request(download)).data === image.data, true);
  assert.equal(runtime.chatAttachmentUrl(roomId, 'wrong-message', originalId), '');
  await assert.rejects(runtime.request(download.replace(roomId, 'other-room')), { status: 404 });
  const noteUrl = runtime.chatAttachmentUrl(roomId, ownerMessageId, parent.attachments[1].id);
  assert.equal(runtime.downloadChunk(noteUrl, 0), text.data);
  assert.equal((await fetch(noteUrl)).headers.get('content-type'), 'application/octet-stream');
  const { destinationRoom } = await runtime.request(route + 'organize', {
    method: 'POST', body: JSON.stringify({ mode: 'fork', name: 'Copy', messageIds: [ownerMessageId] })
  });
  assert.equal(destinationRoom.messages[0].attachmentRecipients, undefined);
  assert.equal(vault.read().privateFiles.files.length, 3);
  const copyUrl = runtime.chatAttachmentUrl(destinationRoom.id, destinationRoom.messages[0].id, parent.attachments[1].id);
  assert.equal(runtime.downloadChunk(copyUrl, 0), text.data);
  vault.lock();
  assert.equal(runtime.downloadChunk(url, 0), undefined);
  await assert.rejects(fetch(noteUrl));
  await assert.rejects(runtime.request(download), { status: 401 });
});

test('Dimension viewer and shelf load private local HTML only into a sandboxed frame', async () => {
  const source = await read('dimensions-ui.js');
  const runtime = { isActive: () => true };
  const load = vm.runInNewContext(source.slice(source.indexOf('function loadPreview'), source.indexOf('  const shelf =')) + '\nloadPreview',
    { window: { HexiGridStandalone: runtime } });
  const preview = await standaloneDimensions({ workspaceDocuments: [
    { path: 'dimensions/room/index.html', content: '<h1>Local preview</h1>' }
  ] }, new URL('https://localhost/api/dimensions/preview?project=room'), 'POST');
  const frame = new DOMParser().parseFromString('<iframe/>', 'application/xml').documentElement;
  assert.throws(() => load(frame, preview), /unavailable/);
  frame.setAttribute('sandbox', 'allow-scripts');
  load(frame, preview);
  assert.equal(frame.src, undefined);
  assert.equal(frame.hasAttribute('credentialless'), true);
  assert.match(frame.srcdoc, /Content-Security-Policy.*default-src 'none'.*<h1>Local preview<\/h1>/s);
  runtime.isActive = () => false;
  load(frame, { url: '/desktop-preview' });
  assert.equal(frame.src, '/desktop-preview');
});

test('standalone creation cards, linked attachments and bounded downloads use only current unlocked bytes', async t => {
  const events = new Map();
  const context = vm.createContext({ URL, Blob, Uint8Array, atob, btoa, TextEncoder, TextDecoder, structuredClone,
    crypto: webcrypto, agentFiles, hexigridGuest: true, location: { origin: 'https://localhost' },
    document: { addEventListener: (name, listener) => events.set(name, listener) },
    addEventListener() {}, escapeHtml: String, isStandaloneBrowser: () => context.HexiGridStandalone.isActive() });
  context.window = context;
  for (const script of ['browser-crypto.js', 'browser-vault.js', 'browser-providers.js', 'standalone-runtime.js', 'creations.js']) {
    const source = (await read(script)).replaceAll("import('/workspace-agent-files.mjs')", 'Promise.resolve(agentFiles)');
    vm.runInContext(source, context, { filename: script });
  }
  const { HexiGridStandalone: runtime, HexiGridBrowserVault: vault, HexiGridCreations: creations } = context;
  const { setupHelp } = creations;
  assert.equal(setupHelp('image').connectionKind, 'harness');
  for (const options of [{ pooled: true }, { standalone: true }, { grok: true }]) {
    assert.equal(setupHelp('image', options).connectionKind, 'api');
  }
  assert.equal(setupHelp('video', { grok: true }).view, 'connect-grok');
  assert.match(setupHelp('video', { grok: true }).text, /grok-imagine-video.*Gemini/);
  assert.match(setupHelp('image', { grok: true }).text, /grok-imagine-image.*OpenAI and Gemini/);
  assert.equal(setupHelp('music').label, 'Open Gemini API setup');
  assert.equal(setupHelp('video').connectionKind, 'api');
  assert.equal(setupHelp('music').connectionKind, 'api');
  assert.equal(setupHelp('image', { blocked: true }).view, 'models');
  const setupViews = (kind, options) => Array.from(creations.setupOptions(kind, setupHelp(kind, options)),
    item => [item.view, item.connectionKind]);
  assert.deepEqual(setupViews('image', { standalone:true }), [
    ['connect-openai','api'], ['connect-gemini','api'], ['connect-grok','api']
  ]);
  assert.deepEqual(setupViews('video', { grok:true }), [['connect-grok','api'], ['connect-gemini','api']]);
  assert.deepEqual(setupViews('music', { grok:true }), [['connect-gemini','api']]);
  assert.deepEqual(setupViews('image', { blocked:true }), [['models',undefined]]);
  assert.deepEqual(setupViews('image', {})[0], ['connect-openai','harness']);
  await vault.selectWorkspace('temporary');
  t.after(() => vault.lock());
  const agentId = 'agent-a';
  const lineageId = 'lineage-' + webcrypto.randomUUID();
  const agent = { id: agentId, name: 'Auditor', continuityLineage: { id: lineageId, activityState: 'active', activeAgentId: agentId } };
  const wav = Buffer.alloc(240044);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  const music = file('media', 'sample.wav', wav);
  const video = file('media', 'sample.mp4', Buffer.from('\0\0\0\x10ftypisom\0\0\0\0'));
  const linked = file('workspace', '', await readFile(new URL('../public/help/workspace.webp', import.meta.url)));
  linked.path = 'agent-files/' + lineageId + '/' + 'a'.repeat(20) + '/' + linked.sha256 + '/workspace.webp';
  const room = { id: 'room-a', agentIds: [agentId], messages: [
    { role: 'agent', id: 'msg-a', agentId },
    { role: 'agent', id: 'msg-b', agentId, linkedCreation: { file: linked.path, kind: 'image', title: 'Workspace' } },
    { role: 'agent', id: 'msg-c', agentId }
  ] };
  const media = [[music, 'music', 'audio/wav', 'msg-a'], [video, 'video', 'video/mp4', 'msg-c']]
    .map(([asset, type, mimeType, messageId]) => ({ id: 'media-' + type, type, mimeType, messageId, filename: asset.path,
      size: asset.size, prompt: type, creatorId: agentId, roomId: room.id }));
  await vault.setup('public-disposable-QA-fixture-only', { media, rooms: [room], agents: [agent], providers: [], settings: {}, usage: [],
    privateFiles: { files: [music, video, linked] } });
  context.state = { data: await runtime.request('/api/bootstrap') };
  assert.equal(creations.byAgent(agentId).length, 3);
  const urls = [];
  for (const [i, tag, mime, asset] of [[0, 'audio', 'audio/wav', music], [1, 'img', 'image/webp', linked], [2, 'video', 'video/mp4', video]]) {
    const html = creations.attachment(room.messages[i], room);
    assert.ok(html.includes('<' + tag + ' '));
    assert.doesNotMatch(html, /\/api\/media|vault-(?:media|linked):/);
    const url = html.match(/src="(blob:[^"]+)"/)[1];
    assert.ok(html.includes('href="' + url + '"'));
    const response = await fetch(url);
    assert.equal(response.headers.get('content-type'), mime);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(asset.data, 'base64'));
    urls.push(url);
  }
  const url = runtime.attachmentUrl(linked.path, agentId);
  assert.equal((await fetch(url)).headers.get('content-type'), 'application/octet-stream');
  assert.equal(runtime.attachmentUrl(linked.path, 'agent-b'), '');
  assert.equal(runtime.attachmentUrl('other.txt', agentId), '');
  assert.equal(runtime.downloadChunk(urls[0]).size, music.size);
  const first = runtime.downloadChunk(urls[0], 0);
  assert.equal(first.length, 262144);
  assert.equal(first + runtime.downloadChunk(urls[0], 196608), music.data);
  assert.equal(runtime.downloadChunk(urls[0], -1), undefined);
  await vault.writeProjection(state => {
    state.agents[0].continuityLineage.activityState = 'retired';
    return state;
  });
  assert.equal(runtime.attachmentUrl(linked.path, agentId), '');
  assert.equal(runtime.downloadChunk(url, 0), undefined);
  await assert.rejects(fetch(url));
  await assert.rejects(fetch(urls[1]));
  assert.doesNotMatch(creations.attachment(room.messages[1], room), /<img|href=/);
  assert.equal(runtime.downloadChunk(urls[0], 0), first);
  vault.lock();
  assert.equal(runtime.downloadChunk(urls[0], 0), undefined);
  await assert.rejects(fetch(urls[0]));
  await assert.rejects(fetch(urls[2]));
});
