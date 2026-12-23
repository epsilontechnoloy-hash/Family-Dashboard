import test from 'node:test';
import assert from 'node:assert/strict';
import { healthWarnings, pollHealth, BACKUP_OLD_HOURS, LOW_DISK_MB } from '../src/healthWarnings.mjs';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const HOUR = 60 * 60 * 1000;

function healthAt(iso, diskFreeMb = 10000) {
  return { ok: true, dataWritable: true, diskFreeMb, lastBackupAt: iso };
}

test('a writable folder, a recent backup and plenty of disk space raise no warning', () => {
  const at = new Date(NOW - 6 * HOUR).toISOString();
  assert.deepEqual(healthWarnings(healthAt(at), NOW), []);
});

test('a backup within the grace window raises no warning', () => {
  const at = new Date(NOW - BACKUP_OLD_HOURS * HOUR).toISOString();
  assert.deepEqual(healthWarnings(healthAt(at), NOW), []);
});

test('an old backup raises a warning that says how many days old it is', () => {
  const at = new Date(NOW - 3 * 24 * HOUR).toISOString();
  const warnings = healthWarnings(healthAt(at), NOW);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].key, 'backup-old');
  assert.match(warnings[0].text, /3 days old/);
});

test('a missing backup raises a warning', () => {
  const warnings = healthWarnings(healthAt(null), NOW);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].key, 'backup-missing');
});

test('low disk space raises a warning, and the threshold itself does not', () => {
  const at = new Date(NOW - HOUR).toISOString();
  const low = healthWarnings(healthAt(at, LOW_DISK_MB - 1), NOW);
  assert.equal(low.length, 1);
  assert.equal(low[0].key, 'disk-low');
  assert.match(low[0].text, new RegExp(`${LOW_DISK_MB - 1} MB`));
  assert.deepEqual(healthWarnings(healthAt(at, LOW_DISK_MB), NOW), []);
});

test('an unwritable data folder raises the saving-off warning', () => {
  const at = new Date(NOW - HOUR).toISOString();
  const warnings = healthWarnings({ ...healthAt(at), dataWritable: false }, NOW);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].key, 'not-writable');
});

test('all problems show together', () => {
  const keys = healthWarnings({ ...healthAt(null, 10), dataWritable: false }, NOW).map(w => w.key);
  assert.deepEqual(keys, ['not-writable', 'backup-missing', 'disk-low']);
});

test('an older backend without these fields raises no warning', () => {
  assert.deepEqual(healthWarnings({ ok: true, dataWritable: true }, NOW), []);
  assert.deepEqual(healthWarnings({ ok: true }, NOW), []);
  assert.deepEqual(healthWarnings(null, NOW), []);
});

test('a failed poll returns null, so the last health answer stays', async () => {
  assert.equal(await pollHealth(async () => { throw new Error('network'); }), null);
  assert.equal(await pollHealth(async () => null), null);
  const next = healthAt(new Date(NOW).toISOString());
  assert.equal(await pollHealth(async () => next), next);
});
