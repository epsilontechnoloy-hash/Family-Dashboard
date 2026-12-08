// The last-good .bak copy, the atomic swap and the damaged-file quarantine all
// live inside writeJSON, so they only protect the files that go through it. A
// route that reached for fs.writeFileSync on a data file would skip all three
// and look fine until the day it mattered, so this pins the invariant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// jsonStore owns the write primitives; restore moves files around on purpose.
const STORE_MODULES = new Set(['jsonStore.js', 'restore.js']);

const WRITE_CALL = /\bfs\.(writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|openSync)\s*\(/;

// The only direct writes allowed: uploaded image bytes, and the empty file
// /api/health creates in the data folder to prove it can still save. None of
// them is household data, and each is a one-line call, which is what lets this
// stay a line scan.
const ALLOWED_WRITES = [
  /fs\.writeFileSync\(path\.join\(PEOPLE_PHOTOS_DIR,/,
  /fs\.writeFileSync\(path\.join\(PHOTOS_DIR,/,
  /fs\.writeFileSync\(probe, ''\)/,
];

function backendSources() {
  return fs
    .readdirSync(BACKEND_DIR)
    .filter((name) => name.endsWith('.js') && !STORE_MODULES.has(name))
    .map((name) => ({ name, source: fs.readFileSync(path.join(BACKEND_DIR, name), 'utf8') }));
}

test('every direct fs write in the backend is an upload, not JSON', () => {
  const findings = [];
  let allowed = 0;

  for (const { name, source } of backendSources()) {
    source.split('\n').forEach((line, index) => {
      if (!WRITE_CALL.test(line)) return;
      const text = line.trim();
      if (ALLOWED_WRITES.some((pattern) => pattern.test(text))) {
        allowed += 1;
        return;
      }
      findings.push(`${name}:${index + 1} ${text.slice(0, 120)}`);
    });
  }

  assert.deepEqual(
    findings,
    [],
    'write household data through writeJSON, so it gets the atomic swap and the .bak copy',
  );
  assert.equal(allowed, 3, 'two uploaded images and the health probe are the only direct writes allowed');
});

test('every path in FILES is a .json file, so writeJSON and its backup cover it', () => {
  const source = fs.readFileSync(path.join(BACKEND_DIR, 'server.js'), 'utf8');
  const start = source.indexOf('const FILES = {');
  assert.notEqual(start, -1, 'expected the FILES table in server.js');
  const block = source.slice(start, source.indexOf('};', start));
  const entries = [...block.matchAll(/^\s+(\w+):\s*path\.join\(DATA_DIR,\s*'([^']+)'\)/gm)];

  assert.ok(entries.length >= 20, `expected the FILES table, found ${entries.length} entries`);
  const notJson = entries
    .filter(([, , file]) => !file.endsWith('.json'))
    .map(([, key, file]) => `${key}: ${file}`);
  assert.deepEqual(notJson, [], 'a non-JSON data file would not be covered by the store');
});

test('writeJSON is only ever given a FILES path', () => {
  const source = fs.readFileSync(path.join(BACKEND_DIR, 'server.js'), 'utf8');
  const args = [...source.matchAll(/writeJSON\(\s*([^,]+),/g)].map((match) => match[1].trim());

  assert.ok(args.length > 50, `expected the writeJSON call sites, found ${args.length}`);
  const odd = args.filter((arg) => !/^FILES\.\w+$/.test(arg));
  assert.deepEqual(odd, [], 'a computed path here would bypass the per-file backup and restore naming');
});
