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
// damaged bytes.

const fs = require('fs');
const path = require('path');

const BACKUP_SUFFIX = '.bak';

function uniqueSuffix() {
  return `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

// Keep the file about to be replaced as <file>.bak — but only when it still
// parses: copying a damaged file over the last good copy would throw away the
// one thing worth keeping.
function preserveLastGood(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null; // nothing there yet (first write)
  }
  try {
    JSON.parse(raw);
  } catch {
    return null; // already damaged: leave the existing backup alone
  }

  const backup = `${file}${BACKUP_SUFFIX}`;
  const tmp = `${backup}.${uniqueSuffix()}.tmp`;
  try {
    fs.copyFileSync(file, tmp);
    fs.renameSync(tmp, backup);
    return backup;
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* nothing to clean up */
    }
    console.error(`[jsonStore] could not keep a backup of ${file}: ${err.message}`);
    return null;
  }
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

function writeJSON(file, data) {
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
    preserveLastGood(file); // the version being replaced, for restore to fall back on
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

module.exports = { BACKUP_SUFFIX, readJSON, readJSONSafe, listCorruptCopies, writeJSON };
