import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const script = await readFile(new URL('../public/chat-ui.js', import.meta.url), 'utf8');
const context = vm.createContext({
  document: { addEventListener() {}, querySelector() { return null; } },
  window: {}, agent: id => ({ name: id })
});
vm.runInContext(script, context);

test('chat search prioritizes room and agent names and keeps normal navigation for them', () => {
  const rooms = [
    { name: 'Other', messages: [{ id: 'm', role: 'user', content: 'Look for Iris' }] },
    { name: 'IRIS', messages: [{ id: 'also', role: 'user', content: 'Iris' }] },
    { name: 'Team', agentIds: ['Iris'] }
  ];
  const results = context.findRoomMatches(rooms, 'iris');
  assert.deepEqual(Array.from(results, row => row.item.name), ['IRIS', 'Team', 'Other']);
  assert.deepEqual(Array.from(results, row => row.hit?.id), [undefined, undefined, 'm']);
  assert.deepEqual(Array.from(context.findRoomMatches(rooms, ''), row => row.item), rooms);
});

test('one literal hit per room targets the newest visible match even beyond the latest page', () => {
  const messages = [
    { id: 'first', role: 'user', content: 'C++ [notes]' },
    { id: 'second', role: 'agent', content: 'background '.repeat(50) + 'C++\n  [Notes]' },
    { id: 'hidden', role: 'agent', content: 'C++ [notes]', delivery: 'completed-link' },
    { id: 'status', role: 'system', content: 'C++ [notes]' },
    ...Array.from({ length: 125 }, (_, i) => ({ role: 'user', id: String(i), content: 'other' }))
  ];
  const results = context.findRoomMatches([{ messages }, { messages: messages.slice(2) }], 'c++ [notes]');
  assert.equal(results.length, 1);
  assert.equal(results[0].hit.id, 'second');
  assert.match(results[0].excerpt, /^….*C\+\+ \[Notes\]$/);
});
