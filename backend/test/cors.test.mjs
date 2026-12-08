// The dashboard is same-origin in both setups (nginx proxies /api in the
// container, vite proxies it in dev), and every route is readable from there —
// the PIN only gates the Manage saves. So the one thing standing between a page
// open on another site and the household's chores, photos and calendar events is
// the Origin check. These cases pin both sides: the dashboard works, everything
// else is refused before a handler runs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LISTED = 'http://tablet.lan:5173';
const STRANGE = 'http://evil.example';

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
let serverLog = '';

before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-cors-'));
  base = `http://127.0.0.1:${await freePort()}`;
  child = spawn(process.execPath, ['server.js'], {
    cwd: BACKEND_DIR,
    env: { ...process.env, TZ: 'UTC', DATA_DIR: dataDir, PORT: new URL(base).port, CORS_ORIGINS: LISTED },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });

  const deadline = Date.now() + 20000;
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

test('a request with no Origin is served, so curl and the healthcheck keep working', async () => {
  const res = await fetch(`${base}/api/health`);

  assert.equal(res.status, 200);
});

test("the dashboard's own host is served, because browsers send Origin on writes", async () => {
  const res = await fetch(`${base}/api/settings/general`, { headers: { origin: base } });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), base, 'the origin is reflected back');
});

test('an origin listed in CORS_ORIGINS is served', async () => {
  const res = await fetch(`${base}/api/health`, { headers: { origin: LISTED } });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), LISTED);
});

test('a page on another site cannot read the data', async () => {
  const res = await fetch(`${base}/api/chores`, { headers: { origin: STRANGE } });

  assert.equal(res.status, 403);
  assert.equal(
    res.headers.get('access-control-allow-origin'),
    null,
    'no CORS header, so a browser could not read the body even if it were sent',
  );
});

test('a page on another site cannot write the data', async () => {
  const res = await fetch(`${base}/api/chores/add`, {
    method: 'POST',
    headers: { origin: STRANGE, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'added from a strange page' }),
  });

  assert.equal(res.status, 403, 'refused before the handler, not with a validation error');
  const chores = JSON.stringify(await (await fetch(`${base}/api/chores`)).json());
  assert.ok(!chores.includes('added from a strange page'), 'nothing was saved');
});

test('a preflight from another site is refused, and one from this host answered', async () => {
  const preflight = (origin) =>
    fetch(`${base}/api/chores/add`, {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    });

  const refused = await preflight(STRANGE);
  assert.equal(refused.status, 403, 'a JSON write never gets as far as being sent');
  assert.equal(refused.headers.get('access-control-allow-origin'), null);

  const allowed = await preflight(base);
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), base);
});
