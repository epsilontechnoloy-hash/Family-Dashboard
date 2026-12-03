import test from 'node:test';
import assert from 'node:assert/strict';
import { rewardNoticeItems, rewardNoticeText } from '../src/utils/rewardNotices.mjs';

test('reward answers show newest first, across the whole household', () => {
  const items = rewardNoticeItems([
    { name: 'Kid 1', rewardNotices: [{ id: 'a', at: '2026-12-01T10:00:00.000Z' }] },
    {
      name: 'Kid 2',
      rewardNotices: [
        { id: 'b', at: '2026-12-02T10:00:00.000Z' },
        { id: 'c', at: '2026-12-01T12:00:00.000Z' },
      ],
    },
  ]);
  assert.deepEqual(items.map(item => item.notice.id), ['b', 'c', 'a']);
  assert.equal(items[0].person.name, 'Kid 2');
});

test('a person with no answers adds nothing to the strip', () => {
  assert.deepEqual(rewardNoticeItems([]), []);
  assert.deepEqual(rewardNoticeItems([{ name: 'Kid 1' }]), []);
  assert.deepEqual(rewardNoticeItems(), []);
});

test('an approved answer says the treat landed, without the decoration', () => {
  assert.equal(rewardNoticeText({ status: 'approved', stars: 5 }), 'Approved — enjoy it!');
});

test('a denied or expired answer says how many stars came back', () => {
  assert.equal(
    rewardNoticeText({ status: 'denied', stars: 15 }),
    'Not approved — 15 ⭐ back in the jar.',
  );
  assert.equal(
    rewardNoticeText({ status: 'expired', stars: 15 }),
    'No answer — 15 ⭐ back in the jar.',
  );
});

test('nothing to say for a status the strip does not know', () => {
  assert.equal(rewardNoticeText({ status: 'waiting', stars: 3 }), '');
  assert.equal(rewardNoticeText(), '');
});
