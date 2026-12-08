// The recovery path for a file jsonStore had to set aside: a damaged copy can
// be put back, and when no copy can be trusted the file can be discarded
// without deleting anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import restoreTool from '../restore.js';
import jsonStore from '../jsonStore.js';

const { listCopies, restore, discard } = restoreTool;
const { readJSONSafe } = jsonStore;

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-'));
  return { dir, file: path.join(dir, 'chores.json') };
}

// A daily snapshot as jsonStore leaves it: <file>.<YYYY-MM-DD>.
function addSnapshot(file, payload, date) {
  const target = `${file}.${date}`;
  fs.writeFileSync(target, payload);
  return target;
}

// A copy as jsonStore leaves it, older copies first so "newest" is unambiguous.
function setAside(file, payload, secondsAgo) {
  const target = `${file}.corrupt-2026-12-0${secondsAgo + 1}T00-00-00-000Z`;
  fs.writeFileSync(target, payload);
  const when = (Date.now() - secondsAgo * 1000) / 1000;
  fs.utimesSync(target, when, when);
  return target;
}

test('listCopies marks each copy valid or not, newest first', () => {
  const { file } = scratch();
  const older = setAside(file, JSON.stringify({ chores: ['old'] }), 200);
  const newer = setAside(file, '[{"name":"feed cat"', 100);

  const copies = listCopies(file);
  assert.deepEqual(copies.map((copy) => copy.name), [path.basename(newer), path.basename(older)]);
  assert.equal(copies[0].valid, false);
  assert.equal(copies[1].valid, true);
});

test('restore puts the newest valid copy back and keeps what it replaced', () => {
  const { file } = scratch();
  setAside(file, JSON.stringify({ chores: ['old'] }), 200);
  const newestValid = setAside(file, JSON.stringify({ chores: ['new'] }), 100);
  setAside(file, '[{"name":"feed cat"', 50); // newest is damaged; it is skipped
  fs.writeFileSync(file, JSON.stringify({ chores: ['live'] }));

  const result = restore(file);

  assert.equal(result.copy, path.basename(newestValid));
  assert.deepEqual(readJSONSafe(file, null), { value: { chores: ['new'] }, state: 'ok' });
  assert.ok(result.replaced, 'the live file should be kept');
  assert.deepEqual(JSON.parse(fs.readFileSync(result.replaced, 'utf8')), { chores: ['live'] });
  assert.equal(path.basename(result.replaced).startsWith('chores.json.replaced-'), true);
});

test('restore refuses an invalid copy unless forced', () => {
  const { file } = scratch();
  const damaged = setAside(file, '[{"name":"feed cat"', 10);

  assert.throws(() => restore(file), /not valid JSON/);
  assert.equal(fs.existsSync(file), false, 'nothing should be written by a refused restore');

  const forced = restore(file, { force: true });
  assert.equal(forced.valid, false);
  assert.equal(fs.readFileSync(file, 'utf8'), fs.readFileSync(damaged, 'utf8'));
});

test('restore prefers the last good copy, even when a damaged copy is newer', () => {
  const { file } = scratch();
  const backup = `${file}.bak`;
  fs.writeFileSync(backup, JSON.stringify({ chores: ['the real contents'] }));
  const older = (Date.now() - 300000) / 1000; // older than the copy set aside below
  fs.utimesSync(backup, older, older);
  setAside(file, JSON.stringify({ chores: ['stale, but newer on disk'] }), 100);
  fs.writeFileSync(file, '[{"name":"feed cat"'); // the live file is the damaged one

  const result = restore(file);

  assert.equal(result.copy, 'chores.json.bak');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { chores: ['the real contents'] });
});

test('listCopies includes the daily snapshots', () => {
  const { file } = scratch();
  const snapshot = addSnapshot(file, JSON.stringify({ chores: ['monday'] }), '2026-12-07');

  const found = listCopies(file).find((copy) => copy.name === path.basename(snapshot));

  assert.equal(found.kind, 'snapshot');
  assert.equal(found.valid, true);
});

test('restore --from takes a daily snapshot, for a save that was valid but wrong', () => {
  const { file } = scratch();
  const snapshot = addSnapshot(file, JSON.stringify({ stars: { ada: 10 } }), '2026-12-08');
  fs.writeFileSync(`${file}.bak`, JSON.stringify({ stars: {} })); // .bak followed the mistake
  fs.writeFileSync(file, JSON.stringify({ stars: {} }));

  const result = restore(file, { from: path.basename(snapshot) });

  assert.equal(result.copy, path.basename(snapshot));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { stars: { ada: 10 } });
});

test('restore falls back to the newest daily snapshot when there is no .bak', () => {
  const { file } = scratch();
  addSnapshot(file, JSON.stringify({ chores: ['older'] }), '2026-12-06');
  const newest = addSnapshot(file, JSON.stringify({ chores: ['newer'] }), '2026-12-07');
  fs.writeFileSync(file, '[{"name":"feed cat"');

  const result = restore(file);

  assert.equal(result.copy, path.basename(newest));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { chores: ['newer'] });
});

test('restore still prefers the last good copy over a daily snapshot', () => {
  const { file } = scratch();
  addSnapshot(file, JSON.stringify({ chores: ['monday'] }), '2026-12-08');
  fs.writeFileSync(`${file}.bak`, JSON.stringify({ chores: ['fresher than the snapshot'] }));
  fs.writeFileSync(file, '[{"name":"feed cat"');

  const result = restore(file);

  assert.equal(result.copy, 'chores.json.bak');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { chores: ['fresher than the snapshot'] });
});

test('restore takes the copy named with --from', () => {
  const { file } = scratch();
  const older = setAside(file, JSON.stringify({ chores: ['old'] }), 200);
  setAside(file, JSON.stringify({ chores: ['new'] }), 100);

  const result = restore(file, { from: path.basename(older) });

  assert.equal(result.copy, path.basename(older));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { chores: ['old'] });
});

test('discard moves the live file and every copy into a folder, deleting nothing', () => {
  const { file } = scratch();
  const first = setAside(file, JSON.stringify({ chores: ['old'] }), 200);
  const second = setAside(file, '[{"name":"feed cat"', 100);
  fs.writeFileSync(file, JSON.stringify({ chores: ['live'] }));
  fs.writeFileSync(`${file}.bak`, JSON.stringify({ chores: ['older'] }));

  const { dir, moved } = discard(file);

  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(
    moved.sort(),
    ['chores.json', 'chores.json.bak', path.basename(first), path.basename(second)].sort(),
  );
  for (const name of moved) assert.equal(fs.existsSync(path.join(dir, name)), true);
  assert.deepEqual(readJSONSafe(file, null), { value: null, state: 'missing' });
});
