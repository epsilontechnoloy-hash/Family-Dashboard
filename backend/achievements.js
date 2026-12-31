// Achievements: streaks and milestones, worked out from the data the dashboard
// already keeps. Nothing is saved here — every read is computed from
// chores.json (chore streaks and badges), workouts.json (days with a done
// exercise) and people.json (who exists). Chore thresholds and pause handling
// come from ./choreStreak and workout rules from ./workoutStreak, the same
// rules the Chores and Workouts tabs use.

const {
  CHORE_STREAK_DAYS,
  badgeCounts,
  liveChoreStreak,
} = require('./choreStreak');
const {
  WORKOUT_STREAK_DAYS,
  WORKOUT_TOTAL_DAYS,
  workoutSummary,
} = require('./workoutStreak');

function personType(person) {
  if (person.type) return person.type;
  if (person.id === 'family') return 'group';
  return String(person.id).startsWith('kid') ? 'child' : 'adult';
}

// One entry in the list. `times` is how many times it was earned; an earned
// item always sits at its target, and a locked one shows `progress` toward it.
// Repeatable items also get `nextProgress` once earned: how many days of the
// current run count toward earning it again.
function item({ id, category, emoji, title, target, times, progress, next = null }) {
  const earned = times > 0;
  const result = {
    id,
    category,
    emoji,
    title,
    target,
    earned,
    earnedTimes: times,
    progress: earned ? target : Math.min(progress, target),
  };
  if (earned && next !== null) result.nextProgress = next;
  return result;
}

// Days of the current run that count toward earning the same target again. A
// run that already crossed it sits at 0, because one run earns a target once,
// so the next repeat needs a fresh run.
function repeatProgress(run, target) {
  return run < target ? run : 0;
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
    next: repeatProgress(streak, days),
  }));
}

function workoutAchievements({ total, best, reached, current }) {
  return [
    ...WORKOUT_STREAK_DAYS.map(days => item({
      id: `workout-streak-${days}`,
      category: 'workouts',
      emoji: '🔥',
      title: `${days}-day workout streak`,
      target: days,
      times: reached[days],
      progress: best,
      next: repeatProgress(current, days),
    })),
    ...WORKOUT_TOTAL_DAYS.map(days => item({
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

// Workout badge items for one person, in the same shape the Achievements tab
// lists. The Workouts tab shows the earned ones as chips and the first locked
// one as the next badge to aim for.
function workoutBadgesFor(workouts, personId, todayKey) {
  return workoutAchievements(workoutSummary(workouts, personId, todayKey));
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
        const workout = workoutSummary(workouts, person.id, todayKey);
        return {
          id: person.id,
          name: person.name || record.name || 'Someone',
          color: person.color || record.color || '#64748b',
          photoUrl: person.photoUrl || null,
          type,
          streaks: { chores: choreStreak, workouts: { current: workout.current, best: workout.best } },
          achievements: [
            ...(child ? choreAchievements(record, choreStreak) : []),
            ...workoutAchievements(workout),
          ],
        };
      }),
  };
}

module.exports = { buildAchievements, workoutBadgesFor };
