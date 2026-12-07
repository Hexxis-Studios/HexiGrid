import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

test('standalone chat can move messages into a room with more than 300 saved messages', async () => {
  const sourceCode = await readFile(new URL('../public/standalone-runtime.js', import.meta.url), 'utf8');
  const start = sourceCode.indexOf('    const organizeMessages = pathname.match');
  const end = sourceCode.indexOf('    const userMessage = pathname.match', start);
  const block = sourceCode.slice(start, end);
  const source = { id: 'source', name: 'Source', agentIds: [], messages: [{ id: 'move-this', role: 'user', content: 'Keep me' }] };
  const destination = { id: 'destination', name: 'Destination', agentIds: [], messages: Array.from({ length: 300 }, (_, index) => ({ id: `kept-${index}`, role: 'user', content: `History ${index}` })) };
  let nextId = 0;
  const context = vm.createContext({
    pathname: '/api/rooms/source/messages/organize', method: 'POST',
    state: { rooms: [source, destination] }, roomTurns: new Map(),
    options: { body: JSON.stringify({ mode: 'move', messageIds: ['move-this'], destinationRoomId: 'destination' }) },
    bodyOf: options => JSON.parse(options.body), clean: value => String(value || ''),
    id: () => `copy-${++nextId}`, now: () => '2026-12-03T10:00:00Z', save: async () => {},
    failure(status, message) { throw new Error(`${status}: ${message}`); },
    window: { dispatchEvent() {} }, CustomEvent: class {}
  });

  const result = await vm.runInContext(`(async()=>{${block} return null;})()`, context);
  assert.equal(result.organizedCount, 1);
  assert.equal(destination.messages.length, 301);
  assert.equal(destination.messages.at(-1).content, 'Keep me');
  assert.equal(destination.messages.at(-1).id, 'move-this');
  assert.equal(destination.messages.at(-1).workspaceOriginRoomId, source.id);
  assert.equal(source.messages.length, 0);
  context.pathname = '/api/rooms/destination/messages/organize';
  context.options.body = JSON.stringify({ mode: 'move-new', messageIds: ['move-this'], name: 'New chat' });
  const movedAgain = await vm.runInContext(`(async()=>{${block} return null;})()`, context);
  assert.equal(movedAgain.createdRoom.messages[0].id, 'move-this');
  assert.equal(movedAgain.createdRoom.messages[0].workspaceOriginRoomId, source.id);
  assert.equal(destination.messages.length, 300);
});
