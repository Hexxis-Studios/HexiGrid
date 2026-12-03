import test from 'node:test';
import assert from 'node:assert/strict';
import { validDailyTime, nextDailyTime } from '../lib/task-daily-schedule.mjs';

test('daily schedules choose the next host-local calendar time', () => {
  const morning=new Date(2026,0,10,8,30).getTime();
  const today=new Date(nextDailyTime('09:00',morning));
  assert.equal(today.getDate(),10); assert.equal(today.getHours(),9); assert.equal(today.getMinutes(),0);
  const tomorrow=new Date(nextDailyTime('09:00',today.getTime()));
  assert.equal(tomorrow.getDate(),11); assert.equal(tomorrow.getHours(),9);
  for(const value of ['24:00','9:00','12:60','',null]) assert.equal(validDailyTime(value),false);
});

test('daily times follow daylight-saving transitions without drifting an hour', () => {
  const prior=process.env.TZ;
  try {
    process.env.TZ='America/New_York';
    const beforeSpring=new Date('2026-03-07T15:00:00Z').getTime();
    assert.equal(nextDailyTime('09:00',beforeSpring),'2026-03-08T13:00:00.000Z');
    const beforeFall=new Date('2026-10-31T15:00:00Z').getTime();
    assert.equal(nextDailyTime('09:00',beforeFall),'2026-11-01T14:00:00.000Z');
  } finally { if(prior===undefined) delete process.env.TZ; else process.env.TZ=prior; }
});
