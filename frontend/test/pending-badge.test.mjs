import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingBadgeTarget } from '../src/pendingBadge.mjs';

test('the badge sits on Home while Home shows the queue', () => {
  assert.equal(pendingBadgeTarget({ count: 2 }), 'home');
});

test('a hidden Chores panel hands the badge to the board', () => {
  assert.equal(pendingBadgeTarget({ count: 1, hiddenHomePanels: ['chores'] }), 'chores');
  assert.equal(
    pendingBadgeTarget({ count: 1, hiddenHomePanels: ['chores', 'tasks'] }),
    'chores',
  );
});

test('no badge when nothing on the rail can answer requests', () => {
  assert.equal(
    pendingBadgeTarget({ count: 3, hiddenHomePanels: ['chores'], hiddenNavItems: ['chores'] }),
    null,
  );
});

test('no waiting requests means no badge', () => {
  assert.equal(pendingBadgeTarget({}), null);
  assert.equal(pendingBadgeTarget({ count: 0, hiddenHomePanels: ['chores'] }), null);
});
