#!/usr/bin/env node
// Put a quarantined JSON file back in place, or clear one out for good.
//
// The store moves a damaged file aside as <name>.corrupt-<stamp> instead of
// letting the next save overwrite it, and the app fails closed while its
// grown-up PIN file is in that state. This is the way back, run on the server:
//
//   docker compose exec backend npm run restore -- grown-up-pin.json
//   docker compose exec backend npm run restore -- grown-up-pin.json --list
//   docker compose exec backend npm run restore -- chores.json --from chores.json.2026-12-08
//   docker compose exec backend npm run restore -- grown-up-pin.json --from grown-up-pin.json.corrupt-2026-12-08T04-20-44-363Z
//   docker compose exec backend npm run restore -- grown-up-pin.json --discard
//
// A restore writes the chosen file back (atomically) and keeps whatever it
// replaced as <name>.replaced-<stamp>, so nothing is ever deleted. By default
// it takes <name>.bak — the contents from before the last write, i.e. the real
// data rather than the bytes that turned out to be damaged. When a save was
// valid but wrong, `.bak` holds the wrong contents too; name a daily snapshot
// (<name>.<YYYY-MM-DD>, that day's starting contents) with --from instead.
// --discard is
// the way out when no copy can be trusted: it moves the live file and every
// damaged copy into <name>.discarded-<stamp>/ and leaves nothing behind. For
// grown-up-pin.json that means "no PIN set", the same as deleting the file by
// hand, so settings are open again until a new PIN is saved.

const fs = require('fs');
const path = require('path');
const { BACKUP_SUFFIX, listCorruptCopies, listSnapshots, writeJSON } = require('./jsonStore');

const DATA_DIR = process.env.DATA_DIR || '/app/data';

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function resolveTarget(file) {
  if (!file) throw new Error('Name the data file to work on, e.g. grown-up-pin.json');
  return path.isAbsolute(file) ? file : path.join(DATA_DIR, file);
}

function readCopy(file) {
  try {
    return { valid: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    return { valid: false, reason: err.message };
  }
}

function listCopies(file) {
  const copies = listCorruptCopies(file).map((copy) => ({ ...copy, kind: 'corrupt' }));
  for (const snapshot of listSnapshots(file)) copies.push({ ...snapshot, kind: 'snapshot' });
  const backup = `${file}${BACKUP_SUFFIX}`;
  try {
    const stats = fs.statSync(backup);
    copies.push({
      name: path.basename(backup),
      path: backup,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      kind: 'backup',
    });
  } catch {
    /* no last-good copy */
  }
  return copies
    .map((copy) => ({ ...copy, ...readCopy(copy.path) }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

// Restore the newest copy that still parses, or the one named in `from`.
function restore(file, { from = null, force = false } = {}) {
  const copies = listCopies(file);
  if (!copies.length) {
    throw new Error(`No copies of ${path.basename(file)} were found (no .bak, no snapshot, no damaged copy).`);
  }

  let chosen;
  if (from) {
    chosen = copies.find((copy) => copy.name === from || copy.path === from);
    if (!chosen) {
      throw new Error(
        `${from} is not one of the copies of ${path.basename(file)}. Run --list to see them.`,
      );
    }
  } else {
    // The last-good copy first: it is the file's real contents, where a damaged
    // copy may be a half-written version. Then the newest daily snapshot, which
    // is one save-day further back, for a save that was valid but wrong.
    chosen = copies.find((copy) => copy.kind === 'backup' && copy.valid) ||
      copies.find((copy) => copy.kind === 'snapshot' && copy.valid) ||
      copies.find((copy) => copy.valid) ||
      copies[0];
  }
  if (!chosen.valid && !force) {
    throw new Error(
      `${chosen.name} is not valid JSON (${chosen.reason}). ` +
        'Repair it first, restore an older copy with --from, or pass --force to put it back as it is.',
    );
  }

  // Keep whatever is in place now: a restore must not be the thing that loses data.
  const replaced = fs.existsSync(file) ? path.join(path.dirname(file), `${path.basename(file)}.replaced-${stamp()}`) : null;
  if (replaced) fs.renameSync(file, replaced);

  if (chosen.valid) writeJSON(file, chosen.value);
  else fs.copyFileSync(chosen.path, file);

  return { copy: chosen.name, replaced, valid: chosen.valid };
}

function discard(file) {
  const copies = listCopies(file);
  const hasLive = fs.existsSync(file);
  if (!copies.length && !hasLive) {
    throw new Error(`Nothing to discard for ${path.basename(file)}.`);
  }

  const dir = `${file}.discarded-${stamp()}`;
  fs.mkdirSync(dir);
  const moved = [];
  if (hasLive) {
    fs.renameSync(file, path.join(dir, path.basename(file)));
    moved.push(path.basename(file));
  }
  for (const copy of copies) {
    fs.renameSync(copy.path, path.join(dir, copy.name));
    moved.push(copy.name);
  }
  return { dir, moved };
}

function main(argv) {
  const options = { list: false, discard: false, force: false, from: null };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--list') options.list = true;
    else if (arg === '--discard') options.discard = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--from') {
      options.from = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else positional.push(arg);
  }

  const file = resolveTarget(positional[0]);
  const name = path.basename(file);

  if (options.discard) {
    const { dir, moved } = discard(file);
    console.log(`Moved ${moved.length} file(s) for ${name} into ${dir}:`);
    for (const item of moved) console.log(`  ${item}`);
    if (name === 'grown-up-pin.json') {
      console.log('No PIN is set now: the gate is off until a new one is saved in Manage.');
    }
    return;
  }

  if (options.list) {
    const copies = listCopies(file);
    if (!copies.length) {
      console.log(`No copies of ${name} (no .bak, no snapshot, no damaged copy).`);
      return;
    }
    console.log(`Copies of ${name}, newest first:`);
    for (const copy of copies) {
      const label = copy.kind === 'backup' ? 'last good copy' : copy.kind === 'snapshot' ? 'daily snapshot' : 'damaged copy';
      console.log(
        `  ${copy.name}  ${copy.size} bytes  ${label}  ${copy.valid ? 'valid JSON' : `NOT valid: ${copy.reason}`}`,
      );
    }
    return;
  }

  const { copy, replaced, valid } = restore(file, options);
  console.log(`Restored ${name} from ${copy}${valid ? '' : ' (invalid JSON, --force)'}.`);
  if (replaced) console.log(`What it replaced is kept at ${replaced}.`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`restore: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { listCopies, restore, discard, resolveTarget };
