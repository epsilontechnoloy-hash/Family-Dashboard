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

// The mirror is exercised against a local folder, which rsync treats as a plain
// destination: same filter and --delete rules as a NAS, no ssh or server needed.
const RSYNC = spawnSync('rsync', ['--version']).status === 0;
const skipRsync = RSYNC ? false : 'rsync is not available on this host';

function fakeBinary(root, name, body) {
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const file = path.join(bin, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return bin;
}

async function withPath(bin, fn) {
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  try {
    return await fn();
  } finally {
    process.env.PATH = before;
  }
}

test('each archive is mirrored off the box, and nothing else there is touched', { skip: skipRsync }, async () => {
  const { root, dataDir, backupDir } = scratch();
  const nas = path.join(root, 'nas');
  fs.mkdirSync(nas);
  fs.writeFileSync(path.join(nas, 'someone-elses-backup.tar.gz'), 'not ours');
  fs.writeFileSync(path.join(nas, 'data-2019-01-01_00-00-00.tar.gz'), 'ours, and long pruned here');

  const made = await createBackup({ dataDir, backupDir, now: new Date(2026, 11, 8, 3, 15, 0), remote: nas });

  assert.equal(made.pushed, `${nas}/`);
  assert.ok(fs.existsSync(path.join(nas, made.name)), 'the new archive reaches the destination');
  assert.ok(
    fs.existsSync(path.join(nas, 'someone-elses-backup.tar.gz')),
    '--delete removes only our own archives, so a shared folder is not emptied',
  );
  assert.ok(
    !fs.existsSync(path.join(nas, 'data-2019-01-01_00-00-00.tar.gz')),
    'an archive local retention dropped is dropped on the remote too',
  );
});

test('the remote keeps the same window as local retention', { skip: skipRsync }, async () => {
  const { root, dataDir, backupDir } = scratch();
  const nas = path.join(root, 'nas');
  fs.mkdirSync(nas);

  for (let day = 1; day <= 5; day += 1) {
    await createBackup({ dataDir, backupDir, keep: 3, remote: nas, now: new Date(2026, 11, day, 3, 0, 0) });
  }

  assert.deepEqual(
    fs.readdirSync(nas).sort(),
    listBackups(backupDir).map((item) => item.name).sort(),
    'the NAS does not grow past BACKUP_KEEP',
  );
});

test('a push that fails keeps the archive here and says where it is', { skip }, async () => {
  const { root, dataDir, backupDir } = scratch();
  const bin = fakeBinary(root, 'rsync', 'echo "connection refused" >&2\nexit 1');

  let error;
  try {
    await withPath(bin, () =>
      createBackup({
        dataDir,
        backupDir,
        now: new Date(2026, 11, 8, 3, 15, 0),
        remote: 'nas:/volume1/backups/family-dashboard',
      }),
    );
  } catch (err) {
    error = err;
  }

  assert.ok(error, 'a failed push must surface instead of passing quietly');
  assert.match(error.message, /connection refused/);
  assert.match(error.message, /is kept; the next hourly run retries/, 'the message says the copy on this disk is safe');
  assert.equal(listBackups(backupDir).length, 1, 'the archive is still on this disk');
});

test('a later check retries the push without writing a second archive that day', { skip: skipRsync }, async () => {
  const { root, dataDir, backupDir } = scratch();
  const nas = path.join(root, 'nas');
  fs.mkdirSync(nas);

  await createBackup({ dataDir, backupDir, now: new Date(2026, 11, 8, 3, 15, 0), remote: null });
  const later = await backupIfDue({ dataDir, backupDir, now: new Date(2026, 11, 8, 9, 0, 0), remote: nas });

  assert.equal(later, null, 'today already has its archive');
  assert.deepEqual(
    fs.readdirSync(nas).sort(),
    listBackups(backupDir).map((item) => item.name).sort(),
    'the hourly check fills in a destination it missed',
  );
  assert.equal(listBackups(backupDir).length, 1, 'and does not archive the day twice');
});

test('with no remote configured nothing leaves the disk', { skip }, async () => {
  const { root, dataDir, backupDir } = scratch();
  const marker = path.join(root, 'rsync-was-called');
  const bin = fakeBinary(root, 'rsync', `touch ${marker}`);

  const made = await withPath(bin, () =>
    createBackup({ dataDir, backupDir, now: new Date(2026, 11, 8, 3, 15, 0), remote: null }),
  );

  assert.equal(made.pushed, null);
  assert.ok(!fs.existsSync(marker), 'a bare install must not grow a dependency on rsync');
});

test('a remote that is the backup folder itself is refused', { skip }, async () => {
  const { dataDir, backupDir } = scratch();

  await assert.rejects(
    () => createBackup({ dataDir, backupDir, now: new Date(2026, 11, 8, 3, 15, 0), remote: backupDir }),
    /already written to/,
    'mirroring onto the same disk is not an off-box copy, however it looks',
  );
});

test('a restore that cannot fetch from the remote says what to check', { skip }, async () => {
  const { root, dataDir, backupDir } = scratch();
  const bin = fakeBinary(root, 'rsync', 'echo "no route to host" >&2\nexit 1');

  await assert.rejects(
    () =>
      withPath(bin, () =>
        restoreBackup('nas:/volume1/backups/data-2026-12-08_03-15-00.tar.gz', { dataDir, backupDir }),
      ),
    /Could not fetch[\s\S]*BACKUP_SSH_KEY/,
  );
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(dataDir, 'chores.json'), 'utf8')),
    { chores: ['feed cat'] },
    'a restore that never got its archive leaves the data alone',
  );
});

test('a restore can name the copy on the remote and fetches it first', { skip }, async () => {
  const { root, dataDir, backupDir } = scratch();
  const remoteDir = path.join(root, 'nas');
  const archived = await createBackup({
    dataDir,
    backupDir: remoteDir,
    now: new Date(2026, 11, 8, 3, 15, 0),
    remote: null,
  });
  fs.rmSync(backupDir, { recursive: true, force: true }); // this box's ./backups is gone
  fs.writeFileSync(path.join(dataDir, 'chores.json'), JSON.stringify({ chores: ['the mistake'] }));

  const bin = fakeBinary(root, 'rsync', 'for last; do :; done\ncp "$FAKE_SOURCE" "$last/"');
  process.env.FAKE_SOURCE = archived.path;
  let result;
  try {
    result = await withPath(bin, () =>
      restoreBackup(`nas:/volume1/backups/${archived.name}`, {
        dataDir,
        backupDir,
        now: new Date(2026, 11, 9, 4, 0, 0),
      }),
    );
  } finally {
    delete process.env.FAKE_SOURCE;
  }

  assert.equal(result.files, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'chores.json'), 'utf8')), { chores: ['feed cat'] });
  assert.ok(fs.existsSync(path.join(backupDir, archived.name)), 'the fetched archive stays in ./backups');
});
