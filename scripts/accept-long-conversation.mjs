// node scripts/accept-long-conversation.mjs [--extended]
// Generated messages only. Exercise production prompt builders and recall,
// without starting an engine, opening a workspace or contacting any model.
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EncryptedStateStore } from '../lib/local-state.mjs';
import { runInNewContext } from 'node:vm';
import { roomTurnContext, compactHandoffContext } from '../lib/room-turn-context.mjs';
import { explicitRecallDigest, requestedChatMemory } from '../lib/requested-chat-memory.mjs';

globalThis.window = {};
await import('../public/chat-work-mode.mjs');
for (const file of ['guide-content.js', 'agent-runtime-context.js', 'on-device-chat.js']) {
  runInNewContext(readFileSync(new URL('../public/' + file, import.meta.url), 'utf8'), { window, TextEncoder }, { filename: file });
}

const agent = { id: 'piper', name: 'Piper', personality: 'A curious bookbinder.', learnFromConversations: true };
const lineageId = 'piper-history';
const routes = [{ model: 'gemma-3-4b', browser: true }, { model: 'gpt-5', harnessId: 'codex' }];
const topics = [
  'harbor mural', 'cedar picnic', 'lunar archive', 'kestrel logo', 'river festival', 'granite tower',
  'canyon poster', 'mango basket', 'owlbear cloak', 'lantern banner', 'autumn quilt', 'crystal palace',
  'comet brochure', 'cobalt bicycle', 'dragon feather', 'juniper label', 'willow cabin', 'shadow garden',
  'summit exhibit', 'ginger teapot', 'phantom carriage', 'dune packaging', 'jasmine hammock', 'opal mirror'
];
const colors = ['scarlet', 'violet', 'saffron', 'pearl', 'maroon', 'turquoise', 'umber'];
const project = 'studio';
const makeRoom = id => ({ id, memoryProjectId: project, agentIds: [agent.id], messages: [] });
let room = makeRoom('long'), clock = Date.UTC(2026, 0, 1);
const timestamp = () => new Date(clock += 1000).toISOString();
const counts = { exchanges: 0, corrections: 0, routeChanges: 0, jsonReloads: 0, compacted: 0, browserCompacted: 0 };
const checks = {}, failures = {}, samples = {}, maxChars = {};
function check(key, ok) {
  const score = checks[key] ??= { pass: 0, total: 0 };
  score.total++;
  if (ok) score.pass++;
  else {
    const turns = failures[key] ??= [];
    if (turns.length < 4) turns.push(counts.exchanges);
  }
}
function measure(key, fn) {
  const start = performance.now();
  const result = fn();
  (samples[key] ??= []).push(performance.now() - start);
  return result;
}
function distribution(values) {
  values.sort((a,b) => a-b);
  const at = p => +values[Math.ceil(values.length * p) - 1].toFixed(3);
  return { n: values.length, p50: at(.5), p95: at(.95) };
}

