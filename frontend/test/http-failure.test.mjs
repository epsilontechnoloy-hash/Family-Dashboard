import test from 'node:test';
import assert from 'node:assert/strict';
import { failureMessage } from '../src/utils/failureMessage.mjs';

test('a failed save never shows the request path', () => {
  for (const status of [0, 400, 401, 403, 404, 409, 429, 500, 502]) {
    const message = failureMessage(status);
    assert.ok(!/^[A-Z]+ \//.test(message), `status ${status} showed a request path`);
    assert.ok(!message.includes(String(status)), `status ${status} was shown`);
  }
});

test('an unreachable server says what to check', () => {
  assert.match(failureMessage(0), /connection/i);
});

test('a missing PIN says the grown-up PIN is needed', () => {
  assert.equal(failureMessage(401), 'That needs the grown-up PIN.');
  assert.equal(failureMessage(403), 'That needs the grown-up PIN.');
});

test('a missing record says it is gone', () => {
  assert.equal(failureMessage(404), 'That is no longer there.');
});

test('a conflict says to try again', () => {
  assert.equal(failureMessage(409), 'That changed somewhere else. Try again.');
});

test('a server problem says to try again in a moment', () => {
  assert.match(failureMessage(500), /try again in a moment/i);
  assert.match(failureMessage(503), /try again in a moment/i);
});

test('anything else still reads as a sentence that invites a retry', () => {
  assert.equal(failureMessage(400), 'That did not go through. Try again.');
  assert.equal(failureMessage(undefined), 'That did not go through. Try again.');
});
