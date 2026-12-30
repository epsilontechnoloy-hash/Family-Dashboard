// Workout-streak and workout-total rules shared by the Achievements tab
// (achievements.js) and the Workouts tab (server.js).

const { DATE_KEY_RE, shiftDayKey } = require('./choreStreak');

// Streak badges repeat: every separate run that reaches a target earns it again.
const WORKOUT_STREAK_DAYS = [3, 7, 30];
// Workout-day totals are earned once, when the count first reaches them.
const WORKOUT_TOTAL_DAYS = [10, 25, 50];

// Sorted YYYY-MM-DD keys up to today where this person has at least one done
// exercise. Future-dated entries are plans, not finished workouts.
function workoutDays(workouts, personId, todayKey) {
  const days = (workouts && workouts.days) || {};
  const keys = [];
  for (const [key, byPerson] of Object.entries(days)) {
    if (!DATE_KEY_RE.test(key) || key > todayKey) continue;
    const entries = byPerson && byPerson[personId];
    if (Array.isArray(entries) && entries.some(e => e && e.done)) keys.push(key);
  }
  return keys.sort();
}

// Walks the finished workout days once. `current` is the run alive today (or
// ending yesterday, so a morning before today's workout does not look broken);
// `best` is the longest run; `reached[days]` counts how many separate runs
// reached that length, so every repeat earning shows its own count.
function workoutRuns(dayKeys, todayKey) {
  const seen = new Set(dayKeys);
  const reached = Object.fromEntries(WORKOUT_STREAK_DAYS.map(days => [days, 0]));
  let current = 0;
  let cursor = seen.has(todayKey) ? todayKey : shiftDayKey(todayKey, -1);
  while (seen.has(cursor)) {
    current += 1;
    cursor = shiftDayKey(cursor, -1);
  }
  let best = 0;
  let run = 0;
  let prev = null;
  for (const key of seen) {
    run = prev && shiftDayKey(prev, 1) === key ? run + 1 : 1;
    if (run > best) best = run;
    if (reached[run] !== undefined) reached[run] += 1;
    prev = key;
  }
  return { current, best, reached };
}

// Everything the workout badges are worked out from: the total finished days,
// the live and best run, and how many separate runs reached each streak.
function workoutSummary(workouts, personId, todayKey) {
  const days = workoutDays(workouts, personId, todayKey);
  return { total: days.length, ...workoutRuns(days, todayKey) };
}

// The badge a toggle has just earned, picking the highest target when one tick
// crosses more than one: a run that reached a streak target again, or a
// workout-day total crossed for the first time. Null when nothing new was won.
function newWorkoutBadge(before, after) {
  const earned = [
    ...WORKOUT_STREAK_DAYS.filter(d => after.reached[d] > before.reached[d])
      .map(target => ({ kind: 'streak', target, times: after.reached[target] })),
    ...WORKOUT_TOTAL_DAYS.filter(d => before.total < d && after.total >= d)
      .map(target => ({ kind: 'days', target, times: 1 })),
  ].sort((a, b) => a.target - b.target);
  return earned[earned.length - 1] || null;
}

module.exports = {
  WORKOUT_STREAK_DAYS,
  WORKOUT_TOTAL_DAYS,
  workoutSummary,
  newWorkoutBadge,
};
