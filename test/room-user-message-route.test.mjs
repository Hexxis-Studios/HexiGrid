import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {DOT_PAIRING_ENABLED} from '../public/workspace-navigation.mjs';

test('separate owner save route saves selected responders without reply-route variables', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const ownerMessage = source.match(/^const CHAT_BODY_BYTES = .*;$/m)[0] + '\n' +
    source.slice(source.indexOf('function ownerRoomMessage('), source.indexOf('function normalizeRoomMemoryProject('));
  const block = ownerMessage + source.slice(source.indexOf('  const userMessageMatch ='), source.indexOf('  const callTranscriptMatch ='));
  const room = {id:'qa', memoryProjectId:'fixture-project', agentIds:['old'], messages:[]};
  const context = vm.createContext({DOT_PAIRING_ENABLED, pathname:'/api/rooms/qa/messages/user', method:'POST', req:{}, res:{},
    findRoom:()=>room, activeRoomTurns:new Map(), ongoingRoomReply:()=>false, readBody:async()=>({content:'Harmless QA',agentIds:['one','two']}),
    findAgent:()=>true, cleanString:value=>String(value ?? ''), id:()=> 'saved-user', now:()=> '2026-09-30',
    revokeInactiveRoomApprovals(){}, addActivity(){}, saveState:async()=>{}, json:(_res,status,body)=>({status,body})});
  const result = await vm.runInContext(`(async()=>{${block}})()`,context);
  assert.equal(result.status,200);
  assert.deepEqual(Array.from(room.agentIds),['old','one','two']);
  assert.equal(room.messages[0].content,'Harmless QA');
  assert.equal(room.messages[0].memoryProjectId,'fixture-project');
  // A reply started through another path must block owner saves before changing responders or history.
  context.ongoingRoomReply = () => true;
  context.readBody = async () => { throw new Error('Busy room must reject before reading a write body.'); };
  const busy = await vm.runInContext(`(async()=>{${block}})()`, context);
  assert.equal(busy.status, 409);
  assert.deepEqual(Array.from(room.agentIds), ['old', 'one', 'two']);
  assert.equal(room.messages.length, 1);
});
