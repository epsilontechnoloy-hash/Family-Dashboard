// Achievements are worked out from data the dashboard already stores, so these
// tests pin the calculation on fixed dates: which items exist for whom, when a
// chore badge counts as earned, how live streaks behave around gaps and pauses,
// and how workout days and streaks are counted.

import test from 'node:test';
import assert from 'node:assert/strict';
import achievements from '../achievements.js';
import workoutStreak from '../workoutStreak.js';

const { buildAchievements } = achievements;
const { newWorkoutBadge } = workoutStreak;

const TODAY = '2026-12-25';
const day = offset => new Date(Date.parse(`${TODAY}T00:00:00Z`) + offset * 24 * 60 * 60 * 1000)
  .toISOString().slice(0, 10);

const PEOPLE = [
  { id: 'kid1', name: 'Kid 1', color: '#db2777', type: 'child', photoUrl: '/api/people/kid1/photo?v=1' },
  { id: 'parent1', name: 'Parent 1', color: '#3b82f6', type: 'adult', photoUrl: null },
  { id: 'family', name: 'Family', color: '#166534', type: 'group', photoUrl: null },
  { id: 'kid2', name: 'Kid 2', color: '#ea580c' }, // no type stored: falls back from the id
];

function build({ chorePeople = [], workoutDays = {}, pause = null, people = PEOPLE } = {}) {
  return buildAchievements({
    people,
    chores: { people: chorePeople },
    workouts: { days: workoutDays },
    todayKey: TODAY,
    pause,
  });
}

function kidWith(fields = {}) {
  return { id: 'kid1', name: 'Kid 1', ...fields };
}

function byId(person) {
  return Object.fromEntries(person.achievements.map(a => [a.id, a]));
}

const earnedCount = person => person.achievements.filter(a => a.earned).length;
const doneEntry = (id = 'w1') => ({ id, done: true });
const undoneEntry = (id = 'w1') => ({ id, done: false });

test('every person except the family group gets the full list of earnable items', () => {
  const { people } = build();

  assert.deepEqual(people.map(p => p.id), ['kid1', 'parent1', 'kid2']);
  assert.equal(people[2].type, 'child', 'a kid id with no stored type still counts as a child');
  assert.equal(people[0].photoUrl, '/api/people/kid1/photo?v=1');

  const kid = byId(people[0]);
  assert.deepEqual(Object.keys(kid), [
    'chore-streak-7', 'chore-streak-30', 'chore-streak-100',
    'workout-streak-3', 'workout-streak-7', 'workout-streak-30',
    'workout-days-10', 'workout-days-25', 'workout-days-50',
  ]);
  assert.equal(kid['chore-streak-7'].category, 'chores');
  assert.equal(kid['chore-streak-7'].emoji, '🏅');
  assert.equal(kid['chore-streak-7'].target, 7);
  assert.equal(kid['chore-streak-7'].title, '7-day chore streak');
  assert.equal(kid['workout-days-25'].category, 'workouts');
  assert.equal(kid['workout-days-25'].emoji, '💪');
  assert.equal(kid['workout-days-25'].title, '25 workout days');

  const adult = people[1];
  assert.equal(adult.achievements.length, 6);
  assert.ok(adult.achievements.every(a => a.category === 'workouts'));
  assert.ok(people.every(p => p.achievements.every(a => !a.earned && a.earnedTimes === 0 && a.progress === 0)));
  assert.equal(earnedCount(people[0]), 0);
  assert.deepEqual(people[0].streaks, { chores: 0, workouts: { current: 0, best: 0 } });
});

