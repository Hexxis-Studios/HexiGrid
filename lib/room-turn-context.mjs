const MAX_RECENT_MESSAGES = 24;
const MAX_RECENT_CHARS = 16_000;
const MAX_CURRENT_REQUEST_CHARS = 8_000;
const CONTINUE_REQUEST = /^(?:please\s+)?(?:continue|keep going|carry on|go ahead)(?:\s+and\s+finish(?:\s+(?:it|this))?)?(?:\s+please)?[.!\s]*$/i;

export function isRoomResumeRequest(text) {
  return CONTINUE_REQUEST.test(String(text || '').trim());
}

function isOwnerMessageInProject(message, projectId) {
  return message?.role === 'user' && (message.memoryProjectId || '') === projectId;
}

export function earlierRoomResumeRequest(room, parentIndex) {
  const messages = room.messages || [];
  const parent = messages[parentIndex];
  const projectId = room.memoryProjectId || '';
  if (!isOwnerMessageInProject(parent, projectId) || !isRoomResumeRequest(parent.content)) return null;
  for (let index = parentIndex - 1; index >= 0; index--) {
    const message = messages[index];
    if (isOwnerMessageInProject(message, projectId) &&
        String(message.content || '').trim() && !isRoomResumeRequest(message.content)) return message;
  }
  return null;
}

const ASSIGNMENT_NEXT_STEPS = new Map([
  ['offered', 'Review the assignment and accept it if appropriate.'],
  ['declined', 'Wait for the owner to revise or reassign it.'],
  ['accepted', 'Resume the accepted assignment.'],
  ['running', 'Check the running assignment before starting more work.'],
  ['awaiting_review', 'Wait for independent review of the submitted result.'],
  ['needs_changes', 'Read the saved review and address the requested changes.'],
  ['waiting_approval', 'Check the pending owner approval before proceeding.'],
  ['blocked', 'Inspect the blocker before attempting any more work.'],
  ['failed', 'Inspect the last run before deciding whether to retry.'],
  ['paused', 'Check with the owner before resuming the paused assignment.']
]);

export function roomProjectAssignmentBrief(room, agentId, tasks, runs) {
  if (!room?.memoryProjectId || room.archived || !room.agentIds?.includes(agentId)) return '';
  const assignments = tasks.filter(task => task.kind === 'assignment' && task.originRoomId === room.id &&
    task.originProjectId === room.memoryProjectId && task.agentId === agentId)
    .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
  const current = assignments.find(task => ASSIGNMENT_NEXT_STEPS.has(task.status));
  const reviewed = latestRetainedReview(assignments, runs);
  const taskReference = task => ({ id: task.id, name: String(task.name || '').slice(0, 120) });
  const brief = {
    project: room.memoryProjectId,
    ...(current ? { assignment: { ...taskReference(current), status: current.status, next: ASSIGNMENT_NEXT_STEPS.get(current.status) } } : {}),
    ...(reviewed ? { lastVerifiedAssignment: { ...taskReference(reviewed), runId: reviewed.lastRunId, reviewRunId: reviewed.review.runId } } : {})
  };
  return current || reviewed ? 'Project resume brief (saved task references only, no new authorization)\n' + JSON.stringify(brief) : '';
}

function latestRetainedReview(assignments, runs) {
  const hasVerifiedReview = task => task.status === 'completed' && task.review?.verdict === 'verified';
  const newest = assignments.find(hasVerifiedReview);
  if (!newest) return undefined;
  // The newest run pair is usually at the front. Stop there if both records
  // survived retention, otherwise read the remaining history only once.
  const retained = new Map();
  let candidates, candidateIds;
  const hasRunPair = (task, records) => records?.get(task.review.runId) === true && records.has(task.lastRunId);
  for (const run of runs) {
    if (run.status !== 'completed') continue;
    if (run.taskId !== newest.id) {
      if (!candidateIds) {
        candidates = assignments.filter(hasVerifiedReview);
        candidateIds = new Set(candidates.map(task => task.id));
      }
      if (!candidateIds.has(run.taskId)) continue;
    }
    let records = retained.get(run.taskId);
    if (!records) retained.set(run.taskId, records = new Map());
    records.set(run.id, run.kind === 'review' || records.get(run.id) === true);
    if (run.taskId === newest.id && hasRunPair(newest, records)) return newest;
  }
  return candidates?.find(task => hasRunPair(task, retained.get(task.id)));
}
const COMMON_WORDS = new Set('about after again also before could from have just know like look more need only please same should some that then there these they this want were what when where which will with would your'.split(' '));
const contextWords = text => new Set((String(text || '').toLowerCase().match(/[\p{L}\p{N}_-]{4,}/gu) || [])
  .filter(word => !COMMON_WORDS.has(word)));
const ownerTerms = new WeakMap();

function earlierOwnerMatches(messages, end, currentRequest, previousRequest, terms, projectId) {
  if (terms.size < 2) return [];
  const best = [];
  for (let index = end - 1; index >= 0; index--) {
    const message = messages[index];
    if (!isOwnerMessageInProject(message, projectId) || message === currentRequest || message === previousRequest) continue;
    let cached = ownerTerms.get(message);
    if (!cached || cached.content !== message.content) {
      cached = { content: message.content, words: contextWords(message.content) };
      ownerTerms.set(message, cached);
    }
    let score = 0;
    for (const word of terms) if (cached.words.has(word)) score++;
    if (score < 2 || (best.length === 3 && score <= best[2].score)) continue;
    best.push({ score, index, content: excerpt(String(message.content || ''), 600) });
    best.sort((a, b) => b.score - a.score || b.index - a.index);
    if (best.length > 3) best.pop();
    if (best.length === 3 && best[2].score === terms.size) break;
  }
  return best.sort((a,b) => a.index - b.index);
}