function exchange(content, reply, { expected, kind, projectId = project, remember = false } = {}) {
  const n = ++counts.exchanges;
  if (n > 1 && (n - 1) % 7 === 0) counts.routeChanges++;
  const route = routes[counts.routeChanges % routes.length];
  room.memoryProjectId = projectId;
  const parentId = 'q' + n;
  room.messages.push({ id: parentId, role: 'user', author: 'You', content, createdAt: timestamp(), memoryProjectId: projectId });
  const native = measure('native', () => roomTurnContext(room, { parentId }));
  const linked = measure('linked', () => roomTurnContext(room, { parentId, linked: true }));
  const compact = measure('handoff', () => compactHandoffContext({
    room, parentId, transcript: native, backup: true, maxChars: 1200
  }));
  if (compact !== native) counts.compacted++;
  const chat = window.HexiGridBrowserChat;
  const prompt = measure('browser', () => chat.browserAgentMessages({
    room, parentMessageId: parentId, agent, settings: {},
    runtimeBinding: window.HexiGridAgentRuntimeContext.modelRoute(route)
  }));
  // The provider format joins the system prompt and message contents with newlines.
  const limit = prompt[0].content.length + 1200;
  const fitted = measure('browserFit', () => chat.fitRoomMessages(prompt, limit));
  if (fitted !== prompt) counts.browserCompacted++;
  for (const [path, rows] of Object.entries({ browser: prompt, browserFit: fitted })) {
    const system = rows[0].content;
    check(path + '.modelAndProfile', system.includes(JSON.stringify(route.model)) && system.includes(agent.personality)
      && !system.includes(JSON.stringify(routes[(counts.routeChanges + 1) % routes.length].model)));
  }
  const history = rows => rows.slice(1).map(m => m.content).join('\n');
  const browser = history(prompt), browserFit = history(fitted);
  check('browserFit.budget', fitted[0].content.length + 1 + browserFit.length <= limit);
  check('browser.budget', browser.length - prompt.length + 2 <= 16000);
  for (const [path, text] of Object.entries({ native, linked, compact, browser, browserFit })) {
    maxChars[path] = Math.max(maxChars[path] ?? 0, text.length);
    check(path + '.current', text.includes(content));
    check(path + '.scope', projectId === project ? !/FOREIGN_/.test(text) : !/STUDIO_/.test(text));
    if (path !== 'browser' && path !== 'browserFit') check(path + '.budget', text.length <= (path === 'compact' ? 1200 : 16000));
    if (expected) check(path + '.' + kind, text.includes(expected));
    if (kind === 'delayed' || kind === 'revisit') {
      const field = expected.slice(0, expected.lastIndexOf(' ') + 1);
      check(path + '.noSuperseded', colors.every(color => field + color === expected || !text.includes(field + color)));
    }
  }
  const recallDigest = measure('digest', () => explicitRecallDigest(room, agent, lineageId, parentId));
  check('memoryDesignation', Boolean(recallDigest) === remember);
  room.messages.push({ id: 'a' + n, role: 'agent', author: agent.name, agentId: agent.id, parentMessageId: parentId,
    content: reply, createdAt: timestamp(), memoryProjectId: projectId, recallDigest });
}

function detour(i) {
  const objects = ['paper', 'metal', 'glass', 'wood', 'fabric', 'stone'];
  const object = objects[Math.floor(i / 6) % objects.length];
  const place = ['library', 'cafe', 'market', 'workshop', 'school'][Math.floor(i / 36) % 5];
  switch (i % 6) {
    case 0: return [`Review the ${object} display in the ${place}. Which detail should change in draft ${i}?`,
      'The labels blend into the backdrop. I would give the heading more space and reduce glare around the samples.'];
    case 1: return [`I passed the ${place} today and saw ${i % 17 + 2} sparrows. Why do they gather on the awning?`,
      'It gives them a sheltered perch near crumbs and a clear view of people walking by.'];
    case 2: return [`Write scene ${i} in the abandoned ${place}. The map is made of ${object}. End on a sound.`,
      'I reached for the map. The lines were still warm. From the floor below came the clatter of a dropped spoon.'];
    case 3: return [`Plan space for ${i + 20} guests at the ${place} with a table of ${object} crafts.`,
      'Place the craft table by the windows and split the seating into small groups around an open central aisle.'];
    case 4: return [`Give me a playful caption for photo ${i}. A cat has fallen asleep at the ${place}.`,
      'The manager is taking a well-earned break. Please direct all questions to the nearest sunbeam.'];
    case 5: return [`In chapter ${i}, the archivist finds a ${object} key in the ${place}. What does it unlock?`,
      'It fits a drawer in the old catalog. Inside are all the letters the archivist thought she had never sent.'];
  }
}