test('held chore badges are earned and the live streak fills the next one', () => {
  const kid = kidWith({ choreStreak: { count: 30, last: TODAY }, choreBadges: [7, 30] });
  const person = build({ chorePeople: [kid] }).people[0];
  const items = byId(person);

  assert.equal(items['chore-streak-7'].earned, true);
  assert.equal(items['chore-streak-7'].earnedTimes, 1);
  assert.equal(items['chore-streak-7'].progress, 7);
  assert.equal(items['chore-streak-30'].earned, true);
  assert.equal(items['chore-streak-30'].earnedTimes, 1);
  assert.equal(items['chore-streak-100'].earned, false);
  assert.equal(items['chore-streak-100'].progress, 30);
  assert.equal(earnedCount(person), 2);
  assert.equal(person.streaks.chores, 30);
});

test('each chore badge shows how many separate runs reached its target', () => {
  const kid = kidWith({
    choreStreak: { count: 8, last: TODAY },
    choreBadges: [7, 30],
    choreBadgeCounts: { 7: 2, 30: 1 },
  });
  const items = byId(build({ chorePeople: [kid] }).people[0]);

  assert.equal(items['chore-streak-7'].earnedTimes, 2);
  assert.equal(items['chore-streak-30'].earnedTimes, 1);
  assert.equal(items['chore-streak-100'].earnedTimes, 0);
});

test('an earned repeatable item says how far the current run is toward the next earning', () => {
  const kid = kidWith({
    choreStreak: { count: 5, last: TODAY },
    choreBadges: [7],
    choreBadgeCounts: { 7: 1 },
  });
  const items = byId(build({ chorePeople: [kid] }).people[0]);

  assert.equal(items['chore-streak-7'].nextProgress, 5, 'the live 5-day run is 5 of 7 toward another');
  assert.equal(items['chore-streak-30'].nextProgress, undefined, 'a locked item has no next line');
  assert.equal('nextProgress' in items['chore-streak-30'], false);

  // The run that crossed the target already counted for it, so another earning
  // needs a fresh run.
  const crossed = kidWith({ choreStreak: { count: 8, last: TODAY }, choreBadges: [7] });
  const crossedItems = byId(build({ chorePeople: [crossed] }).people[0]);
  assert.equal(crossedItems['chore-streak-7'].nextProgress, 0);
  assert.equal(crossedItems['chore-streak-30'].nextProgress, undefined);

  // Workout streaks repeat too; workout day totals do not.
  const workoutDays = {};
  for (let i = 16; i >= 5; i--) workoutDays[day(-i)] = { kid1: [doneEntry(`p${i}`)] }; // a 12-day run
  workoutDays[day(-2)] = { kid1: [doneEntry('cur1')] };
  workoutDays[day(-1)] = { kid1: [doneEntry('cur2')] };
  const workout = byId(build({ workoutDays }).people[0]);
  assert.equal(workout['workout-streak-7'].earned, true);
  assert.equal(workout['workout-streak-7'].nextProgress, 2, 'the live 2-day run counts toward the next 7-day streak');
  assert.equal(workout['workout-streak-3'].nextProgress, 2);
  assert.equal(workout['workout-streak-30'].nextProgress, undefined, 'not earned yet');
  assert.equal(workout['workout-days-10'].earned, true);
  assert.equal(workout['workout-days-10'].nextProgress, undefined, 'workout day totals are one-time');
});

test('a repeatable chore badge reports its prestige count', () => {
  const kid = kidWith({
    choreStreak: { count: 105, last: TODAY },
    choreBadges: [7, 30, 100],
    chorePrestige: 2,
  });
  const items = byId(build({ chorePeople: [kid] }).people[0]);

  assert.equal(items['chore-streak-100'].earned, true);
  assert.equal(items['chore-streak-100'].earnedTimes, 2);
  assert.equal(items['chore-streak-100'].progress, 100);

  // Data from before chorePrestige existed still counts as one earned run.
  const older = kidWith({ choreBadges: [100] });
  const oldItems = byId(build({ chorePeople: [older] }).people[0]);
  assert.equal(oldItems['chore-streak-100'].earnedTimes, 1);
});

