// `ok: true` alone cannot tell a working household from one whose data folder
// went read-only or whose backups quietly stopped weeks ago. These cases pin the
// payload Docker's healthcheck and a human both read: whether ./data takes a
// write (and `ok` follows it, so a read-only volume shows as unhealthy), the
// free space on that disk, and when the newest archive in BACKUP_DIR was written.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Written as a whole second so the timestamp survives stat without rounding.
const BACKUP_MTIME = new Date('2026-12-08T03:15:00Z');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

let child;
let base;
let dataDir;
let backupDir;
let serverLog = '';

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-health-'));
  backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-health-backups-'));
  // A stand-in archive carrying today's name, so the boot check counts the day
  // as done and the route has a newest archive to report. Its bytes are
  // irrelevant here; backup.test.mjs covers real archives.
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const today = `data-${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}_00-00-00.tar.gz`;
  fs.writeFileSync(path.join(backupDir, today), '');
  fs.utimesSync(path.join(backupDir, today), BACKUP_MTIME, BACKUP_MTIME);

  base = `http://127.0.0.1:${await freePort()}`;
  child = spawn(process.execPath, ['server.js'], {
    cwd: BACKEND_DIR,
    env: {
      ...process.env,
      TZ: 'UTC', // so "today" in backup.js is the same day this file names
      DATA_DIR: dataDir,
      BACKUP_DIR: backupDir,
      PORT: new URL(base).port,
      DASHBOARD_URL: 'http://localhost:3000/',
      CORS_ORIGINS: '',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      GOOGLE_REDIRECT_URI: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });

  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`server did not start\n${serverLog}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
});

after(() => {
  if (child) child.kill();
});

test('reports a writable data folder, the free space and the newest backup', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();

  assert.equal(body.dataWritable, true);
  assert.equal(body.ok, true, 'a backend that can save is healthy');
  assert.ok(
    Number.isInteger(body.diskFreeMb) && body.diskFreeMb > 0,
    `diskFreeMb should be a positive whole number of MB, got ${body.diskFreeMb}`,
  );
  assert.equal(body.lastBackupAt, BACKUP_MTIME.toISOString(), 'dated from the newest archive on disk');
  assert.deepEqual(
    fs.readdirSync(dataDir).filter((name) => name.startsWith('.write-check-')),
    [],
    'the shared write probe must not leave a file behind',
  );
});

test(
  'a data folder it cannot write reports unhealthy',
  { skip: process.getuid?.() === 0 ? 'root can write to a read-only folder' : false },
  async () => {
    fs.chmodSync(dataDir, 0o555);
    try {
      const body = await (await fetch(`${base}/api/health`)).json();
      assert.equal(body.dataWritable, false);
      assert.equal(body.ok, false, 'the Docker healthcheck reads ok, so it has to follow writability');
    } finally {
      fs.chmodSync(dataDir, 0o755);
    }

    const recovered = await (await fetch(`${base}/api/health`)).json();
    assert.equal(recovered.ok, true, 'and it goes healthy again once the folder is writable');
  },
);
