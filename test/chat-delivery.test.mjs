import test from 'node:test';
import assert from 'node:assert/strict';
import { unavailableChatMessage } from '../lib/chat-delivery.mjs';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

test('paired external chat denial distinguishes Link delivery from local models', () => {
  const message = unavailableChatMessage({ name: 'Muse QA', transport: 'agent-link' });
  assert.match(message, /paired external Link/);
  assert.match(message, /No message was delivered/);
  assert.match(message, /Open a chat room/);
  assert.doesNotMatch(message, /iLands|BYOA|Runner/);
});

test('unsupported transports get provider-neutral recovery guidance', () => {
  assert.match(unavailableChatMessage({ name: 'QA', transport: 'unknown' }), /supported chat connector/);
  assert.doesNotMatch(unavailableChatMessage({}), /undefined|iLands/);
});

test('legacy paired profile replies expose local identity before and after sending', async () => {
  const nodes = new Map();
  const node = key => { if (!nodes.has(key)) nodes.set(key, { value:'', textContent:'', innerHTML:'', dataset:{}, hidden:false, options:[{textContent:''}],
    classList:{toggle(){}}, addEventListener(){}, setAttribute(){}, querySelector(){return null}, querySelectorAll(){return []},
    scrollHeight:0, scrollTop:0, clientHeight:0 }); return nodes.get(key); };
  const person = { id:'paired', name:'Muse QA', transport:'ilands-link' };
  const room = { id:'room', name:'QA', agentIds:['paired'], messages:[{ role:'agent', agentId:'paired', author:'Muse QA', content:'Local fixture', delivery:'local-only' }] };
  let initialized = false;
  const context = vm.createContext({ $, window:{innerWidth:1280,innerHeight:800}, state:{ data:{rooms:[room],agents:[person],agentLinks:[],tasks:[],settings:{}},activeRoomId:room.id,chatTurn:null }, activeRoom:()=>room,
    agent:()=>person, document:{querySelector:selector => !initialized && ['#messageList','#roomSearch','#roomTypeFilter','.room-search'].includes(selector) ? null : node(selector),querySelectorAll:()=>[],addEventListener(){}}, escapeHtml:String, agentListLabel:item=>item.name,
    colorTile:()=>'', initials:()=>'', timeAgo:()=>'',avatarMarkup:()=>'',safeAgentColor:()=>'' });
  function $(key) { return node(key); }
  vm.runInContext(await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8'),context);
  initialized = true;
  context.renderRooms();
  assert.match(node('#composerHint').textContent,/receive this conversation through their Link/);
  assert.match(node('#messageList').innerHTML,/LOCAL PROFILE REPLY · NOT EXTERNAL AGENT/);
});