test('a missed day ends the chore streak, unless the day is paused', () => {
  const yesterday = day(-1);
  const twoDaysAgo = day(-2);

  const yesterdayRun = build({ chorePeople: [kidWith({ choreStreak: { count: 5, last: yesterday } })] }).people[0];
  assert.equal(yesterdayRun.streaks.chores, 5, 'yesterday is still a live run until today ends');
  assert.equal(byId(yesterdayRun)['chore-streak-7'].progress, 5);

  const missed = build({ chorePeople: [kidWith({ choreStreak: { count: 5, last: twoDaysAgo } })] }).people[0];
  assert.equal(missed.streaks.chores, 0, 'yesterday was missed, so the run is over');
  assert.equal(byId(missed)['chore-streak-7'].progress, 0);

  const paused = build({
    chorePeople: [kidWith({ choreStreak: { count: 5, last: twoDaysAgo } })],
    pause: { start: yesterday, end: yesterday },
  }).people[0];
  assert.equal(paused.streaks.chores, 5, 'a paused day steps over without breaking the run');
  assert.equal(byId(paused)['chore-streak-7'].progress, 5);
});

test('workout days count only days up to today with at least one done entry', () => {
  const workoutDays = {
    [TODAY]: { kid1: [doneEntry('a')], parent1: [undoneEntry('b')] },
    [day(-1)]: { kid1: [doneEntry('c'), doneEntry('d')], parent1: [undoneEntry('e'), doneEntry('f')] },
    [day(-2)]: { kid1: [undoneEntry('g')] },
    [day(-5)]: { kid1: [doneEntry('h')] },
    'not-a-date': { kid1: [doneEntry('bad')] },
    [day(1)]: { kid1: [doneEntry('future')] }, // a plan for tomorrow is not a finished workout
  };
  const { people } = build({ workoutDays });
  const kid = byId(people[0]);
  const adult = byId(people[1]);

  assert.deepEqual(people[0].streaks.workouts, { current: 2, best: 2 });
  assert.equal(kid['workout-days-10'].progress, 3, 'two entries on one day still count as one workout day');
  assert.equal(kid['workout-days-10'].earned, false);
  assert.equal(kid['workout-streak-3'].progress, 2, 'the gap before day -5 breaks the run');

  assert.deepEqual(people[1].streaks.workouts, { current: 1, best: 1 }, 'an undone entry never counts');
  assert.equal(adult['workout-days-10'].progress, 1);
});

test('a workout streak stays earned after the run breaks', () => {
  const week = {};
  for (let i = 10; i >= 4; i--) week[day(-i)] = { kid1: [doneEntry(`w${i}`)] };

  const person = build({ workoutDays: week }).people[0];
  const items = byId(person);

  assert.deepEqual(person.streaks.workouts, { current: 0, best: 7 });
  assert.equal(items['workout-streak-3'].earned, true);
  assert.equal(items['workout-streak-3'].earnedTimes, 1);
  assert.equal(items['workout-streak-7'].earned, true);
  assert.equal(items['workout-streak-7'].earnedTimes, 1);
  assert.equal(items['workout-streak-7'].progress, 7);
  assert.equal(items['workout-streak-30'].earned, false);
  assert.equal(items['workout-streak-30'].earnedTimes, 0);
  assert.equal(items['workout-streak-30'].progress, 7);
  assert.equal(earnedCount(person), 2, 'the 7-day run passed the 3-day target too');
});

test('every separate workout run that reaches a target adds one earning', () => {
  const twoRuns = {};
  for (let i = 1; i <= 4; i++) twoRuns[day(-i)] = { kid1: [doneEntry(`a${i}`)] }; // 4 days in a row
  for (let i = 10; i <= 16; i++) twoRuns[day(-i)] = { kid1: [doneEntry(`b${i}`)] }; // 7 days in a row

  const person = build({ workoutDays: twoRuns }).people[0];
  const items = byId(person);

  assert.equal(person.streaks.workouts.best, 7);
  assert.equal(person.streaks.workouts.current, 4);
  assert.equal(items['workout-streak-3'].earnedTimes, 2, 'both runs reached three days');
  assert.equal(items['workout-streak-7'].earnedTimes, 1, 'only the longer run reached seven days');
  assert.equal(items['workout-streak-30'].earnedTimes, 0);
  assert.equal(items['workout-streak-30'].earned, false);
  assert.equal(items['workout-streak-30'].progress, 7);
  assert.equal(earnedCount(person), 3, 'both streaks plus 10 workout days from the 11 total');
});

