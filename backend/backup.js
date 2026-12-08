#!/usr/bin/env node
// Timestamped tarballs of the data directory, kept outside the container.
//
// The store keeps `.bak` copies and daily snapshots, but all of them live in
// `./data` on the same disk as the originals: they survive a bad save, not a
// dead disk, a wiped volume or a stray `rm -rf data`. This is the copy that
// leaves the box.
//
//   docker compose exec backend npm run backup
//   docker compose exec backend npm run backup -- --list
//   docker compose exec backend npm run backup -- --restore /app/backups/data-2026-12-08_03-15-00.tar.gz
//
// `BACKUP_DIR` (set in docker-compose.yml to the host-mounted `/app/backups`)
// must point outside `DATA_DIR`; a tarball inside the folder it archives would
// be both useless and self-recursive. The archives are named from the local
// clock, `data-YYYY-MM-DD_HH-MM-SS.tar.gz`, so the name sorts and you can see
// at a glance when the last good one was taken.
//
// The schedule is in server.js: an hourly check that writes at most one archive
// per calendar day (like the store's daily snapshots), so a container that was
// down at the scheduled minute still gets that day's copy. Only the newest
// `BACKUP_KEEP` archives (default 30) are kept; older ones are deleted once a
// new archive has been written successfully.
//
// tar runs as a child process and is awaited, never `spawnSync`: archiving the
// photos can take seconds, and a synchronous child would stall every API
// request in the backend for that whole time.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DATA_DIR = process.env.DATA_DIR || '/app/data';
const BACKUP_DIR = process.env.BACKUP_DIR || '/app/backups';
const BACKUP_KEEP = Number(process.env.BACKUP_KEEP) || 30;

const BACKUP_PREFIX = 'data-';
const BACKUP_EXT = '.tar.gz';
// Only the daily archives: the pre-restore copies are deliberately outside the
// retention window, like the `.replaced-<stamp>` files restore.js leaves behind.
const DAILY_NAME = /^data-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(-\d+)?\.tar\.gz$/;

function pad(value) {
  return String(value).padStart(2, '0');
}

function localDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function localStamp(date) {
  return `${localDate(date)}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

// `tar` is in the alpine base image, and inside the container it is the only
// thing that ever writes the archive — the JSON store stays the only writer of
// the data files themselves. Async on purpose: the server keeps answering while
// a large folder is compressed.
function runTar(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', args);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => reject(new Error(`could not run tar: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else {
        const err = new Error(`tar ${args.join(' ')} failed: ${stderr.trim()}`);
        err.exitCode = code; // 1 is "a file changed while reading", 2 is fatal
        reject(err);
      }
    });
  });
}

// A backup inside the folder it archives is a growing tarball inside itself,
// and it would be lost with the data it was meant to survive.
function assertOutside(backupDir, dataDir) {
  const backups = path.resolve(backupDir);
  const data = path.resolve(dataDir);
  if (backups === data || backups.startsWith(data + path.sep)) {
    throw new Error(
      `BACKUP_DIR (${backupDir}) is inside DATA_DIR (${dataDir}). ` +
        'Point it at a host-mounted folder outside ./data.',
    );
  }
}

