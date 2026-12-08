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

// The public URL the dashboard is opened on, with a path because DASHBOARD_URL is
// also the Google OAuth redirect base, and behind a proxy it is the only thing
// left that names the page's origin once Host has been rewritten.
const PUBLIC_URL = 'https://home.example.net/dashboard/';
const PUBLIC_ORIGIN = 'https://home.example.net';
// A second public name, unrelated to DASHBOARD_URL, so the X-Forwarded-Host case
// can only pass through that header.
const PROXIED_ORIGIN = 'http://nas.lan';

const started = [];

async function startServer(env) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-cors-'));
  const url = `http://127.0.0.1:${await freePort()}`;
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: BACKEND_DIR,
    env: { ...process.env, TZ: 'UTC', DATA_DIR: dataDir, PORT: new URL(url).port, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (chunk) => {
    log += chunk;
  });
  proc.stderr.on('data', (chunk) => {
    log += chunk;
  });
  started.push(proc);

  const deadline = Date.now() + 20000;
  for (;;) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) return url;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`server did not start\n${log}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// Two servers because the env that allows an origin differs: one knows the
// origin through CORS_ORIGINS, the other only through DASHBOARD_URL. Each blanks
// the other's variable so the case under test is the one that answers.
let base;
let dashboard;

before(async () => {
  base = await startServer({ CORS_ORIGINS: LISTED, DASHBOARD_URL: '' });
  dashboard = await startServer({ CORS_ORIGINS: '', DASHBOARD_URL: PUBLIC_URL });
});

after(() => {
  for (const proc of started) proc.kill();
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

test('DASHBOARD_URL stands in for the page origin when a proxy rewrites Host', async () => {
  const res = await fetch(`${dashboard}/api/settings/general`, { headers: { origin: PUBLIC_ORIGIN } });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), PUBLIC_ORIGIN);

  // A write reaches the handler and fails on the empty scratch data (no such
  // person) rather than at the gate — the point is that it was not refused.
  const write = await fetch(`${dashboard}/api/chores/add`, {
    method: 'POST',
    headers: { origin: PUBLIC_ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ personId: 'nobody', name: 'from the dashboard URL' }),
  });
  assert.equal(write.status, 404, 'the write reached the handler, it was not a CORS refusal');
  assert.equal((await write.json()).error, 'Person not found');
});

test('X-Forwarded-Host keeps the dashboard served when Host becomes the backend', async () => {
  // Host here is 127.0.0.1:port, the way it is backend:3001 behind nginx: only
  // the proxy header says which page the browser is actually on.
  const proxied = await fetch(`${base}/api/settings/general`, {
    headers: { origin: PROXIED_ORIGIN, 'x-forwarded-host': 'nas.lan:8080' },
  });
  assert.equal(proxied.status, 200);
  assert.equal(proxied.headers.get('access-control-allow-origin'), PROXIED_ORIGIN);

  const chained = await fetch(`${base}/api/settings/general`, {
    headers: { origin: PROXIED_ORIGIN, 'x-forwarded-host': 'nas.lan, proxy.internal' },
  });
  assert.equal(chained.status, 200, 'the first hop is the client-facing host');

  const preflight = await fetch(`${base}/api/chores/add`, {
    method: 'OPTIONS',
    headers: {
      origin: PROXIED_ORIGIN,
      'x-forwarded-host': 'nas.lan:8080',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type',
    },
  });
  assert.equal(preflight.status, 204, 'a JSON write is allowed through the proxy');

  const withoutHeader = await fetch(`${base}/api/settings/general`, { headers: { origin: PROXIED_ORIGIN } });
  assert.equal(withoutHeader.status, 403, 'the header is what allows it, not a blanket rule');
});
