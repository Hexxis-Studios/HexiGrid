import { sanitizeCommunicationGuide } from './communication.mjs';
import { randomUUID } from 'node:crypto';

const GOAL_STATUSES = new Set(['active', 'paused', 'complete']);

export function workspaceGoalId(goal) {
  return typeof goal?.id === 'string' && goal.id.trim() ? goal.id : 'active-goal';
}

function keepGoalHistory(settings, goal, timestamp, { archive = false } = {}) {
  if (!goal?.title) return;
  const entry = {
    ...goal,
    id: workspaceGoalId(goal),
    status: goal.status === 'complete' ? 'complete' : 'archived',
    archivedAt: timestamp,
    ...(archive && goal.status !== 'complete' ? { archivedStatus: goal.status || 'active' } : {})
  };
  const history = Array.isArray(settings.goalHistory) ? settings.goalHistory : [];
  settings.goalHistory = [entry, ...history.filter(item => item?.id !== entry.id)];
}

export function normalizeWorkspaceGoalSettings(settings) {
  if (!settings || typeof settings !== 'object') return settings;
  const goal = settings.activeGoal && typeof settings.activeGoal === 'object' ? settings.activeGoal : {};
  const title = typeof goal.title === 'string' ? goal.title.trim().slice(0, 240) : '';
  settings.activeGoal = title ? {
    ...goal,
    id: workspaceGoalId(goal),
    title,
    status: GOAL_STATUSES.has(goal.status) ? goal.status : 'active',
    createdAt: typeof goal.createdAt === 'string' ? goal.createdAt : null,
    updatedAt: typeof goal.updatedAt === 'string' ? goal.updatedAt : null,
    completedAt: typeof goal.completedAt === 'string' ? goal.completedAt : null
  } : { ...goal, id: null, title: '', status: 'idle', createdAt: null, updatedAt: null, completedAt: null };
  settings.goalHistory = Array.isArray(settings.goalHistory)
    ? settings.goalHistory.filter(item => item && typeof item.title === 'string' && item.title.trim())
        .map(item => ({ ...item, id: workspaceGoalId(item), title: item.title.trim().slice(0, 240) }))
    : [];
  return settings;
}

export function setWorkspaceGoal(settings, value, timestamp) {
  const title = typeof value.title === 'string' ? value.title.trim().slice(0, 240) : '';
  normalizeWorkspaceGoalSettings(settings);
  const current = settings.activeGoal;
  if (!title) {
    keepGoalHistory(settings, current, timestamp, { archive: true });
    settings.activeGoal = { id: null, title: '', status: 'idle', createdAt: null, updatedAt: timestamp, completedAt: null };
    return settings.activeGoal;
  }

  const restoreId = typeof value.id === 'string' ? value.id : '';
  const history = settings.goalHistory || [];
  const restore = restoreId ? history.find(item => item.id === restoreId) : null;
  if (restore) {
    if (current.title && workspaceGoalId(current) !== restore.id) keepGoalHistory(settings, current, timestamp, { archive: true });
    settings.goalHistory = (settings.goalHistory || history).filter(item => item.id !== restore.id);
    settings.activeGoal = {
      ...restore,
      title,
      status: GOAL_STATUSES.has(value.status) ? value.status : 'active',
      archivedAt: null,
      archivedStatus: null,
      completedAt: null,
      updatedAt: timestamp
    };
    return settings.activeGoal;
  }

  const sameGoal = current.title === title || (restoreId && restoreId === current.id);
  if (current.title && !sameGoal) keepGoalHistory(settings, current, timestamp, { archive: true });
  const status = GOAL_STATUSES.has(value.status) ? value.status : sameGoal && GOAL_STATUSES.has(current.status) ? current.status : 'active';
  settings.activeGoal = {
    id: sameGoal ? workspaceGoalId(current) : randomUUID(),
    title,
    status,
    createdAt: sameGoal ? current.createdAt || timestamp : timestamp,
    updatedAt: timestamp,
    completedAt: status === 'complete' ? current.status === 'complete' ? current.completedAt || timestamp : timestamp : null,
    description: typeof value.description === 'string' ? value.description.slice(0, 4000) : sameGoal ? current.description || '' : ''
  };
  return settings.activeGoal;
}

export function setWorkspaceCommunication(settings, value, timestamp) {
  settings.communicationGuide = { ...sanitizeCommunicationGuide(value), updatedAt: timestamp };
}
