// The boot-time data folder probe. Run from backend/: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dataDirCheck from '../data-dir-check.js';

const { probeDataDir, checkDataDirWritable } = dataDirCheck;

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'family-data-check-'));
}

function fakeLog() {
  const lines = [];
  return { lines, error: message => lines.push(String(message)) };
}

test('accepts a writable data folder and leaves no probe file behind', () => {
  const dir = makeTempDir();
  const log = fakeLog();
  try {
    assert.equal(checkDataDirWritable(dir, { log }), true);
    assert.deepEqual(log.lines, []);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the shared probe reports a refused write and stays quiet', () => {
  const dir = makeTempDir();
  const denied = () => {
    const err = new Error('EACCES: permission denied, open probe');
    err.code = 'EACCES';
    throw err;
  };
  const removed = [];
  try {
    const result = probeDataDir(dir, {
      fsModule: { mkdirSync: () => {}, writeFileSync: denied, unlinkSync: file => removed.push(file) },
    });
    assert.equal(result.writable, false);
    assert.match(result.error.message, /EACCES/);
    assert.equal(removed.length, 1, 'the failed probe is removed');
    assert.match(removed[0], /\.write-check-/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reports a refused write with the folder path and the consequence', () => {
  const dir = makeTempDir();
  const denied = () => {
    const err = new Error(`EACCES: permission denied, open '${path.join(dir, '.write-check')}'`);
    err.code = 'EACCES';
    throw err;
  };
  const log = fakeLog();
  try {
    const result = checkDataDirWritable(dir, {
      fsModule: { mkdirSync: () => {}, writeFileSync: denied, unlinkSync: () => {} },
      log,
    });
    const text = log.lines.join('\n');
    assert.equal(result, false);
    assert.match(text, /DATA FOLDER IS NOT WRITABLE/);
    assert.ok(text.includes(dir), 'log names the data folder');
    assert.match(text, /EACCES/);
    assert.match(text, /HTTP 500/);
    assert.match(text, /:ro/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('catches a real read-only folder when the test is not root', { skip: process.getuid?.() === 0 }, () => {
  const dir = makeTempDir();
  fs.chmodSync(dir, 0o555);
  const log = fakeLog();
  try {
    assert.equal(checkDataDirWritable(dir, { log }), false);
    assert.match(log.lines.join('\n'), /DATA FOLDER IS NOT WRITABLE/);
  } finally {
    fs.chmodSync(dir, 0o755);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
