const buildRequest = /^(?:build|implement|start building|start implementing) (?:this|that|it|the plan|the project)(?: now| please)?$/;
const resume = /^(?:continue|keep going|carry on|go ahead|do (?:it|that|this)|pick up where (?:we|you) left off|resume)(?: and finish(?: (?:it|this))?)?(?: please)?$/;
const selection = /^(?:(?:actually|no)[, ]+)?(?:(?:use|choose|pick|go with|i(?:'d| would) like|i prefer|let's do) )?(?:the )?(?:(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|\d+(?:st|nd|rd|th))(?: one| option| choice| version| design)?|(?:option|choice|number|version|design) (?:#?\d+|[a-z])|#\d+)(?: instead| please)?$/;

export function nextChatOnly(text) {
  return /\b(?:next (?:chat|conversation) only|only (?:in|for) (?:the |our |my )?next (?:chat|conversation))\b/i.test(text);
}

export function excludeChatMemory(text) {
  return /\b(?:forget|(?:do not|don['’]t) (?:remember|save|store)|password|passcode|private key|secret|access token|api key|safe word)\b/i.test(text);
}

// Only a direct, self-contained request. Never infer the fact from history or an attachment.
export function ownerMemoryQuote(content) {
  const text = String(content || '').trim();
  if (text.length > 2100 || /[\r\n?]/.test(text) || nextChatOnly(text) || excludeChatMemory(text)) return '';
  const request = text.replace(/^please\s+/i, '');
  const prefix = /^remember\s+this(?:\s+fact)?(?:\s+for\s+later)?\s*:\s*/i.exec(request) ||
    /^save\s+this(?:\s+fact)?\s+(?:to|in)\s+(?:your\s+)?(?:private\s+)?(?:hexigrid\s+)?memory(?:\s+now)?(?:\s*:\s*|\.\s+)/i.exec(request) ||
    /^remember\s+that\s+(?=(?:i|my|our|we)\b)/i.exec(request);
  if (!prefix) return '';
  const quote = request.slice(prefix[0].length).trim();
  if (quote.length > 2000 || /\b(?:and then|then please|but don['’]t|(?:this|one) (?:chat|conversation) only|(?:just|only) for (?:now|today|this (?:chat|conversation))|and (?:please |also )?(?:tell|send|show|find|help|write|give|remind|create|explain|ask|call|check|look|make))\b/i.test(quote)) return '';
  return quote;
}

function normalized(content) {
  return String(content ?? '').trim().toLowerCase().replace(/’/g, "'").replace(/[ \t]+/g, ' ')
    .replace(/^(?:(?:ok(?:ay)?|yes|sure|please|now|go ahead and)[,!. ]+)+/, '').replace(/[.!]+$/, '');
}

// References guide context selection only. They never approve a tool or select a mode.
export function followUpKind(content) {
  const text = normalized(content);
  if (resume.test(text) || buildRequest.test(text) ||
      /^(?:(?:can|could|will|would) you (?:please )?)?(?:continue|resume|keep going|pick (?:it |this )?up (?:from )?where (?:we|you|i) (?:left off|stopped)|continue (?:from )?where (?:we|you|i) left off|finish (?:it|this|that)(?: up)?|get (?:it|this|that) done)(?: please)?\??$/.test(text)) return 'resume';
  if (selection.test(text)) return 'choice';
  if (/^(?:actually[, ]|i meant |correction:|no[, ]|instead[, ])/.test(text)) return 'correction';
  if (/^(?:why|how so|what do you mean|what about (?:that|the other one)|can you explain(?: that)?|are you sure)\??$/.test(text)) return 'question';
}

export function isRoomResumeRequest(content) {
  return followUpKind(content) === 'resume';
}

// Reserve a bounded part of the transcript for edits to the same request.
// These are turns in order of priority, not durable facts or permissions.
// Budget independent edits by their actual size. A long series of short
// corrections must not evict the first one after only four turns.
const MAX_EDIT_CHARS = 3600;
const recallStop = new Set(('about after again also before could from have just know like look more need only please same should some that then there these they this want were what when where which will with would your ' +
  'agent answer attempt chat event first hexigrid link message needed question record reply room send signed status time turn work remember recall earlier previous remind correction actually instead continue').split(' '));
const indexed = new WeakMap();
function recallTerms(message) {
  const prior = indexed.get(message);
  if (prior && prior.text === message.content) return prior;
  const text = message.content;
  const lower = String(text || '').trim().toLowerCase();
  const terms = new Set((lower.match(/[\p{L}\p{N}_-]{4,}/gu) || [])
    .filter(word => !recallStop.has(word)));
  // Collapse only an explicit replacement of a single, named field.
  // Questions and compound instructions aren't assertions of a new value.
  const amended = /^(?:correction[:,]|actually[, ]|i meant |instead[, ]|no, )/.test(lower);
  const statement = lower.replace(/^(?:correction[:,]|actually,?|i meant|instead,?|no,|remember(?: for (?:the )?next chat only)?,?)\s+/, '').replace(/^the /, '');
  const key = !/[?;\n]|\b(?:and|or|but|if|unless|except|not|never)\b/.test(statement) &&
    /^([\p{L}\p{N} _-]{3,90}?)\s*(?: (?:must be|should be|is|are) |[:=] )[^.!?]{1,90}[.!]?$/u.exec(statement)?.[1];
  const bonus = /\?$/.test(lower) ? -1.5 : amended ? 1.5 :
    /^(?:please )?(?:remember|always|never|keep|decision:)/.test(lower) ? 0.5 : 0;
  const entry = { text, terms, key, amended, bonus };
  indexed.set(message, entry);
  return entry;
}

// Use original owner turns, never text attributed to the owner by a peer.
// Cache tokens only. Re-evaluate scope, edits and ordering on each request.
export function selectEarlierOwners(messages, beforeIndex, currentIndex, projectId = '') {
  const current = messages[currentIndex];
  if (current?.role !== 'user' || (current.memoryProjectId || '') !== projectId) return [];
  const terms = [...recallTerms(current).terms].slice(0, 64);
  if (terms.length < 2) return [];
  const best = [];
  const replaced = new Set();
  for (let i = Math.min(beforeIndex, currentIndex) - 1; i >= 0; i--) {
    const prior = messages[i];
    if (prior.role !== 'user' || (prior.memoryProjectId || '') !== projectId || !prior.content) continue;
    const { terms: words, key, amended, bonus } = recallTerms(prior);
    if (key && replaced.has(key)) continue;
    if (key && amended) replaced.add(key);
    let hits = 0;
    for (const term of terms) if (words.has(term)) hits++;
    if (hits < 2 || best.some(entry => messages[entry.i].content === prior.content)) continue;
    const score = hits + bonus;
    if (score < 1) continue;
    if (best.length === 3 && best[2].score >= score) continue;
    best.push({ i, score });
    best.sort((a,b) => b.score - a.score || b.i - a.i);
    if (best.length > 3) best.pop();
  }
  return best.map(entry => entry.i).sort((a, b) => a - b);
}

// Find the last substantive owner turn behind a chain like "the second one" → "do that".
// The caller supplies the exact turn being dispatched, even for a delayed reply.
export function followUpAnchor(messages, index, project = '') {
  const owner = messages[index];
  if (owner?.role !== 'user' || (owner.memoryProjectId || '') !== project) return;
  const current = followUpKind(owner.content);
  if (!current) return;
  let choice;
  const corrections = [];
  const seen = new Set(), replaced = new Set();
  let remaining = MAX_EDIT_CHARS;
  const anchor = (request, proposal, correction) => ({
    request, choice, proposal, correction, corrections,
    // Search only the latest amendment and the owner's request. Earlier
    // alternatives belong in chronological history, never in the search.
    queryIndexes: current === 'resume' ? [correction, request].filter(Number.isInteger) : undefined
  });
  for (let i = index - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== 'user' || (message.memoryProjectId || '') !== project || !String(message.content || '').trim()) continue;
    const kind = followUpKind(message.content);
    if (kind === 'resume') continue;
    if (kind === 'question') continue;
    if (kind === 'correction') {
      const text = String(message.content).trim();
      const { key } = recallTerms(message);
      if (key && replaced.has(key)) continue;
      if (key) replaced.add(key);
      const cost = 80 + Math.min(text.length, corrections.length ? 750 : 1200);
      if (cost <= remaining && !seen.has(text)) {
        corrections.push(i);
        remaining -= cost;
        seen.add(text);
      }
      continue;
    }
    if (kind === 'choice') { choice ??= i; continue; }
    let proposal;
    for (let j = i + 1; j < index; j++) {
      const reply = messages[j];
      if (reply.role === 'user') break;
      if (reply.role !== 'agent' || ['completed-link', 'failed', 'cancelled-link'].includes(reply.delivery) ||
          (Object.hasOwn(reply,'memoryProjectId') && (reply.memoryProjectId || '') !== project)) continue;
      proposal ??= j;
      if (/(?:^|\n)\s*(?:1[.)]|[-*]|option 1\b)/i.test(reply.content)) proposal = j;
    }
    return anchor(i, proposal, corrections[0]);
  }
  // A selected or imported thread may start at the first edit.
  if (corrections.length) return anchor(corrections.shift());
}

// Only the owner's composer uses this. Never infer authority from agent output or history.
export function ownerModeIntent(content, current) {
  const text = normalized(content);
  if (/[\n?;]|\b(?:unless|instead|if|don't|do not|without|never|not|before|but|except|only if)\b/.test(text)) return;
  const direct = /^(?:switch|change|go|move)(?: us| this chat)? (?:back )?(?:to|into) (converse|connect|setup|plan|goal|sketch|research|build|watch)(?: mode)?(?: please)?$/.exec(text);
  if (direct) return direct[1] === 'connect' ? 'setup' : direct[1];
  if (buildRequest.test(text)) return 'build';
  if (/^(?:stop (?:planning|sketching)|back to chat|just chat|let's just talk)$/.test(text)) return 'converse';
  if (/^(?:plan (?:it|this|that|the project)|let's plan|make (?:me )?a plan)(?: first| please)?$/.test(text)) return 'plan';
  if (current === 'converse' && /^(?:remind me |(?:schedule|start|create|set|add|pause|resume|cancel|complete|update) (?:a |an |my |the |our )?(?:new |shared |recurring )?(?:goal|task|reminder|automation)\b)/.test(text)) return 'goal';
}

