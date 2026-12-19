import { createHash } from 'node:crypto';
import { assertNoActiveSkillNameCollision, createAgentSkill } from './agent-skills.mjs';
import { verifiedPracticePair } from './agent-skill-practice.mjs';

// Only host-recorded task actions have procedural meaning here. Never use a
// tool argument, model-supplied tool name, file path or result as skill text.
const steps = new Map([
  ['workspace:list', ['read_local', 'low', 'List the approved folder. Identify the requested files and flag ambiguous names.']],
  ['workspace:read', ['read_local', 'low', 'Read the selected file. Check the relevant section and retain its current hash for any approved edit.']],
  ['workspace:write', ['write_workspace', 'medium', 'Save only the requested output. Use create-only for a new file or require the current hash before updating an existing file.']],
  ['workspace:replace', ['write_workspace', 'medium', 'Check the target passage is unique. Replace just that passage against the current hash and stop if the file changed.']]
]);

// Choose from local vocabulary. Even a task title can contain private material.
const subjects = [
  [/\binvoices?\b/i, 'invoice', 'Check dates, line totals and currency against the requested invoice period.'],
  [/\b(?:csv|spreadsheets?)\b/i, 'spreadsheet', 'Compare the requested column names and row counts with the source. Flag missing or duplicate keys.'],
  [/\b(?:logs?|diagnostics?)\b/i, 'log', 'Match entries to the requested time range. Separate observed errors from possible causes.'],
  [/\b(?:config|configuration|settings)\b/i, 'configuration', 'Check the affected keys and preserve unrelated settings. Omit sensitive values.'],
  [/\b(?:reports?|summaries|summary)\b/i, 'report', 'Check each reported finding against the selected sources and flag gaps in coverage.'],
  [/\b(?:readme|documents?|documentation)\b/i, 'document', 'Check headings and references against the requested sections. Preserve unrelated sections.']
];

function trace(state, run) {
  if (!run.practiceEvidence || !/^run-[a-f0-9]{8}$/.test(run.id) || run.status !== 'completed' ||
      run.verification?.status !== 'passed' || run.trigger || !Array.isArray(run.receipts)) return;
  const receipts = state.receipts.filter(r => r.taskRunId === run.id && r.source === 'task' && r.capability !== 'schedule').reverse();
  if (receipts.length < 2 || receipts.length > 12 || new Set(receipts.map(r => r.id)).size !== receipts.length ||
      run.receipts.some(r => ['failed','denied','accepted','blocked','cancelled'].includes(r.status) ||
        (steps.has(r.action) && !receipts.some(item => item.id === r.id)))) return;
  const sequence = [];
  for (const receipt of receipts) {
    const step = steps.get(receipt.action);
    if (!step || !receipt.id || receipt.agentId !== run.agentId || receipt.status !== 'completed' ||
        receipt.capability !== step[0] || receipt.risk !== step[1] ||
        !run.receipts.some(r => r.id === receipt.id && r.action === receipt.action &&
          r.status === receipt.status && r.capability === receipt.capability && r.risk === receipt.risk)) return;
    sequence.push(receipt.action);
  }
  if (!sequence.includes('workspace:read') || new Set(sequence).size < 2) return;
  const evidence = createHash('sha256').update(JSON.stringify([run.practiceEvidence,
    receipts.map(r => [r.id, r.action, r.createdAt])])).digest('hex');
  return { sequence, evidence };
}

export function recordWorkflowEvidence(state, run) {
  const observed = trace(state, run);
  if (observed) run.workflowEvidence = observed.evidence;
}

