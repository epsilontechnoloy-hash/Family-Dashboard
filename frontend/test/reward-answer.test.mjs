import test from 'node:test';
import assert from 'node:assert/strict';
import { answerCameTooLate } from '../src/utils/rewardAnswer.mjs';

test('an answer refused because the request left the queue refetches the board', () => {
  const err = new Error('That request is no longer waiting');
  err.status = 409;
  assert.equal(answerCameTooLate(err), true);
});

test('a wrong PIN keeps the row and shows its error', () => {
  const err = new Error('That PIN is not right.');
  err.status = 403;
  assert.equal(answerCameTooLate(err), false);
});

test('a network failure is not mistaken for a request that left the queue', () => {
  assert.equal(answerCameTooLate(new Error('Failed to fetch')), false);
  assert.equal(answerCameTooLate(null), false);
});