function listBackups(backupDir = BACKUP_DIR) {
  let names;
  try {
    names = fs.readdirSync(backupDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => DAILY_NAME.test(name))
    .map((name) => {
      const full = path.join(backupDir, name);
      try {
        const stats = fs.statSync(full);
        return { name, path: full, size: stats.size, mtimeMs: stats.mtimeMs };
      } catch {
        return null; // removed while we were looking
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.name.localeCompare(a.name)); // newest first
}

// Delete the archives beyond the newest `keep`, and say which ones: a backup
// that disappears without a word is the kind of thing you only notice when you
// need it. Best effort — a failed delete must not fail the backup.
function pruneBackups(backupDir = BACKUP_DIR, keep = BACKUP_KEEP) {
  const removed = [];
  for (const backup of listBackups(backupDir).slice(keep)) {
    try {
      fs.unlinkSync(backup.path);
      removed.push(backup.name);
      console.log(`[backup] pruned ${backup.name}`);
    } catch (err) {
      console.error(`[backup] could not prune ${backup.name}: ${err.message}`);
    }
  }
  return removed;
}

async function createBackup({
  dataDir = DATA_DIR,
  backupDir = BACKUP_DIR,
  keep = BACKUP_KEEP,
  now = new Date(),
  name = null,
} = {}) {
  if (!fs.existsSync(dataDir)) throw new Error(`Nothing to back up: ${dataDir} does not exist.`);
  assertOutside(backupDir, dataDir);
  fs.mkdirSync(backupDir, { recursive: true });

  const base = name || `${BACKUP_PREFIX}${localStamp(now)}`;
  // Two archives in the same second (a manual run next to the scheduled one)
  // must not silently overwrite each other; the suffix still matches the daily
  // name, so retention covers it.
  let target = path.join(backupDir, `${base}${BACKUP_EXT}`);
  for (let n = 1; fs.existsSync(target); n += 1) target = path.join(backupDir, `${base}-${n}${BACKUP_EXT}`);
  const partial = `${target}.partial`;
  try {
    // `-C <parent> <basename>` puts the files in the archive as `data/...`, so a
    // restore lands in the same shape wherever the folder is.
    await runTar([
      '-czf',
      partial,
      '-C',
      path.dirname(path.resolve(dataDir)),
      path.basename(path.resolve(dataDir)),
    ]);
    fs.renameSync(partial, target); // only a complete archive gets the final name
  } catch (err) {
    // tar exits 1 when a file changed while it was read — a save arriving during
    // the archive, which is normal here. The archive itself is complete, so keep
    // it if it lists; a fatal error (exit 2, no tar, empty archive) removes the
    // partial file and fails properly. A backup that only works on a quiet day
    // is not a backup.
    let salvaged = false;
    if (err.exitCode === 1 && fs.existsSync(partial)) {
      try {
        const listed = await runTar(['-tzf', partial]);
        salvaged = listed.trim().length > 0;
      } catch {
        salvaged = false;
      }
    }
    if (!salvaged) {
      try {
        fs.unlinkSync(partial);
      } catch {
        /* nothing to clean up */
      }
      throw err;
    }
    console.error('[backup] a data file changed while it was being read; kept the archive because it is complete');
    fs.renameSync(partial, target);
  }

  const removed = base.startsWith('data-pre-restore-') ? [] : pruneBackups(backupDir, keep);
  return { name: path.basename(target), path: target, bytes: fs.statSync(target).size, removed };
}

// At most one daily archive: if today's exists, today is done.
async function backupIfDue({ dataDir = DATA_DIR, backupDir = BACKUP_DIR, keep = BACKUP_KEEP, now = new Date() } = {}) {
  const today = `${BACKUP_PREFIX}${localDate(now)}_`;
  if (listBackups(backupDir).some((backup) => backup.name.startsWith(today))) return null;
  return createBackup({ dataDir, backupDir, keep, now });
}

// Every entry has to stay under `data/`, so an archive cannot write outside the
// data folder when it is unpacked.
async function archiveEntries(archive) {
  const listed = await runTar(['-tzf', archive]);
  const entries = listed.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!entries.length) throw new Error(`${archive} is empty.`);
  const outside = entries
    .map((entry) => entry.replace(/^\.\//, ''))
    .filter((entry) => entry.startsWith('/') || entry.split('/').includes('..') || !(entry === 'data' || entry.startsWith('data/')));
  if (outside.length) {
    throw new Error(`${archive} has entries outside data/ (${outside.slice(0, 3).join(', ')}); refusing to unpack it.`);
  }
  return entries;
}

function uniqueSuffix() {
  return `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

// Copy an unpacked tree into place one file at a time, each through a temp name
// plus a rename, so a restore interrupted halfway leaves whole files rather
// than half-written ones. Files added since the archive are left alone.
function copyTree(from, to) {
  let count = 0;
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(target, { recursive: true });
      count += copyTree(source, target);
    } else {
      const incoming = `${target}.incoming-${uniqueSuffix()}`;
      fs.copyFileSync(source, incoming);
      fs.renameSync(incoming, target);
      count += 1;
    }
  }
  return count;
}

// Put an archive back. The current data is archived first as
// `data-pre-restore-<stamp>.tar.gz`, so the one command that overwrites the
// household's data cannot be the thing that loses it.
async function restoreBackup(archive, { dataDir = DATA_DIR, backupDir = BACKUP_DIR, keep = BACKUP_KEEP, now = new Date() } = {}) {
  if (!archive) throw new Error('Name the archive to restore, e.g. --restore /app/backups/data-2026-12-08_03-15-00.tar.gz');
  if (!fs.existsSync(archive)) throw new Error(`${archive} does not exist. Run --list to see the archives.`);
  await archiveEntries(archive);

  let safety = null;
  if (fs.existsSync(dataDir)) {
    safety = await createBackup({
      dataDir,
      backupDir,
      keep,
      now,
      name: `data-pre-restore-${localStamp(now)}`,
    });
  }

  const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), 'data-restore-'));
  let files = 0;
  try {
    await runTar(['-xzf', archive, '-C', unpacked]);
    fs.mkdirSync(dataDir, { recursive: true });
    files = copyTree(path.join(unpacked, 'data'), dataDir);
  } finally {
    fs.rmSync(unpacked, { recursive: true, force: true });
  }

  return { files, safety: safety ? safety.path : null };
}

async function main(argv) {
  const options = { list: false, restore: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--list') options.list = true;
    else if (arg === '--restore') {
      options.restore = argv[i + 1];
      i += 1;
    } else throw new Error(`Unknown argument ${arg}`);
  }

  if (options.list) {
    const backups = listBackups();
    if (!backups.length) {
      console.log(`No backups in ${BACKUP_DIR} yet.`);
      return;
    }
    console.log(`Backups in ${BACKUP_DIR}, newest first (keeping the newest ${BACKUP_KEEP}):`);
    for (const backup of backups) {
      console.log(`  ${backup.name}  ${backup.size} bytes  ${new Date(backup.mtimeMs).toLocaleString()}`);
    }
    return;
  }

  if (options.restore) {
    const { files, safety } = await restoreBackup(options.restore, { now: new Date() });
    console.log(`Restored ${files} file(s) into ${DATA_DIR} from ${path.basename(options.restore)}.`);
    if (safety) console.log(`What was there before is kept at ${safety}.`);
    console.log('Restart the backend so it reads the restored files: docker compose restart backend');
    return;
  }

  const made = await createBackup({ now: new Date() });
  console.log(`Backed up ${DATA_DIR} to ${made.path} (${made.bytes} bytes).`);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`backup: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  BACKUP_DIR,
  BACKUP_KEEP,
  backupIfDue,
  createBackup,
  listBackups,
  pruneBackups,
  restoreBackup,
};
