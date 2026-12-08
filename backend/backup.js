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
// `./backups` still shares a disk with `./data`, so with `BACKUP_REMOTE` set the
// same run also mirrors those archives to an rsync destination — a NAS over SSH,
// an rsync daemon, or a mounted NAS folder — and `--restore` can name an archive
// on that remote, which it fetches first. The mirror deletes only our own
// `data-*.tar.gz` beyond the local retention; everything else in the destination
// is left alone.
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
// Empty means no off-box copy: a bare `node server.js` writes nothing anywhere
// but BACKUP_DIR, the same way it did before the remote existed.
const BACKUP_REMOTE = (process.env.BACKUP_REMOTE || '').trim();
const BACKUP_SSH_KEY = (process.env.BACKUP_SSH_KEY || '').trim();
const BACKUP_SSH_PORT = (process.env.BACKUP_SSH_PORT || '').trim();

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

// Async on purpose, like tar below: the server keeps answering while a large
// folder is compressed or a slow NAS is written to.
function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => reject(new Error(`could not run ${command}: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else {
        const err = new Error(`${command} ${args.join(' ')} failed: ${stderr.trim()}`);
        err.exitCode = code; // for tar, 1 is "a file changed while reading", 2 is fatal
        reject(err);
      }
    });
  });
}

// `tar` is in the alpine base image, and inside the container it is the only
// thing that ever writes the archive — the JSON store stays the only writer of
// the data files themselves.
function runTar(args) {
  return runCommand('tar', args);
}

// `user@nas:/volume1/backups` needs ssh; `nas::backup/family` is an rsync
// daemon, and a plain `/mnt/nas/...` is a mounted folder — no ssh involved.
function usesSsh(spec) {
  return spec.includes(':') && !spec.includes('::') && !spec.startsWith('/');
}

// BatchMode=yes so a missing or passphrase-protected key fails the run instead
// of waiting on a prompt nobody can answer from a cron tick. accept-new trusts a
// host the first time and remembers it, so a NAS rebuild is a warning, not a
// hang.
function sshCommand() {
  const parts = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new'];
  if (BACKUP_SSH_KEY) parts.push('-i', BACKUP_SSH_KEY);
  if (BACKUP_SSH_PORT) parts.push('-p', BACKUP_SSH_PORT);
  return parts.join(' ');
}

// Mirror the archives, not the folder: `data-*.tar.gz` in, everything else in
// the destination excluded, and `--delete` then removes only our own archives
// that local retention has dropped. Excluded files are protected from --delete,
// so a folder shared with other backups is not emptied.
async function pushBackups({ backupDir = BACKUP_DIR, remote = BACKUP_REMOTE } = {}) {
  if (!remote) return null;
  // A mounted path that is the local backup folder would mirror the archives
  // onto the disk they are already on and look like a success.
  if (!remote.includes(':') && path.resolve(remote) === path.resolve(backupDir)) {
    throw new Error(
      `BACKUP_REMOTE (${remote}) is the folder the archives are already written to; point it at the NAS.`,
    );
  }
  const destination = remote.endsWith('/') ? remote : `${remote}/`;
  const args = ['-a', '--timeout=120', '--include=data-*.tar.gz', '--exclude=*', '--delete'];
  if (usesSsh(remote)) args.push('-e', sshCommand());
  args.push(`${path.resolve(backupDir)}/`, destination);
  await runCommand('rsync', args);
  return destination;
}

// On a fresh box `./backups` is empty and the only copy is on the NAS, so the
// restore command can name the archive where it lives and this pulls it back
// before the usual restore runs.
async function fetchArchive(source, { backupDir = BACKUP_DIR } = {}) {
  fs.mkdirSync(backupDir, { recursive: true });
  const args = ['-a', '--timeout=120'];
  if (usesSsh(source)) args.push('-e', sshCommand());
  args.push(source, `${path.resolve(backupDir)}/`);
  await runCommand('rsync', args);
  const local = path.join(backupDir, path.basename(source));
  if (!fs.existsSync(local)) throw new Error(`rsync ran but ${path.basename(source)} did not arrive in ${backupDir}.`);
  return local;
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
  remote = BACKUP_REMOTE,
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
  let pushed = null;
  try {
    pushed = await pushBackups({ backupDir, remote });
  } catch (err) {
    // The archive on this disk is good; only the off-box copy is missing. Keep
    // it, say so plainly, and let the next hourly check retry the mirror.
    err.message = `${err.message}\n${target} is kept; the next hourly run retries the push to ${remote}.`;
    throw err;
  }
  return { name: path.basename(target), path: target, bytes: fs.statSync(target).size, removed, pushed };
}

// At most one daily archive: if today's exists, today is done. The mirror is
// retried on every check either way, so a NAS that was off overnight catches up
// without a second archive being written.
async function backupIfDue({ dataDir = DATA_DIR, backupDir = BACKUP_DIR, keep = BACKUP_KEEP, now = new Date(), remote = BACKUP_REMOTE } = {}) {
  const today = `${BACKUP_PREFIX}${localDate(now)}_`;
  if (listBackups(backupDir).some((backup) => backup.name.startsWith(today))) {
    if (remote) await pushBackups({ backupDir, remote });
    return null;
  }
  return createBackup({ dataDir, backupDir, keep, now, remote });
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
  // A remote the restore has to fetch from is named in the same argument, so the
  // one command works on a fresh box whose ./backups is empty.
  let source = archive;
  if (!fs.existsSync(archive) && usesSsh(archive)) {
    try {
      source = await fetchArchive(archive, { backupDir });
    } catch (err) {
      throw new Error(
        `${err.message}\nCould not fetch ${archive}. Check the NAS is reachable and BACKUP_SSH_KEY is mounted, ` +
          `or copy the archive into ${backupDir} yourself.`,
      );
    }
  }
  if (!fs.existsSync(source)) {
    throw new Error(`${archive} does not exist. Run --list to see the archives, or name the copy on the remote (nas:/path/${path.basename(archive)}).`);
  }
  await archiveEntries(source);

  let safety = null;
  if (fs.existsSync(dataDir)) {
    safety = await createBackup({
      dataDir,
      backupDir,
      keep,
      now,
      name: `data-pre-restore-${localStamp(now)}`,
      remote: null, // a restore must not depend on the NAS being reachable
    });
  }

  const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), 'data-restore-'));
  let files = 0;
  try {
    await runTar(['-xzf', source, '-C', unpacked]);
    fs.mkdirSync(dataDir, { recursive: true });
    files = copyTree(path.join(unpacked, 'data'), dataDir);
  } finally {
    fs.rmSync(unpacked, { recursive: true, force: true });
  }

  return { files, safety: safety ? safety.path : null, archive: source };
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
    const { files, safety, archive } = await restoreBackup(options.restore, { now: new Date() });
    console.log(`Restored ${files} file(s) into ${DATA_DIR} from ${path.basename(archive)}.`);
    if (safety) console.log(`What was there before is kept at ${safety}.`);
    console.log('Restart the backend so it reads the restored files: docker compose restart backend');
    return;
  }

  const made = await createBackup({ now: new Date() });
  console.log(`Backed up ${DATA_DIR} to ${made.path} (${made.bytes} bytes).`);
  if (made.pushed) console.log(`Mirrored the archives to ${made.pushed}.`);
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
  pushBackups,
  restoreBackup,
};
