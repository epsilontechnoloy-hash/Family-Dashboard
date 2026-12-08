import test from 'node:test';
import assert from 'node:assert/strict';
import { toDateStr, parseDateStr, getWeekBounds } from '../src/utils/weekDates.js';

// Golden weeks, hardcoded rather than derived, and kept identical to the table
// in backend/test/weekDates.test.mjs — the backend carries its own copy of
// getWeekBounds, and these two tests are what stop the copies drifting.
// Sunday starts, Saturday ends:
//   2026-03-08 is the US DST changeover (2am -> 3am),
//   2026-11-01 is the US DST changeover back,
//   2026-04-26 starts a week that runs April into May,
//   2026-12-27 starts a week that runs across the year boundary.
const CASES = [
  { date: '2026-03-10', start: '2026-03-08', end: '2026-03-14' },
  { date: '2026-11-03', start: '2026-11-01', end: '2026-11-07' },
  { date: '2026-05-01', start: '2026-04-26', end: '2026-05-02' },
  { date: '2027-01-01', start: '2026-12-27', end: '2027-01-02' },
];

test('getWeekBounds pins the golden Sunday-to-Saturday weeks', () => {
  for (const { date, start, end } of CASES) {
    const bounds = getWeekBounds(parseDateStr(date));
    assert.equal(toDateStr(bounds.start), start, `${date} starts its week on ${start}`);
    assert.equal(toDateStr(bounds.end), end, `${date} ends its week on ${end}`);
    assert.equal(bounds.start.getDay(), 0, 'weeks start on Sunday');
    assert.equal(bounds.end.getDay(), 6, 'weeks end on Saturday');
  }
});

test('getWeekBounds reads only the local date, not the time of day', () => {
  const { date, start } = CASES[0];
  const lateOnTheSameDay = parseDateStr(date);
  lateOnTheSameDay.setHours(23, 30);
  assert.equal(toDateStr(getWeekBounds(lateOnTheSameDay).start), start);
});
