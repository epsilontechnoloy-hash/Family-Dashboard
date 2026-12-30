import test from 'node:test';
import assert from 'node:assert/strict';
import {
  achievementNext,
  achievementStatus,
  workoutBadgeCardLine,
  workoutBadgeChip,
  workoutNextLabel,
} from '../src/utils/achievementText.mjs';

test('an earned item says how many times it was earned', () => {
  assert.equal(achievementStatus({ earned: true, earnedTimes: 1, progress: 7, target: 7 }), 'Earned ×1');
});

test('a repeatable item shows a higher count', () => {
  assert.equal(achievementStatus({ earned: true, earnedTimes: 2, progress: 100, target: 100 }), 'Earned ×2');
});

test('an earned item with no stored count still says once', () => {
  assert.equal(achievementStatus({ earned: true, progress: 3, target: 3 }), 'Earned ×1');
});

test('a locked item shows progress toward the target', () => {
  assert.equal(achievementStatus({ earned: false, earnedTimes: 0, progress: 4, target: 7 }), '4 of 7 days');
});

test('an earned repeatable item says how close the current run is to the next', () => {
  assert.equal(achievementNext({ nextProgress: 5, target: 7 }), '5 of 7 days to the next');
  assert.equal(achievementNext({ nextProgress: 0, target: 7 }), '0 of 7 days to the next');
});

test('items without a next count have no next line', () => {
  assert.equal(achievementNext({ target: 10 }), '');
});

test('an earned workout badge chip shows its count, matching the chore chips', () => {
  assert.equal(
    workoutBadgeChip({ id: 'workout-streak-3', emoji: '🔥', target: 3, earnedTimes: 2 }),
    '🔥 3-day streak ×2',
  );
  assert.equal(
    workoutBadgeChip({ id: 'workout-days-10', emoji: '💪', target: 10, earnedTimes: 1 }),
    '💪 10 workout days ×1',
  );
});

test('the next locked workout badge shows the progress toward it', () => {
  assert.equal(
    workoutNextLabel({ id: 'workout-streak-7', emoji: '🔥', target: 7, progress: 2 }),
    'Next: 🔥 7-day streak · 2 of 7 days',
  );
  assert.equal(
    workoutNextLabel({ id: 'workout-days-25', emoji: '💪', target: 25, progress: 12 }),
    'Next: 💪 25 workout days · 12 of 25 days',
  );
});

test('the workout card names the badge it celebrates', () => {
  assert.equal(workoutBadgeCardLine({ kind: 'streak', target: 7, times: 2 }), '🔥 7-day streak ×2 badge!');
  assert.equal(workoutBadgeCardLine({ kind: 'days', target: 10, times: 1 }), '💪 10 workout days badge!');
});
