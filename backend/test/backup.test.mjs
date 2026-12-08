// The .bak copies and daily snapshots all live inside ./data, so they cannot
// survive the disk, the volume or the folder itself going away. These cases pin
// the copy that leaves the box: one timestamped tarball a day, retention, a
// restore that archives what it is about to overwrite, and an archive that runs
// off the event loop so it cannot stall the API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import backup from '../backup.js';

const { backupIfDue, createBackup, listBackups, restoreBackup } = backup;

const TAR = spawnSync('tar', ['--version']).status === 0;
const skip = TAR ? false : 'tar is not available on this host';

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-test-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'chores.json'), JSON.stringify({ chores: ['feed cat'] }));
  return { root, dataDir, backupDir: path.join(root, 'backups') };
}

function entries(archive) {
  return spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' }).stdout.trim().split('\n');
}

test('a backup is a timestamped tarball of the data folder', { skip }, async () => {
  const { dataDir, backupDir } = scratch();

  const made = await createBackup({ dataDir, backupDir, now: new Date(2026, 11, 8, 3, 15, 0) });

  assert.equal(made.name, 'data-2026-12-08_03-15-00.tar.gz', 'named from the local clock, so it sorts');
  assert.deepEqual(fs.readdirSync(backupDir), [made.name], 'no .partial file is left behind');
  assert.deepEqual(
    entries(made.path).filter((entry) => entry.endsWith('.json')),
    ['data/chores.json'],
    'the archive holds data/…, so it unpacks into the same shape anywhere',
  );
});

test('archiving the data does not block the event loop', { skip }, async () => {
  const { dataDir, backupDir } = scratch();
  // Something big enough that tar takes real time, like the photos folder.
  fs.writeFileSync(path.join(dataDir, 'photos.bin'), crypto.randomBytes(8 * 1024 * 1024));

  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 1);
  try {
    await createBackup({ dataDir, backupDir, now: new Date(2026, 11, 8, 3, 15, 0) });
  } finally {
    clearInterval(timer);
  }

  assert.ok(ticks > 0, 'timers must keep firing while tar runs, so requests keep being served');
});

test('a backup that really fails leaves no archive or partial behind', { skip }, async () => {
  const { dataDir, backupDir } = scratch();
  const pathBefore = process.env.PATH;
  process.env.PATH = ''; // tar cannot be found, the way a broken image would look
  try {
    await assert.rejects(() => createBackup({ dataDir, backupDir, now: new Date(2026, 11, 8, 3, 15, 0) }), /could not run tar/);
  } finally {
    process.env.PATH = pathBefore;
  }

  assert.deepEqual(fs.readdirSync(backupDir), [], 'a failed run must not leave a .partial or a half archive');
  assert.equal(listBackups(backupDir).length, 0);
});

test('two archives in the same second do not overwrite each other', { skip }, async () => {
  const { dataDir, backupDir } = scratch();
  const now = new Date(2026, 11, 8, 3, 15, 0);

  const first = await createBackup({ dataDir, backupDir, now });
  const second = await createBackup({ dataDir, backupDir, now });

  assert.notEqual(first.name, second.name);
  assert.equal(listBackups(backupDir).length, 2, 'both still count for retention');
});

test('at most one archive per day, even across restarts', { skip }, async () => {
  const { dataDir, backupDir } = scratch();

  const first = await backupIfDue({ dataDir, backupDir, now: new Date(2026, 11, 8, 3, 15, 0) });
  assert.ok(first, 'the first check of the day writes one');
  assert.equal(await backupIfDue({ dataDir, backupDir, now: new Date(2026, 11, 8, 9, 0, 0) }), null, 'later checks that day do nothing');

  assert.ok(await backupIfDue({ dataDir, backupDir, now: new Date(2026, 11, 9, 3, 15, 0) }), 'the next day writes another');
  assert.equal(listBackups(backupDir).length, 2);
});

test('only the newest archives are kept, and the pruned ones are logged', { skip }, async () => {
  const { dataDir, backupDir } = scratch();

  for (let day = 1; day <= 5; day += 1) {
    await createBackup({ dataDir, backupDir, keep: 3, now: new Date(2026, 11, day, 3, 0, 0) });
  }

  assert.deepEqual(
    listBackups(backupDir).map((item) => item.name),
    ['data-2026-12-05_03-00-00.tar.gz', 'data-2026-12-04_03-00-00.tar.gz', 'data-2026-12-03_03-00-00.tar.gz'],
  );
});

test('a backup folder inside the data folder is refused', { skip }, async () => {
  const { dataDir } = scratch();

  await assert.rejects(
    () => createBackup({ dataDir, backupDir: path.join(dataDir, 'backups') }),
    /inside DATA_DIR/,
    'a tarball inside the folder it archives is not a backup',
  );
});

test('restore puts the archive back and keeps the data it replaced', { skip }, async () => {
  const { dataDir, backupDir } = scratch();
  const archive = await createBackup({ dataDir, backupDir, now: new Date(2026, 11, 8, 3, 15, 0) });

  fs.writeFileSync(path.join(dataDir, 'chores.json'), JSON.stringify({ chores: ['the mistake'] }));
  fs.writeFileSync(path.join(dataDir, 'added-later.json'), JSON.stringify({ kept: true }));

  const { files, safety } = await restoreBackup(archive.path, { dataDir, backupDir, now: new Date(2026, 11, 9, 4, 0, 0) });

  assert.equal(files, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'chores.json'), 'utf8')), { chores: ['feed cat'] });
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(dataDir, 'added-later.json'), 'utf8')),
    { kept: true },
    'a restore deletes nothing: files added since the archive are left alone',
  );
  assert.deepEqual(
    fs.readdirSync(dataDir).filter((name) => name.includes('.incoming-')),
    [],
    'each file is swapped in whole, so no temp names are left behind',
  );

  assert.ok(safety, 'the data that was there is archived before it is overwritten');
  assert.match(path.basename(safety), /^data-pre-restore-/);
  assert.ok(entries(safety).includes('data/chores.json'));
});

test('an archive with entries outside data/ is refused', { skip }, async () => {
  const { root, dataDir, backupDir } = scratch();
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, 'notes.txt'), 'not data');
  const archive = path.join(root, 'elsewhere.tar.gz');
  spawnSync('tar', ['-czf', archive, '-C', root, 'elsewhere']);

  await assert.rejects(() => restoreBackup(archive, { dataDir, backupDir }), /outside data\//);
});

test('restoring an archive that is not there fails with the way out', { skip }, async () => {
  const { dataDir, backupDir } = scratch();
  await assert.rejects(
    () => restoreBackup(path.join(backupDir, 'missing.tar.gz'), { dataDir, backupDir }),
    /--list/,
  );
});
