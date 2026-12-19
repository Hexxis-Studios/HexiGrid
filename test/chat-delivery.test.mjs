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
    colorTile:()=>'', initials:()=>'', timeAgo:()=>'',avatarMarkup:()=>'',safeAgentColor:()=>'', renderChatPolicyControls() {},
    agentRosterConnectionState:()=>({label:'No active link',health:'attention'}), isHostBrowser:()=>true });
  function $(key) { return node(key); }
  vm.runInContext(await readFile(new URL('../public/chat-ui.js',import.meta.url),'utf8'),context);
  initialized = true;
  context.renderRooms();
  assert.match(node('#roomMembers').innerHTML,/No active link/);
  assert.match(node('#messageList').innerHTML,/HEXIGRID PROFILE REPLY/);
  assert.doesNotMatch(node('#messageList').innerHTML,/EXTERNAL AGENT|SIGNED LINK/);
  const queued = { id: 'pending', role: 'system', agentId: person.id, author: person.name, content: 'Message saved in the paired Link queue.',
    linkedTurn: { status: 'queued', linkId: 'link-muse', requestId: 'request', expiresAt: new Date(Date.now() + 60000).toISOString() } };
  room.messages[0].createdAt = '2026-12-14T16:57:17.585Z';
  room.messages.push(queued);
  context.renderRooms();
  const stamp = context.chatTimestamp(room.messages[0].createdAt);
  assert.match(stamp,/2026/);
  assert.match(node('#messageList').innerHTML, /data-action="open-agent-message-actions"/);
  assert.doesNotMatch(node('#messageList').innerHTML, /data-agent-message-actions/);
  const menu = context.agentMessageMenuMarkup({ dataset: { messageId: 'posted' } },
    { dataset: { agentId: person.id, speakerName: person.name, roomId: room.id } });
  assert.match(menu, /name="call-transcript-posted"/);
  assert.match(menu, /data-agent-id="paired" data-room-id="room"/);
  for (const section of ["permissions","autonomy","calling"]) assert.ok(menu.includes('data-agent-section="'+section+'"'), section);
  assert.ok(node('#messageList').innerHTML.includes('>'+stamp+'</time>'));
  assert.equal(context.replyEmoji('queued',{dotWakeStatus:'sent'}),'🔔');
  assert.equal(context.replyEmoji('acknowledged',{},'Why is that?'),'🤔');
  assert.equal(context.replyEmoji('local',null,'draw a flower'),'🎨');
  context.renderRooms();
  assert.match(node('#roomMembers').innerHTML, /Awaiting reply/);
  assert.match(node('#roomActivity').innerHTML, /Waiting for Muse QA/);
  assert.doesNotMatch(node('#messageList').innerHTML, /Open Muse/);
  context.state.data.agentLinks.push({ id: 'link-muse', agentId: person.id, identity: { framework: 'Muse' } });
  context.renderRooms();
  assert.match(node('#messageList').innerHTML, /<details class="reply-wait"[^>]*><summary[^>]*>.*📬.*(<i><\/i>){3}/);
  assert.doesNotMatch(node('#messageList').innerHTML, /paired Link queue/);
  assert.match(node('#messageList').innerHTML, /href="https:\/\/muse\.ai\/"[^>]+>Open Muse/);
  queued.linkedTurn.offeredAt = new Date().toISOString();
  context.renderRooms();
  assert.match(node('#messageList').innerHTML, /👀/);
  assert.doesNotMatch(node('#messageList').innerHTML, /Open Muse/);
  assert.match(node('#roomMembers').innerHTML, /Awaiting reply/);
  assert.match(node('#roomActivity').innerHTML, /Waiting for Muse QA/);
  assert.match(node('#messageList').innerHTML, /Cancel request/);
  queued.linkedTurn.acknowledgedAt = new Date().toISOString();
  context.renderRooms();
  assert.match(node('#messageList').innerHTML, /💭/);
  assert.match(node('#roomMembers').innerHTML, /Awaiting reply/);
  assert.equal([...node('#roomActivity').innerHTML.matchAll(/Muse QA replied/g)].length, 1, 'the acknowledgment does not add another reply');
  assert.match(node('#roomActivity').innerHTML, /Waiting for Muse QA/);
  queued.linkedTurn.expiresAt = new Date(Date.now() - 1000).toISOString();
  context.renderRooms();
  assert.match(node('#messageList').innerHTML, /This request expired/);
  assert.doesNotMatch(node('#messageList').innerHTML, /Cancel request/);
  assert.equal(node('#chatStop').hidden, true);
  context.state.chatTurn={roomId:room.id,saved:true};
  context.renderRooms();
  assert.match(node('#messageList').innerHTML,/reply-progress/);
  context.state.chatTurn=null;
  context.renderRooms();
  assert.doesNotMatch(node('#messageList').innerHTML,/reply-progress/);
});
