import { validDailyTime } from './task-daily-schedule.mjs';

export function quietHours(value) {
  if (value === null) return null;
  if (!validDailyTime(value?.start) || !validDailyTime(value?.end) || value.start === value.end)
    throw new Error('Choose different start and end times for quiet hours.');
  return { start: value.start, end: value.end };
}

export function inQuietHours(hours, timestamp) {
  if (!hours) return false;
  const date = new Date(timestamp);
  const time = [date.getHours(), date.getMinutes()].map(v => String(v).padStart(2, '0')).join(':');
  return hours.start < hours.end ? time >= hours.start && time < hours.end
    : time >= hours.start || time < hours.end;
}

// Select only. Never consume an event, authorize work or move a due time here.
export function dueBackgroundTasks(tasks, active, settings, timestamp) {
  const slots = Math.max(1, Number(settings.maxConcurrent || 1)) - active.size;
  if (slots <= 0 || inQuietHours(settings.quietHours, timestamp)) return [];
  const due = [];
  for (const task of tasks) {
    if (task.status !== 'running' || active.has(task.id)) continue;
    if (task.triggerMode === 'webhook' && (task.webhook?.enabled !== true ||
        !Array.isArray(task.webhook.pendingEvents) || !task.webhook.pendingEvents.length)) continue;
    const dueAt = Date.parse(task.nextRunAt || task.updatedAt || task.createdAt);
    if (task.nextRunAt && !(dueAt <= timestamp)) continue;
    due.push({ task, time: Number.isFinite(dueAt) ? dueAt : 0 });
  }
  return due.sort((a,b) => a.time - b.time).slice(0, slots).map(entry => entry.task);
}