test('the current workout streak keeps counting yesterday until today is missed', () => {
  const alive = build({ workoutDays: { [day(-1)]: { kid1: [doneEntry()] }, [day(-2)]: { kid1: [doneEntry()] } } });
  assert.deepEqual(alive.people[0].streaks.workouts, { current: 2, best: 2 });

  const stale = build({ workoutDays: { [day(-2)]: { kid1: [doneEntry()] }, [day(-3)]: { kid1: [doneEntry()] } } });
  assert.deepEqual(stale.people[0].streaks.workouts, { current: 0, best: 2 });
});

test('workout totals unlock at 10, 25 and 50 days, and progress stops at the target', () => {
  const twelve = {};
  for (let i = 1; i <= 12; i++) twelve[day(-i)] = { kid1: [doneEntry(`w${i}`)] };
  const items = byId(build({ workoutDays: twelve }).people[0]);
  assert.equal(items['workout-days-10'].earned, true);
  assert.equal(items['workout-days-10'].earnedTimes, 1);
  assert.equal(items['workout-days-10'].progress, 10);
  assert.equal(items['workout-days-25'].earned, false);
  assert.equal(items['workout-days-25'].progress, 12);

  const fiftyTwo = {};
  for (let i = 1; i <= 52; i++) fiftyTwo[day(-i)] = { kid1: [doneEntry(`w${i}`)] };
  const many = build({ workoutDays: fiftyTwo }).people[0];
  const manyItems = byId(many);
  assert.equal(manyItems['workout-days-25'].earned, true);
  assert.equal(manyItems['workout-days-50'].earned, true);
  assert.equal(manyItems['workout-days-50'].progress, 50);
  assert.equal(manyItems['workout-streak-30'].earned, true);
  assert.equal(earnedCount(many), 6, 'three totals and three streaks');
});

test('a tick names the highest target badge it has just earned', () => {
  const six = { total: 6, current: 6, best: 6, reached: { 3: 1, 7: 0, 30: 0 } };
  const seven = { total: 7, current: 7, best: 7, reached: { 3: 2, 7: 1, 30: 0 } };
  assert.deepEqual(
    newWorkoutBadge(six, seven),
    { kind: 'streak', target: 7, times: 1 },
    'one tick crosses both the 3- and 7-day targets, so the 7-day badge is named',
  );
  assert.equal(newWorkoutBadge(seven, six), null, 'an undone tick earns nothing');

  const nine = { total: 9, current: 1, best: 2, reached: { 3: 0, 7: 0, 30: 0 } };
  const ten = { total: 10, current: 1, best: 2, reached: { 3: 0, 7: 0, 30: 0 } };
  assert.deepEqual(newWorkoutBadge(nine, ten), { kind: 'days', target: 10, times: 1 });
  assert.equal(
    newWorkoutBadge(ten, { ...ten, total: 11 }),
    null,
    'a workout-day total badge only counts on the day it is first crossed',
  );
});

test('junk entries and bad stored fields do not break the count', () => {
  const workoutDays = {
    [TODAY]: { kid1: [null, {}, doneEntry('ok')] },
    [day(-1)]: {},
  };
  const person = build({ workoutDays }).people[0];
  assert.deepEqual(person.streaks.workouts, { current: 1, best: 1 });
  assert.equal(byId(person)['workout-days-10'].progress, 1);

  const odd = build({
    chorePeople: [kidWith({ choreStreak: { count: 'many', last: 'x' }, choreBadges: 'nope' })],
  }).people[0];
  assert.equal(odd.streaks.chores, 0);
  assert.equal(earnedCount(odd), 0);
});