const start = performance.now();
const chapterTurns = process.argv.includes('--extended') ? 420 : 100;
async function reopen(source) {
  const directory = await mkdtemp(join(tmpdir(), 'hexigrid-conversation-'));
  const file = join(directory, 'state');
  const key = randomBytes(32);
  const open = () => Object.assign(new EncryptedStateStore(file), { key });
  const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  try {
    const before = fingerprint(source);
    await open().write({ rooms: [source] });
    const bytes = await readFile(file);
    check('encrypted', !bytes.includes('harbor mural') && !bytes.includes('FOREIGN_'));
    const [restored] = (await open().read()).rooms;
    check('restored', restored.messages.length === source.messages.length && fingerprint(restored) === before);
    counts.encryptedReloads = (counts.encryptedReloads || 0) + 1;
    counts.largestSavedMessages = restored.messages.length;
    return restored;
  } finally {
    key.fill(0);
    await rm(directory, { recursive: true, force: true });
  }
}
for (const [chapter, topic] of topics.entries()) {
  const color = edit => colors[(chapter + edit) % colors.length];
  exchange(`Remember for the next chat only, the ${topic} must be ${color(0)}.`, 'I have the color choice.', { remember: true });
  for (let edit = 1; edit <= 6; edit++) {
    counts.corrections++;
    exchange(`Correction: ${topic} must be ${color(edit)}.`, 'I will use the revised color.', { remember: true });
  }
  const expected = `${topic} must be ${color(6)}`;
  exchange('Continue.', 'I will keep the latest choice.', { expected, kind: 'resume' });
  for (let offset = 8; offset < chapterTurns - 1; offset++) {
    if (offset === 75) {
      exchange(`STUDIO_${chapter} Which materials should I bring?`, 'STUDIO_LIST Bring tape and pencils.');
      exchange(`FOREIGN_${chapter} The ${topic} must be copper.`, 'FOREIGN_REPLY Use copper.', { projectId: 'other' });
      offset++;
    } else exchange(...detour(chapter * chapterTurns + offset));
  }
  if ((chapter + 1) % 4 === 0) room = await reopen(room);
  else {
    room = JSON.parse(JSON.stringify(room));
    counts.jsonReloads++;
  }
  exchange(`What color did I settle on for the ${topic}?`, 'I will check the latest revision.', { expected, kind: 'delayed' });
}
// All of these must be retrieved from the original owner turns. No reply or
// previous recall question repeats the expected answer.
for (const [chapter, topic] of topics.entries()) {
  exchange(`Which color did we choose for the ${topic}?`, 'I will check our notes.',
    { expected: `${topic} must be ${colors[(chapter + 6) % colors.length]}`, kind: 'revisit' });
}
room = await reopen(room);
const next = makeRoom('next'), later = makeRoom('later');
for (const target of [next, later]) {
  for (const [chapter, topic] of topics.entries()) {
    const parentId = target.id + chapter;
    target.messages.push({ id: parentId, role: 'user', content: `Recall the ${topic} color.`, createdAt: timestamp(), memoryProjectId: project });
    const recall = overrides => requestedChatMemory({ rooms: [room, next, later], target, agent, lineageId, parentId, ...overrides });
    const result = measure('crossChat', () => recall());
    if (target === next) {
      const current = colors[(chapter + 6) % colors.length];
      check('nextChat', result.includes(`${topic} must be ${current}`) &&
        colors.every(color => color === current || !result.includes(`${topic} must be ${color}`)));
      check('lineageIsolation', !recall({ lineageId: 'different-history' }));
      check('learningOff', !recall({ agent: { ...agent, learnFromConversations: false } }));
      check('privateOnly', !recall({ target: { ...target, agentIds: [agent.id, 'peer'] } }));
      check('projectIsolation', !recall({ target: { ...target, memoryProjectId: 'other',
        messages: [{ ...target.messages.at(-1), memoryProjectId: 'other' }] } }));
    } else check('nextOnlyExpired', !result);
  }
}
const latencyMs = Object.fromEntries(Object.entries(samples).map(([key, values]) => [key, distribution(values)]));
console.log(JSON.stringify({ pid: process.pid, node: process.version, scope: 'generated exchanges, no inference',
  counts, maxChars, latencyMs, elapsedMs: Math.round(performance.now() - start), checks, failures }));
if (Object.keys(failures).length) process.exitCode = 1;
