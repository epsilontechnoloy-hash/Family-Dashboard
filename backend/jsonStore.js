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

const fs = require('fs');
const path = require('path');

function uniqueSuffix() {
  return `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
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

function readJSON(file, fallback) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return fallback; // genuinely not created yet
    console.error(`[jsonStore] cannot read ${file}: ${err.message}`);
    return fallback;
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    const kept = quarantine(file);
    console.error(
      `[jsonStore] ${file} is not valid JSON (${err.message}); ` +
        (kept ? `damaged copy kept at ${kept}` : 'could not keep a copy'),
    );
    return fallback;
  }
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

module.exports = { readJSON, writeJSON };
