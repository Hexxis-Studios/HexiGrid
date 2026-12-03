import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/chat-ui.js', import.meta.url), 'utf8');
const createFlow = source.slice(source.indexOf('async function createChatWithMembers'), source.indexOf('async function renameRoom'));

for (const [title, choices, expected] of [
  ['private chat', ['Private', false, true], ['b']],
  ['group chat', ['Group', true, true], ['a', 'b']],
  ['cancel', null, []]
]) {
  test(title, async () => {
    const state = { data: { agents: [{ id: 'a' }, { id: 'b' }], rooms: [] } };
    const calls = [];
    const context = vm.createContext({
      state, window: { hexigridModal: async dialog => {
        assert.equal(dialog.fields.length, 3);
        return choices;
      } },
      agentListLabel: agent => agent.id,
      api: async (url, options) => {
        calls.push([url, options.method]);
        return { room: { id: 'saved', ...JSON.parse(options.body) } };
      },
      setMobileRoomView() {}, renderAll() {}, showView() {},
      notify(message, error) { if (error) assert.fail(message); }
    });
    await vm.runInContext(createFlow + ';newRoom()', context);
    assert.deepEqual(calls, choices ? [['/api/rooms', 'POST']] : []);
    assert.deepEqual(state.data.rooms[0]?.agentIds || [], expected);
    assert.equal(state.activeRoomId, choices ? 'saved' : undefined);
  });
}
