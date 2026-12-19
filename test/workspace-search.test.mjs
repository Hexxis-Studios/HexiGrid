import test from 'node:test';
import assert from 'node:assert/strict';
import { handleWorkspaceSearch } from '../lib/workspace-search-routes.mjs';

test('workspace search ranks matching chats and keeps saved notes owner-only', async () => {
  const agent = { id: 'agent-a', name: 'Example agent' };
  const state = {
    agents: [agent],
    rooms: [
      { id: 'exact', name: 'Lens', messages: [{ id: 'msg', role: 'user', content: 'Test the lens.' }] },
      { id: 'archived', name: 'Archived lens', archived: true }
    ],
    memories: [{ id: 'note', agentId: agent.id, content: 'Lens dimensions' }]
  };
  const search = (query, signedIn) => handleWorkspaceSearch({}, {}, {
    url: new URL(`http://localhost/api/search?q=${encodeURIComponent(query)}`),
    json: (_res, status, body) => ({ status, body }),
    state, findAgent: id => state.agents.find(item => item.id === id),
    authenticatedMemoryOwner: () => signedIn, currentActiveMemoryLineage: () => null
  });
  assert.equal((await search('L', false)).status, 400);
  const guest = await search('Lens', false);
  assert.equal(guest.status, 200);
  assert.deepEqual(guest.body.results.map(({ id, messageId }) => [id, messageId]), [
    ['exact', undefined], ['exact', 'msg']
  ]);
  const owner = await search('Lens', true);
  assert.deepEqual(owner.body.results.map(item => item.kind), ['chat', 'chat', 'memory-note']);
});
