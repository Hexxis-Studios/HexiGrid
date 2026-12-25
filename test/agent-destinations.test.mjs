import test from 'node:test';
import assert from 'node:assert/strict';
import { githubDecision, discordContext } from '../public/agent-destinations.mjs';
import { discordQuestion, discordReply } from '../public/discord-bot.mjs';
import { repositoryName, publishFiles } from '../public/github-publish.mjs';

test('GitHub repository links and file selections keep private files out of a push', () => {
  assert.equal(repositoryName('https://github.com/owner/project.git'),'owner/project');
  for (const input of ['owner/..','owner/project/tree/main','https://example.org/a/b','a/b?token','a/b#branch']) {
    assert.throws(() => repositoryName(input));
  }
  const submit = (path,content = 'Project') => publishFiles([{path, content}],'Update project');
  assert.equal(submit('/src/app.js')[0].path,'src/app.js');
  for (const path of ['.env','a/.env.local','../id','src//file','project/.git/config','.github/workflows/ship.yml',
    'agent-files/profile/file','secrets.json','/login.p12','a\u0000b','config\\id','x.. /foo']) assert.throws(() => submit(path));
  const keyHeader = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');
  assert.throws(() => submit('README.md', keyHeader), /credential/);
  assert.throws(() => submit('index.js','github_pat_' + 'x'.repeat(30)));
  assert.throws(() => publishFiles(['index.md','Index.md'].map(path => ({path,content:'same'})),'Two versions'));
  assert.throws(() => publishFiles([], 'Empty'));
});

test('A GitHub change in a chat is bound to the agent, room and current work mode', () => {
  const row = { kind:'github', agentId:'agent',enabled:true };
  const agent = { id:'agent',approvalPolicy:'full' };
  const room = { id:'chat', agentIds:['agent'], workMode:'build', messages:[{ id:'code',role:'agent', agentId:'agent' }] };
  const state = { agents:[agent], rooms:[room], settings:{approvalPolicy:'review'} };
  const action = {roomId:'chat',messageId:'code'};
  assert.equal(githubDecision(state,row,action).decision,'allow');
  room.approvalPolicy = 'review';
  assert.equal(githubDecision(state,row,action).decision,'ask');
  assert.throws(() => githubDecision(state,row,{...action,messageId:'other'}));
  assert.throws(() => githubDecision(state,{...row,enabled:false},action));
  room.workMode = 'plan';
  assert.throws(() => githubDecision(state,row,action),/Plan/);
  assert.equal(githubDecision(state,row,{}).workMode,null);
});

test('Discord admits only human DMs and a direct mention in a selected server and channel', () => {
  const bot = { enabled:true,dms:true,botId:'123456789123456789',channels:[{server:'223456789123456789',id:'323456789123456789'}] };
  const dm = { id:'523456789123456789',channel_id:'323456789123456789',author:{id:'423456789123456789'},type:0,content:'Hello' };
  assert.equal(discordQuestion(dm,bot).content,'Hello');
  assert.equal(discordQuestion(dm,{ ...bot,dms:false }),undefined);
  const question = { ...dm, guild_id:bot.channels[0].server, mentions:[{id:bot.botId}], content:'<@!' + bot.botId + '> Hey' };
  assert.equal(discordQuestion(question,bot).content,'Hey');
  for (const change of [{type:6},{mentions:[]},{content:'No mention'},{guild_id:'623456789123456789'},
    {channel_id:'723456789123456789'},{webhook_id:'id'},{author:{...dm.author,bot:true}},{author:{id:bot.botId}}]) {
    assert.equal(discordQuestion({...question,...change},bot),undefined);
  }
  assert.equal(discordQuestion(question,{...bot,enabled:false}),undefined);
  const response = discordReply('@everyone ' + '🍀'.repeat(1250),discordQuestion(question,bot));
  assert.ok(response.content.length <= 2000 && response.content.isWellFormed());
  assert.deepEqual(response.allowed_mentions,{parse:[],replied_user:false});
  assert.equal(response.nonce,question.id);
  assert.equal(response.enforce_nonce,true);
  assert.equal(response.message_reference.message_id,question.id);
  assert.ok(!discordReply('hello',discordQuestion(dm,bot)).message_reference);
});

test('Discord sends only the selected public profile and a scoped conversation to the model', () => {
  const messages = discordContext({name:'Test',instructions:'owner-only',memories:['private-data']},
    {introduction:'Help people learn piano.'},[],'Can we start?');
  assert.equal(messages.length,2);
  assert.match(messages[0].content,/piano/);
  assert.doesNotMatch(JSON.stringify(messages),/owner-only|private-data/);
  assert.deepEqual(messages[1],{role:'user',content:'Can we start?'});
});
