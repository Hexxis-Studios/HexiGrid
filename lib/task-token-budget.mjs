export const MAX_TASK_TOKEN_BUDGET = 1_000_000;
export const MAX_RESERVED_TOKEN_BUDGET = 1_000_000_000;

export function normalizeTaskTokenBudget(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TASK_TOKEN_BUDGET) {
    throw new Error(`Per-run token ceiling must be empty or an integer from 1 to ${MAX_TASK_TOKEN_BUDGET}.`);
  }
  return value;
}

export function estimateTaskInputTokens(value) {
  return Math.max(1, Math.ceil(Buffer.byteLength(String(value || ''), 'utf8') / 4));
}

const tokenCount = value => Number.isSafeInteger(value) && value > 0 ? value : 0;

// Normal completion and restart recovery expose the same count-only trace.
export function taskUsageEntry(item) {
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  return {
    model: typeof item.model === 'string' ? item.model.slice(0, 320) : '',
    inputTokens: count(item.inputTokens), outputTokens: count(item.outputTokens),
    estimated: typeof item.estimated === 'boolean' ? item.estimated : null,
    ...(['failed', 'rejected'].includes(item.attemptStatus) && { attemptStatus: item.attemptStatus }),
    ...(item.unconfirmed === true && { unconfirmed: true })
  };
}

/**
 * Synchronous reservations prevent overlapping model calls in one task cycle
 * from all spending the same remaining allowance. Providers still report the
 * authoritative token counts after a response; input estimates are provisional.
 */
export function createTokenBudgetReservations() {
  const inFlight = new Map();

  function heldFor(groupId) {
    return [...(inFlight.get(groupId)?.values() || [])].reduce((sum, value) => sum + value, 0);
  }

  function release(groupId, reservationId) {
    const group = inFlight.get(groupId);
    if (!group) return;
    group.delete(reservationId);
    if (!group.size) inFlight.delete(groupId);
  }

  return {
    reserve({ limit, groupId, inputText, maxOutputTokens, usage = [], runs = [], usedTokens, unconfirmedTokens,
      errorCode = 'TASK_TOKEN_BUDGET_EXHAUSTED',
      errorMessage = 'This task reached its per-run token ceiling. Increase the ceiling or create a new task run.' }) {
      if (limit === undefined || limit === null) return null;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_RESERVED_TOKEN_BUDGET) {
        throw new Error(`Token reservation limit must be an integer from 1 to ${MAX_RESERVED_TOKEN_BUDGET}.`);
      }
      const budget = limit;
      if (typeof groupId !== 'string' || !groupId) throw new Error('Token reservation needs a budget group.');
      if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) throw new Error('This model route cannot enforce an output-token ceiling.');

      const groupRunIds = new Set([groupId, ...runs.filter(run => run?.tokenBudgetGroupId === groupId).map(run => run.id).filter(Boolean)]);
      const used = Number.isSafeInteger(usedTokens) && usedTokens >= 0 ? usedTokens : usage
        .filter(item => item?.taskBudgetGroupId === groupId || groupRunIds.has(item?.taskRunId))
        .reduce((sum, item) => sum + tokenCount(item.inputTokens) + tokenCount(item.outputTokens), 0);
      const unconfirmed = Number.isSafeInteger(unconfirmedTokens) && unconfirmedTokens >= 0 ? unconfirmedTokens : runs
        .filter(run => (run?.tokenBudgetGroupId || run?.id) === groupId)
        .reduce((sum, run) => sum + tokenCount(run.unconfirmedTokenReservation), 0);
      const inputTokens = estimateTaskInputTokens(inputText);
      const remaining = budget - used - unconfirmed - heldFor(groupId) - inputTokens;
      if (remaining < 1) {
        throw Object.assign(new Error(errorMessage), {
          status: 429, code: errorCode
        });
      }

      const outputTokenLimit = Math.min(maxOutputTokens, remaining);
      const reservedTokens = inputTokens + outputTokenLimit;
      const reservationId = Symbol('task-token-reservation');
      if (!inFlight.has(groupId)) inFlight.set(groupId, new Map());
      inFlight.get(groupId).set(reservationId, reservedTokens);
      let settled = false;

      return {
        outputTokenLimit,
        inputTokens,
        reservedTokens,
        release() {
          if (settled) return;
          settled = true;
          release(groupId, reservationId);
        },
        holdOnUncertainFailure(run, tokens = reservedTokens) {
          if (settled) return;
          settled = true;
          if (run && (run.tokenBudgetGroupId || run.id) === groupId) {
            run.unconfirmedTokenReservation = tokenCount(run.unconfirmedTokenReservation) + (tokenCount(tokens) || reservedTokens);
          }
          release(groupId, reservationId);
        }
      };
    }
  };
}

// Kept as a source-compatible name for the task route while all callers share
// the same small in-memory reservation implementation.
export const createTaskTokenReservations = createTokenBudgetReservations;
