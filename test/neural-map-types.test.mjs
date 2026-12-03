import test from 'node:test';
import assert from 'node:assert/strict';
import { currentNeuralMapTypes, nextNeuralMapTypes } from '../lib/neural-map-types.mjs';
import { runWorkbench, workbenchTarget } from '../lib/agent-workbench.mjs';
import { createMemoryProposalService } from '../lib/memory-proposal-service.mjs';

const custom = { id:'CUSTOM_0123456789ABCDEF0123456789ABCDEF', label:'Research', color:'#ab12cd' };

test('map types retain removed entries, validate inputs, and reject stale updates', () => {
  const settings = {};
  assert.deepEqual(currentNeuralMapTypes(settings), { revision:0, types:[] });
  settings.neuralMapTypes = nextNeuralMapTypes(settings, 0, [custom]);
  assert.equal(settings.neuralMapTypes.types[0].archived, false);
  assert.throws(() => nextNeuralMapTypes(settings, 0, []), error => error.status === 409);
  const archived = nextNeuralMapTypes(settings, 1, []);
  assert.equal(archived.types[0].archived, true);
  assert.equal(archived.types[0].id, custom.id);
  settings.neuralMapTypes = archived;
  const restored = nextNeuralMapTypes(settings, 2, [custom]);
  assert.equal(restored.types[0].archived, false);
  assert.throws(() => nextNeuralMapTypes(settings, 2, [{ ...custom, color:'red' }]), /valid node color/);
  assert.throws(() => nextNeuralMapTypes(settings, 2, [custom, custom]), /unique/);
});

test('agent tools use distinct settings and memory grants, and recheck writes', async () => {
  assert.equal(workbenchTarget({ tool:'neural-map.types.update', input:{ revision:0, types:[] } }).grant, 'workbench-settings');
  assert.equal(workbenchTarget({ tool:'neural-map.memory.create', input:{ type:'MEMORY', text:'A fact.' } }).grant, 'memory-write');
  assert.equal(workbenchTarget({ tool:'neural-map.memory.list', input:{} }).grant, 'memory-read');
  const actor = { id:'agent-a', continuityLineage:{ id:'lineage-a', activityState:'active' } };
  const state = { agents:[actor], settings:{} };
  const run = (tool, input, check = () => {}) => runWorkbench(state, actor, { tool, input }, 'room-agent:agent-a',
    undefined, undefined, undefined, check, undefined, {
      listMapMemory: async (target) => ({ agent:target.id }),
      createMapMemory: async (target, request) => ({ agent:target.id, type:request.type })
    });
  assert.throws(() => run('neural-map.types.update', { revision:0, types:[custom] }, () => { throw Error('revoked'); }), /revoked/);
  assert.equal(currentNeuralMapTypes(state.settings).revision, 0);
  assert.equal(run('neural-map.types.update', { revision:0, types:[custom] }).revision, 1);
  const described = run('neural-map.types.read', {});
  assert.equal(described.types.find(type => type.id === 'MEMORY').color, '#44ffaa');
  assert.equal(described.types.find(type => type.id === custom.id).label, 'Research');
  assert.deepEqual(await run('neural-map.memory.create', { type:custom.id, text:'A fact.' }), { agent:'agent-a', type:custom.id });
  assert.deepEqual(await run('neural-map.memory.list', {}), { agent:'agent-a' });
});

test('a local room-agent proposal commits its custom type to the canonical memory path only once', async () => {
  const state = {};
  const appended = [];
  const service = createMemoryProposalService({ state, saveState:async () => {},
    authorize:() => ({ allowed:true, autoCommit:true }),
    appendMemory:async entry => { appended.push(entry); return { date:'2026-11-27', id:entry.id }; } });
  const source = { kind:'room-agent', callerId:'agent-a', agentId:'agent-a', lineageId:'lineage-01234567-89ab-cdef-0123-456789abcdef' };
  const payload = { text:'The workshop keeps spare lamps.', metadata:{ category:'Research', neuralMapType:custom.id } };
  const first = await service.submitCreate({ source, payload, idempotencyKey:'local-map-qa-001' });
  const retry = await service.submitCreate({ source, payload, idempotencyKey:'local-map-qa-001' });
  assert.equal(first.committed, true);
  assert.equal(retry.memoryId, first.memoryId);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].metadata.neuralMapType, custom.id);
  assert.equal(appended[0].originKind, 'agent-proposal');
});
