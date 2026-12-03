import test from 'node:test';
import assert from 'node:assert/strict';
import { withoutStaleRequest } from '../src/utils/rewardQueue.mjs';

test('a too-late approve drops its request and keeps the other', () => {
  const people = [
    { id: 'p1', pendingRedemptions: [{ id: 'rq1' }, { id: 'rq2' }] },
    { id: 'p2', pendingRedemptions: [{ id: 'rq3' }] },
  ];
  const next = withoutStaleRequest(people, { personId: 'p1', requestId: 'rq1' });
  assert.deepEqual(next[0].pendingRedemptions.map(r => r.id), ['rq2']);
  assert.deepEqual(next[1].pendingRedemptions.map(r => r.id), ['rq3']);
});

test('a too-late deny leaves a person with no queue alone', () => {
  const people = [{ id: 'p1', name: 'Kid 1' }, { id: 'p2', pendingRedemptions: [{ id: 'rq1' }] }];
  const next = withoutStaleRequest(people, { personId: 'p2', requestId: 'rq1' });
  assert.deepEqual(next, [{ id: 'p1', name: 'Kid 1' }, { id: 'p2', pendingRedemptions: [] }]);
});

test('the request is matched on its person too', () => {
  const people = [
    { id: 'p1', pendingRedemptions: [{ id: 'rq1' }] },
    { id: 'p2', pendingRedemptions: [{ id: 'rq1' }] },
  ];
  const next = withoutStaleRequest(people, { personId: 'p2', requestId: 'rq1' });
  assert.deepEqual(next[0].pendingRedemptions, [{ id: 'rq1' }]);
  assert.deepEqual(next[1].pendingRedemptions, []);
});
