// The data files are the only copy of the household's chores, stars and meals,
// so these cases pin the two ways a crash used to be able to lose them:
// a write dying part-way through, and a damaged file being reported as "absent"
// and then overwritten with defaults.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jsonStore from '../jsonStore.js';

const { readJSON, writeJSON } = jsonStore;

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'json-store-'));
  return { dir, file: path.join(dir, 'chores.json') };
}

function tempLeftovers(dir) {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
}

test('writeJSON replaces the file and leaves no temp file behind', () => {
  const { dir, file } = scratch();

  writeJSON(file, { chores: ['feed cat'] });
  writeJSON(file, { chores: ['feed cat', 'water plants'] });

  assert.deepEqual(readJSON(file, null), { chores: ['feed cat', 'water plants'] });
  assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify({ chores: ['feed cat', 'water plants'] }, null, 2));
  assert.deepEqual(
    readJSON(`${file}.bak`, null),
    { chores: ['feed cat'] },
    'the version being replaced is kept as .bak',
  );
  assert.deepEqual(tempLeftovers(dir), []);
});

test('the first write has nothing to back up', () => {
  const { file } = scratch();
  writeJSON(file, { chores: ['first'] });
  assert.equal(fs.existsSync(`${file}.bak`), false);
});

test('the first save of each day keeps that day\'s starting contents', () => {
  const { dir, file } = scratch();
  const monday = new Date('2026-12-07T08:00:00');
  const tuesday = new Date('2026-12-08T08:00:00');

  writeJSON(file, { chores: ['monday'] }, { now: monday });
  writeJSON(file, { chores: ['monday, later'] }, { now: monday });
  writeJSON(file, { chores: ['tuesday'] }, { now: tuesday });

  assert.deepEqual(readJSON(`${file}.2026-12-07`, null), { chores: ['monday'] });
  assert.deepEqual(readJSON(`${file}.2026-12-08`, null), { chores: ['monday, later'] });
  assert.deepEqual(readJSON(`${file}.bak`, null), { chores: ['monday, later'] });
  assert.deepEqual(readJSON(file, null), { chores: ['tuesday'] });
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    'chores.json',
    'chores.json.2026-12-07',
    'chores.json.2026-12-08',
    'chores.json.bak',
  ]);
});

test('a wrong-but-valid save cannot overwrite that day\'s snapshot', () => {
  const { file } = scratch();
  const day = new Date('2026-12-08T08:00:00');

  writeJSON(file, { stars: { ada: 10 } }, { now: day });
  writeJSON(file, { stars: {} }, { now: day }); // the mistake
  writeJSON(file, { stars: {} }, { now: day }); // .bak follows the mistake

  assert.deepEqual(readJSON(`${file}.2026-12-08`, null), { stars: { ada: 10 } });
  assert.deepEqual(readJSON(`${file}.bak`, null), { stars: {} }, '.bak alone would have lost them');
});

test('only the newest 30 daily snapshots are kept', () => {
  const { dir, file } = scratch();

  // 35 consecutive days: each day's first save snapshots the day before's
  // contents, so the folder ends up with 34 snapshots.
  for (let i = 0; i < 35; i += 1) {
    writeJSON(file, { day: i }, { now: new Date(2026, 0, 1 + i, 8, 0, 0) });
  }

  const kept = jsonStore.listSnapshots(file).map((snapshot) => snapshot.name); // newest first
  assert.equal(kept.length, 30);
  assert.equal(kept[0], 'chores.json.2026-02-04');
  assert.equal(kept.at(-1), 'chores.json.2026-01-06');
  assert.equal(fs.existsSync(path.join(dir, 'chores.json.2026-01-05')), false);

  // The live file and its .bak are not what pruning touches.
  assert.deepEqual(readJSON(file, null), { day: 34 });
  assert.deepEqual(readJSON(`${file}.bak`, null), { day: 33 });
});