function proposal(state, agent, task, connection, run) {
  if (state.memoryLearningPaused || !agent.autonomy?.enabled || !run.workflowEvidence ||
      (connection && (connection.status !== 'connected' ||
        !['tasks','workbench-read','workbench-skills-edit'].every(grant => connection.capabilities?.includes(grant))))) return;
  const { previous, repair } = verifiedPracticePair(state, task, agent, connection, run) || {};
  if (!previous?.workflowEvidence) return;
  const first = trace(state, previous), last = trace(state, run);
  if (first?.evidence !== previous.workflowEvidence || last?.evidence !== run.workflowEvidence ||
      first.sequence.join() !== last.sequence.join()) return;
  const lineageId = agent.continuityLineage.id;
  const scoped = item => item.agentId === agent.id && item.lineageId === lineageId;
  if (state.agentSkillQuarantines?.some(item => scoped(item) && item.status === 'pending')) return;
  const actions = last.sequence;
  const editing = actions.some(action => steps.get(action)[0] === 'write_workspace');
  const subject = subjects.find(([pattern]) => pattern.test(task.name)) ||
    subjects.find(([pattern]) => pattern.test(task.prompt));
  const name = (editing ? 'Update ' : 'Inspect ') + (subject?.[1] || 'project') + ' files with reply checks';
  const procedure = actions.map((action, index) => {
    const readback = action === 'workspace:read' && actions.slice(0,index).some(item => steps.get(item)[0] === 'write_workspace');
    return (index + 1) + '. ' + (readback ? 'Reopen the saved output and compare the requested changes with the saved content.' : steps.get(action)[2]);
  });
  if (subject) procedure.push((procedure.length + 1) + '. ' + subject[2]);
  if (repair.has('required')) procedure.push((procedure.length + 1) + '. Match each requested item to a part of the deliverable. Flag any missing item before submitting.');
  if (repair.has('forbidden')) procedure.push((procedure.length + 1) + '. Check the final reply against the exclusions in the brief. Remove unwanted material without dropping required details.');
  const draft = {
    name,
    whenToUse: 'For a checked task to ' + (editing ? 'edit' : 'review') + ' ' + (subject?.[1] || 'project') +
      ' files in the currently approved workspace. Confirm the scope and required permissions before each step.',
    procedure: procedure.join('\n'),
    successCheck: 'Confirm every required action completed. Run the current task’s reply checks before reporting success. ' +
      'If a required phrase is missing or a forbidden phrase appears, correct the reply and check again without repeating completed actions.'
  };
  // Also respect a renamed or retired draft and a pending owner review.
  if (state.agentSkills?.some(item => scoped(item) && item.revisions.some(revision =>
    revision.name.toLowerCase() === name.toLowerCase() || revision.procedure === draft.procedure))) return;
  const why = 'Runs ' + previous.id + ' and ' + run.id + ' completed the same ' + actions.length +
    ' workspace steps. Both passed all ' + run.verification.total + ' reply checks.' +
    (repair.size ? ' The preceding reply failed checks. The draft includes a safeguard for that failure.' : '') +
    ' Review the procedure before confirming it.';
  return { draft, why, lineageId, evidence: [first.evidence, last.evidence] };
}

// Use the existing encrypted save queue. Never expose the draft or receipt
// before persistence, and check current authority again at the publish boundary.
export async function saveWorkflowDraft({ state, agent, task, connection, run, allowed, now, addReceipt, saveState }) {
  if (!run.workflowEvidence || !allowed()) return;
  const candidate = proposal(state, agent, task, connection, run);
  if (!candidate) return;
  const skill = createAgentSkill(candidate.draft, { agentId: agent.id, lineageId: candidate.lineageId,
    by: 'workflow-practice', why: candidate.why, at: now() });
  const receipt = addReceipt({ agentId: agent.id, action: 'agent-skill:workflow-draft', capability: 'self_modify',
    risk: 'high', status: 'completed', source: 'agent-skills', taskRunId: run.id,
    detail: 'Two checked task runs produced a skill draft for owner review. No permissions or active guidance changed.' }, { receipts: [] });
  const guard = () => {
    if (!allowed() || JSON.stringify(proposal(state, agent, task, connection, run)) !== JSON.stringify(candidate))
      throw new Error('Workflow evidence or permission changed before the draft could be saved.');
    assertNoActiveSkillNameCollision(state.agentSkills || [], skill);
  };
  const publish = target => {
    target.agentSkills = [...(target.agentSkills || []), skill];
    target.receipts = [receipt, ...(target.receipts || [])].slice(0,10000);
    return target;
  };
  await saveState({ assertAuthorized: guard, prepareSnapshot: publish, commit: () => publish(state) });
  return skill;
}
