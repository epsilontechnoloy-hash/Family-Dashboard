import test from 'node:test';
import assert from 'node:assert/strict';
import { achievementStatus } from '../src/utils/achievementText.mjs';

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