export function ownerMessageFolder(content) {
  const match = String(content || '').match(/(?:^|[\s`"'])((?:[a-z]:[\\/])[^\r\n`"<>]+?)(?=[`"\r\n]|$)/i);
  return match?.[1].trim() || '';
}

export function latestOwnerFolder(room, parentId) {
  const messages = room.messages || [];
  const index = parentId ? messages.findIndex(message => message.id === parentId) : -1;
  const projectId = room.memoryProjectId || '';
  let candidate = '';
  for (let cursor = index < 0 ? messages.length - 1 : index; cursor >= 0; cursor--) {
    const message = messages[cursor];
    if (!isOwnerMessageInProject(message, projectId)) continue;
    const folder = ownerMessageFolder(message.content);
    if (!folder) continue;
    if (candidate && folder !== candidate) return '';
    candidate = folder;
  }
  return candidate;
}

function approvalLine(message, now) {
  const approval = message.chatApproval;
  if (!approval) return '';
  const status = approval.status === 'pending' && Date.parse(approval.expiresAt) <= now ? 'expired' : approval.status;
  const label = ({
    pending: 'waiting for owner approval',
    'allowed-once': 'approved for the requested operation',
    'allowed-in-chat': 'approved for this chat within the recorded scope',
    completed: 'one-time approval finished and is no longer active',
    failed: 'the one-time operation failed and access is no longer active',
    denied: 'declined by the owner',
    revoked: 'revoked',
    expired: 'expired'
  })[status];
  return label ? ` [Current decision: ${label}.]` : '';
}

function excerpt(text, limit) {
  if (text.length <= limit) return text;
  const separator = '\n[… middle omitted …]\n';
  const half = Math.floor((limit - separator.length) / 2);
  return text.slice(0, half) + separator + text.slice(-(limit - separator.length - half));
}

export function roomTurnContext(room, { parentId, linked = false, now = Date.now() } = {}) {
  const messages = room.messages || [];
  const parent = (parentId && messages.find(message => message.id === parentId &&
    (message.role === 'user' || (message.role === 'agent' && message.messageType === 'agent-handoff')))) ||
    messages.findLast(message => message.role === 'user');
  const parentIndex = messages.indexOf(parent);
  const previousRequest = earlierRoomResumeRequest(room, parentIndex);
  const makeLine = (message, limit) => {
    const content = excerpt(String(message.content || ''), limit);
    return `${String(message.author || message.role).slice(0, 120)}: ${content}${linked ? '' : approvalLine(message, now)}`;
  };
  const currentRequestLabel = 'Current request — ';
  const parentLine = parent ? makeLine(parent, MAX_CURRENT_REQUEST_CHARS) : '';
  const previousLine = previousRequest ? 'Earlier owner message for this follow-up — ' + makeLine(previousRequest, 1_600) : '';
  const context = [];
  let chars = (parent ? parentLine.length + currentRequestLabel.length + 1 : 0) + (previousLine ? previousLine.length + 1 : 0);
  const nextOwnerIndex = linked && parentIndex >= 0
    ? messages.findIndex((message, index) => index > parentIndex && message.role === 'user') : -1;
  const contextEnd = nextOwnerIndex >= 0 ? nextOwnerIndex : messages.length;
  const recentStart = Math.max(0, contextEnd - (linked ? 18 : MAX_RECENT_MESSAGES));
  let oldestRecent = recentStart;
  for (let index = contextEnd - 1; index >= recentStart; index--) {
    const message = messages[index];
    if (message === parent || message === previousRequest) continue;
    if (message.role === 'system' && (linked || message.linkedTurn)) continue;
    if (linked && !['user', 'agent'].includes(message.role)) continue;
    const line = makeLine(message, 4200);
    if (chars + line.length > MAX_RECENT_CHARS) {
      oldestRecent = index + 1;
      break;
    }
    context.unshift({ index, line });
    chars += line.length + 1;
  }
  if (parent) context.push({ index: linked ? contextEnd : parentIndex, line: linked || parentIndex < oldestRecent ? currentRequestLabel + parentLine : parentLine });
  if (previousRequest) context.push({ index: messages.indexOf(previousRequest), line: previousLine });
  context.sort((a, b) => a.index - b.index);
  const earlier = [];
  const ownerQuestion = previousRequest?.content || (parent?.role === 'user' ? parent.content : '') || '';
  const terms = contextWords(ownerQuestion);
  const addEarlier = line => {
    if (chars + line.length > MAX_RECENT_CHARS) return;
    earlier.push(line);
    chars += line.length + 1;
  };
  if (!linked && /\b(?:folder|directory|project|path|access|files?)\b/i.test(ownerQuestion)) {
    const folder = latestOwnerFolder(room, parentId);
    if (folder && !context.some(({ index, line }) => messages[index].role === 'user' && line.includes(folder))) {
      addEarlier(`Earlier folder typed by the owner: ${JSON.stringify(folder)}. This is a reference only. Use the live approval state for access.`);
    }
  }
  for (const match of earlierOwnerMatches(messages, oldestRecent, parent, previousRequest, terms, room.memoryProjectId || '')) {
    addEarlier(`Relevant earlier owner message: ${match.content}`);
  }
  return [...earlier, ...context.map(message => message.line)].join('\n');
}
