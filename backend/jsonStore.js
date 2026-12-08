// JSON file helpers for the file-backed store.
//
// Writes are atomic: the payload goes to a temp file in the same directory,
// is fsynced, and only then renamed over the target. A crash or power cut
// part-way through leaves the previous file untouched instead of a truncated
// one, which matters because these files are the only copy of the household's
// chores, stars, meals and settings.
//
// Reads keep the fallback contract server.js relies on, but a file that exists
// and cannot be parsed is no longer reported as "never written": the damaged
// bytes are moved aside to `<file>.corrupt-<stamp>` and the problem is logged,
// so the next write cannot quietly destroy them.
//
// Each write also keeps the file it is about to replace as `<file>.bak`, so a
// file damaged later can be restored to its real contents, not just to the
// damaged bytes. `.bak` only holds one version and is replaced on every save,
// so a save that is valid but wrong would overwrite the last good contents.
// The first save of each day therefore also keeps that day's starting contents
// as `<file>.<YYYY-MM-DD>`: one snapshot per file per day, never overwritten by
// later saves that day, so the mistake can be undone the next morning. Only the
// last 30 of them are kept; older ones are pruned when a new day's first
// snapshot is written, so the folder does not grow forever.

const fs = require('fs');
const path = require('path');

const BACKUP_SUFFIX = '.bak';

// The date part of a daily snapshot name: chores.json.2026-12-08
const SNAPSHOT_DATE = /^\d{4}-\d{2}-\d{2}$/;

// How many daily snapshots to keep per data file.
const SNAPSHOT_KEEP_DAYS = 30;

function uniqueSuffix() {
  return `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

// Copy `file` to `target` — but only when it still parses: copying a damaged
// file over a good copy would throw away the one thing worth keeping.
function keepCopy(file, target) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null; // nothing there yet (first write)
  }
  try {
    JSON.parse(raw);
  } catch {
    return null; // already damaged: leave any existing copy alone
  }

  const tmp = `${target}.${uniqueSuffix()}.tmp`;
  try {
    fs.copyFileSync(file, tmp);
    fs.renameSync(tmp, target);
    return target;
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* nothing to clean up */
    }
    console.error(`[jsonStore] could not keep a copy of ${file} at ${target}: ${err.message}`);
    return null;
  }
}

function preserveLastGood(file) {
  return keepCopy(file, `${file}${BACKUP_SUFFIX}`);
}

// One snapshot per calendar day, holding that day's starting contents. Write
// once: the rest of the day's saves move `.bak` instead, so a save that is
// valid but wrong cannot reach back and replace the morning's copy.
function snapshotDaily(file, now = new Date()) {
  const target = `${file}.${localDate(now)}`;
  if (fs.existsSync(target)) return null;
  const kept = keepCopy(file, target);
  // Drop the snapshots that fell out of the window, but only once the new day's
  // copy really exists: a failed copy must not also cost an older one.
  if (kept) pruneSnapshots(file);
  return kept;
}

// Delete the daily snapshots beyond the newest SNAPSHOT_KEEP_DAYS. Only a day's
// first save reaches this, so it runs at most once a day per data file. Best
// effort: a snapshot that cannot be removed is logged, never a reason for the
// save to fail.
function pruneSnapshots(file) {
  for (const snapshot of listSnapshots(file).slice(SNAPSHOT_KEEP_DAYS)) {
    try {
      fs.unlinkSync(snapshot.path);
    } catch (err) {
      console.error(`[jsonStore] could not prune ${snapshot.name}: ${err.message}`);
    }
  }
}

function localDate(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Keep a damaged file next to the original, never overwritten by later writes.
function quarantine(file) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let target = `${file}.corrupt-${stamp}`;
  for (let n = 1; fs.existsSync(target); n += 1) {
    target = `${file}.corrupt-${stamp}-${n}`;
  }
  try {
    fs.renameSync(file, target);
    return target;
  } catch (err) {
    console.error(`[jsonStore] could not preserve unreadable ${file}: ${err.message}`);
    return null;
  }
}

// Like readJSON, but says what happened, so a caller that must not guess (the
// grown-up PIN gate) can tell "never written" from "written and damaged".
function readJSONSafe(file, fallback) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { value: fallback, state: 'missing' };
    console.error(`[jsonStore] cannot read ${file}: ${err.message}`);
    return { value: fallback, state: 'unreadable' };
  }
  try {
    return { value: JSON.parse(raw), state: 'ok' };
  } catch (err) {
    const kept = quarantine(file);
    console.error(
      `[jsonStore] ${file} is not valid JSON (${err.message}); ` +
        (kept ? `damaged copy kept at ${kept}` : 'could not keep a copy') +
        ' — restore it with: npm run restore -- ' + path.basename(file),
    );
    return { value: fallback, state: 'damaged', keptPath: kept };
  }
}

function readJSON(file, fallback) {
  return readJSONSafe(file, fallback).value;
}

// The copies readJSON set aside, newest first. Their presence is how a caller
// tells "was damaged and moved away" from "was never there" after quarantine.
function listCorruptCopies(file) {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.corrupt-`;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const copies = [];
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const full = path.join(dir, name);
    try {
      const stats = fs.statSync(full);
      copies.push({ name, path: full, size: stats.size, mtimeMs: stats.mtimeMs });
    } catch {
      /* removed while we were looking */
    }
  }
  return copies.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

// The daily snapshots of a file, newest first — the date in the name sorts
// lexically, which is why it is YYYY-MM-DD.
function listSnapshots(file) {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const snapshots = [];
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    if (!SNAPSHOT_DATE.test(name.slice(prefix.length))) continue;
    const full = path.join(dir, name);
    try {
      const stats = fs.statSync(full);
      snapshots.push({ name, path: full, size: stats.size, mtimeMs: stats.mtimeMs });
    } catch {
      /* removed while we were looking */
    }
  }
  return snapshots.sort((a, b) => b.name.localeCompare(a.name));
}

// `now` is only for tests; a real save always uses the wall clock for the date.
function writeJSON(file, data, { now = new Date() } = {}) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${uniqueSuffix()}.tmp`);
  const payload = JSON.stringify(data, null, 2);

  // Preserve the existing file's mode; rename would otherwise apply 0666&~umask.
  let mode;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch {
    mode = undefined;
  }

  let fd;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, payload);
    if (mode !== undefined) fs.fchmodSync(fd, mode);
    fs.fsyncSync(fd); // on disk before it replaces the good file
    fs.closeSync(fd);
    fd = undefined;
    // The version being replaced: today's snapshot once a day, and .bak every
    // save, for restore to fall back on.
    snapshotDaily(file, now);
    preserveLastGood(file);
    fs.renameSync(tmp, file); // atomic within the same directory
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already gone */
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* nothing to clean up */
    }
    throw err;
  }
}

module.exports = {
  BACKUP_SUFFIX,
  readJSON,
  readJSONSafe,
  listCorruptCopies,
  listSnapshots,
  writeJSON,
};
