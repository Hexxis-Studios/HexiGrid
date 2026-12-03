export function validDailyTime(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

// Host-local calendar time follows the host's time zone and daylight saving.
// On a skipped DST time, Date advances to the first corresponding valid time.
export function nextDailyTime(value, after = Date.now()) {
  if (!validDailyTime(value) || !Number.isFinite(after)) throw new Error('Choose a valid daily time.');
  const [hours, minutes] = value.split(':').map(Number);
  const date = new Date(after);
  date.setHours(hours, minutes, 0, 0);
  if (date.getTime() <= after) {
    date.setDate(date.getDate() + 1);
    date.setHours(hours, minutes, 0, 0);
  }
  return date.toISOString();
}
