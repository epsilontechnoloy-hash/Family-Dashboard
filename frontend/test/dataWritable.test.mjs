import test from 'node:test';
import assert from 'node:assert/strict';
import { dataWritableFrom, pollDataWritable } from '../src/dataWritable.mjs';

test('an explicit false from /api/health raises the warning', async () => {
  assert.equal(dataWritableFrom({ ok: false, dataWritable: false }), false);
  assert.equal(await pollDataWritable(async () => ({ dataWritable: false })), false);
});

test('a writable folder clears the warning again', async () => {
  assert.equal(dataWritableFrom({ ok: true, dataWritable: true }), true);
  assert.equal(await pollDataWritable(async () => ({ dataWritable: true })), true);
});

test('an older backend without dataWritable keeps the last answer', async () => {
  assert.equal(dataWritableFrom({ ok: true }), null);
  assert.equal(await pollDataWritable(async () => ({ ok: true }), true), true);
  assert.equal(await pollDataWritable(async () => ({ ok: true }), false), false);
});

test('a failed poll keeps the last answer instead of raising a false alarm', async () => {
  assert.equal(await pollDataWritable(async () => { throw new Error('network'); }, true), true);
  assert.equal(await pollDataWritable(async () => { throw new Error('network'); }, false), false);
});
