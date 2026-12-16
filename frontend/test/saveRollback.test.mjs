import test from 'node:test';
import assert from 'node:assert/strict';
import { attemptSave, saveFailureText } from '../src/utils/saveRollback.mjs';

test('a save that lands returns its answer and leaves the tick alone', async () => {
  let rolledBack = 0;
  const out = await attemptSave(async () => ({ totalStars: 4 }), () => { rolledBack++; });
  assert.equal(out.ok, true);
  assert.deepEqual(out.value, { totalStars: 4 });
  assert.equal(rolledBack, 0);
});

test('a failed save puts the tick back and returns the server sentence', async () => {
  let rolledBack = 0;
  const out = await attemptSave(
    async () => { throw new Error('The family server had a problem. Try again in a moment.'); },
    () => { rolledBack++; },
  );
  assert.equal(out.ok, false);
  assert.equal(out.error, 'The family server had a problem. Try again in a moment.');
  assert.equal(rolledBack, 1);
});

test('a failure with no message still tells the wall what happened', async () => {
  const out = await attemptSave(async () => { throw new Error(''); });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'That change was not saved. Try again.');
  assert.equal(saveFailureText(null), 'That change was not saved. Try again.');
});

test('a rollback that throws does not hide the save error', async () => {
  const out = await attemptSave(
    async () => { throw new Error('No save.'); },
    () => { throw new Error('the rollback broke'); },
  );
  assert.equal(out.ok, false);
  assert.equal(out.error, 'No save.');
});