test('a snapshot that cannot be pruned does not fail the save', () => {
  const { file } = scratch();
  for (let i = 0; i < 31; i += 1) {
    writeJSON(file, { day: i }, { now: new Date(2026, 0, 1 + i, 8, 0, 0) });
  }

  // A new day writes a snapshot and tries to prune; that delete must not be
  // able to take the save down with it.
  const realUnlinkSync = fs.unlinkSync;
  fs.unlinkSync = (target) => {
    if (/\.json\.\d{4}-\d{2}-\d{2}$/.test(String(target))) {
      const err = new Error('simulated read-only snapshot');
      err.code = 'EACCES';
      throw err;
    }
    return realUnlinkSync(target);
  };
  try {
    writeJSON(file, { day: 'later' }, { now: new Date(2026, 1, 10, 8, 0, 0) });
  } finally {
    fs.unlinkSync = realUnlinkSync;
  }

  assert.deepEqual(readJSON(file, null), { day: 'later' }, 'the save still lands');
  assert.equal(jsonStore.listSnapshots(file).length, 31, 'the unprunable snapshot is left for the next day');
});

test('a damaged file is never kept as a snapshot', () => {
  const { file } = scratch();
  const day = new Date('2026-12-08T08:00:00');

  writeJSON(file, { chores: ['good'] }, { now: day });
  fs.writeFileSync(file, '{"chores":');
  writeJSON(file, { chores: ['after damage'] }, { now: day });

  assert.equal(fs.existsSync(`${file}.2026-12-08`), false);
  assert.deepEqual(readJSON(file, null), { chores: ['after damage'] });
});

test('a damaged file is never copied over the last good backup', () => {
  const { file } = scratch();
  writeJSON(file, { chores: ['good'] });
  writeJSON(file, { chores: ['better'] }); // .bak now holds the first version
  fs.writeFileSync(file, '{"chores":'); // damaged in place, where an old crash would leave it

  // A save after the damage must not make the damaged bytes the fallback.
  writeJSON(file, { chores: ['after damage'] });

  assert.deepEqual(readJSON(`${file}.bak`, null), { chores: ['good'] });
  assert.deepEqual(readJSON(file, null), { chores: ['after damage'] });
});

test('a write that dies part-way keeps the last good file', () => {
  const { dir, file } = scratch();
  const good = { chores: ['feed cat', 'water plants'], stars: { ada: 12 } };
  writeJSON(file, good);
  const before = fs.readFileSync(file, 'utf8');

  // Simulate the process dying after writing part of the payload.
  const realWriteFileSync = fs.writeFileSync;
  fs.writeFileSync = (target, payload, ...rest) => {
    realWriteFileSync(target, typeof payload === 'string' ? payload.slice(0, 6) : payload, ...rest);
    const err = new Error('simulated crash mid-write');
    err.code = 'EIO';
    throw err;
  };
  try {
    assert.throws(() => writeJSON(file, { chores: [], stars: {} }), /simulated crash mid-write/);
  } finally {
    fs.writeFileSync = realWriteFileSync;
  }

  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the old file must be untouched');
  assert.deepEqual(readJSON(file, null), good);
  assert.deepEqual(tempLeftovers(dir), [], 'the half-written temp file must be cleaned up');
});

test('readJSON keeps a damaged file instead of reporting it as missing', () => {
  const { dir, file } = scratch();
  const damaged = '[{"name":"feed cat"'; // what a crash between write and rename used to leave
  fs.writeFileSync(file, damaged);

  assert.deepEqual(readJSON(file, { chores: [] }), { chores: [] });
  assert.equal(fs.existsSync(file), false, 'the damaged file is moved aside');

  const kept = fs.readdirSync(dir).filter((name) => name.startsWith('chores.json.corrupt-'));
  assert.equal(kept.length, 1);
  const keptPath = path.join(dir, kept[0]);
  assert.equal(fs.readFileSync(keptPath, 'utf8'), damaged);

  // Later activity writes a clean file and must not touch the kept copy.
  writeJSON(file, { chores: ['new start'] });
  assert.deepEqual(readJSON(file, null), { chores: ['new start'] });
  assert.equal(fs.readFileSync(keptPath, 'utf8'), damaged);
});

test('readJSON returns the fallback only when the file really is absent', () => {
  const { file } = scratch();
  assert.deepEqual(readJSON(file, { chore: 'default' }), { chore: 'default' });
});
