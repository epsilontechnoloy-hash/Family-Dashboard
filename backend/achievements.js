// Achievements: streaks and milestones, worked out from the data the dashboard
// already keeps. Nothing is saved here — every read is computed from
// chores.json (chore streaks and badges), workouts.json (days with a done
// exercise) and people.json (who exists). Chore thresholds and pause handling
// come from ./choreStreak, the same rules the Chores board uses.

const {
  DATE_KEY_RE,
  CHORE_STREAK_DAYS,
  badgeCounts,
  isPausedDay,
  shiftDayKey,
} = require('./choreStreak');

const WORKOUT_STREAKS = [3, 7, 30];
const WORKOUT_TOTALS = [10, 25, 50];

// The chore run as it stands today. It stays alive while every day between the
// last celebrated day and today is a paused day; a real missed day ends it.
// Mirrors nextStreak() in server.js, but without writing anything.
function liveChoreStreak(person, todayKey, pause) {
  const stored = person && person.choreStreak;
  if (!stored || !Number.isFinite(stored.count) || stored.count <= 0) return 0;
  if (!DATE_KEY_RE.test(stored.last || '') || stored.last > todayKey) return 0;
  if (stored.last === todayKey) return stored.count;
  for (let day = shiftDayKey(stored.last, 1); day < todayKey; day = shiftDayKey(day, 1)) {
    if (!isPausedDay(day, pause)) return 0;
  }
  return stored.count;
}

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
  const reached = Object.fromEntries(WORKOUT_STREAKS.map(days => [days, 0]));
  let current = 0;
  let cursor = seen.has(todayKey) ? todayKey : shiftDayKey(todayKey, -1);
  while (seen.has(cursor)) {
    current += 1;
    cursor = shiftDayKey(cursor, -1);
  }
  let best = 0;
  let run = 0;
  let prev = null;
  for (const key of [...seen].sort()) {
    run = prev && shiftDayKey(prev, 1) === key ? run + 1 : 1;
    if (run > best) best = run;
    if (reached[run] !== undefined) reached[run] += 1;
    prev = key;
  }
  return { current, best, reached };
}

function personType(person) {
  if (person.type) return person.type;
  if (person.id === 'family') return 'group';
  return String(person.id).startsWith('kid') ? 'child' : 'adult';
}

// One entry in the list. `times` is how many times it was earned; an earned
// item always sits at its target, and a locked one shows `progress` toward it.
function item({ id, category, emoji, title, target, times, progress }) {
  const earned = times > 0;
  return {
    id,
    category,
    emoji,
    title,
    target,
    earned,
    earnedTimes: times,
    progress: earned ? target : Math.min(progress, target),
  };
}

function choreAchievements(record, streak) {
  const counts = badgeCounts(record);
  return CHORE_STREAK_DAYS.map(days => item({
    id: `chore-streak-${days}`,
    category: 'chores',
    emoji: '🏅',
    title: `${days}-day chore streak`,
    target: days,
    times: counts[days],
    progress: streak,
  }));
}

function workoutAchievements({ total, best, reached }) {
  return [
    ...WORKOUT_STREAKS.map(days => item({
      id: `workout-streak-${days}`,
      category: 'workouts',
      emoji: '🔥',
      title: `${days}-day workout streak`,
      target: days,
      times: reached[days],
      progress: best,
    })),
    ...WORKOUT_TOTALS.map(days => item({
      id: `workout-days-${days}`,
      category: 'workouts',
      emoji: '💪',
      title: `${days} workout days`,
      target: days,
      times: total >= days ? 1 : 0,
      progress: total,
    })),
  ];
}

function buildAchievements({ people = [], chores = {}, workouts = {}, todayKey, pause = null } = {}) {
  const chorePeople = new Map(((chores && chores.people) || []).map(p => [p.id, p]));

  return {
    people: (people || [])
      .filter(p => p && personType(p) !== 'group')
      .map(person => {
        const type = personType(person);
        const child = type === 'child';
        const record = chorePeople.get(person.id) || {};
        const choreStreak = child ? liveChoreStreak(record, todayKey, pause) : 0;
        const days = workoutDays(workouts, person.id, todayKey);
        const { current, best, reached } = workoutRuns(days, todayKey);
        return {
          id: person.id,
          name: person.name || record.name || 'Someone',
          color: person.color || record.color || '#64748b',
          photoUrl: person.photoUrl || null,
          type,
          streaks: { chores: choreStreak, workouts: { current, best } },
          achievements: [
            ...(child ? choreAchievements(record, choreStreak) : []),
            ...workoutAchievements({ total: days.length, best, reached }),
          ],
        };
      }),
  };
}

module.exports = { buildAchievements };
