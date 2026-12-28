// Chore and reward rules, exercised against a throwaway data directory.
//
// Run from backend/:   npm test
// or:                  node test/chore-rules.test.mjs
//
// The real server is spawned with DATA_DIR pointing at a fresh temp folder and
// TZ=UTC so "today" is predictable; the demo data in /app/data is never read
// or written. Each test seeds chores.json / people.json / general-settings.json
// directly and then talks to the HTTP API, because the server re-reads those
// files on every request.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { redeemedOn } from '../../frontend/src/utils/rewardDate.mjs';
import grownUpRoutes from '../grown-up-routes.js';
import googleEventColors from '../google-event-colors.js';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAY_MS = 24 * 60 * 60 * 1000;
const today = new Date().toISOString().slice(0, 10);
const dayKey = offset => new Date(Date.parse(`${today}T00:00:00Z`) + offset * DAY_MS).toISOString().slice(0, 10);
const lastDays = count => Array.from({ length: count }, (_, i) => dayKey(i - count)); // [today-count .. today-1]

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-chore-rules-'));

const ADULT_REWARD = { id: 'r1', name: 'Ice cream trip', starsRequired: 15, emoji: '🍦', needsApproval: true };
const PIN = '2468';

const { GROWN_UP_ROUTES } = grownUpRoutes;

// One concrete call per guarded route. The guard is checked before the handler,
// so each must come back 401 without the unlock — a typo in a route pattern
// would fall through to the handler and fail here instead.
const MANAGE_SAVES = [
  { method: 'POST', path: '/api/settings/general', body: {} },
  { method: 'POST', path: '/api/settings/weather-location', body: {} },
  { method: 'POST', path: '/api/photos/settings', body: {} },
  { method: 'GET', path: '/api/photos/fetch-url' },
  { method: 'POST', path: '/api/photos/upload', multipart: true },
  { method: 'DELETE', path: '/api/photos/photo_none.png' },
  { method: 'POST', path: '/api/google-oauth-config', body: {} },
  { method: 'DELETE', path: '/api/auth/google/accounts/none' },
  { method: 'POST', path: '/api/google-events/calendars', body: {} },
  { method: 'POST', path: '/api/calendars', body: {} },
  { method: 'POST', path: '/api/calendars/none', body: {} },
  { method: 'DELETE', path: '/api/calendars/none' },
  { method: 'POST', path: '/api/ics-feeds', body: {} },
  { method: 'POST', path: '/api/ics-feeds/none', body: {} },
  { method: 'DELETE', path: '/api/ics-feeds/none' },
  { method: 'POST', path: '/api/mealie/settings', body: {} },
  { method: 'POST', path: '/api/spoonacular/settings', body: {} },
  { method: 'POST', path: '/api/people/add', body: {} },
  { method: 'POST', path: '/api/people/update', body: {} },
  { method: 'POST', path: '/api/people/kid1/photo', multipart: true },
  { method: 'DELETE', path: '/api/people/kid1/photo' },
  { method: 'POST', path: '/api/chores/add', body: {} },
  { method: 'POST', path: '/api/chores/edit', body: {} },
  { method: 'POST', path: '/api/chores/reorder', body: {} },
  { method: 'POST', path: '/api/chores/set-person-hidden', body: {} },
  { method: 'POST', path: '/api/chores/set-stars', body: {} },
  { method: 'POST', path: '/api/chores/set-reward', body: {} },
  { method: 'POST', path: '/api/chores/randomize', body: {} },
  { method: 'POST', path: '/api/chores/adjust-stars', body: {} },
  { method: 'DELETE', path: '/api/chores/kid1/c1' },
  { method: 'POST', path: '/api/chores/rewards/add', body: {} },
  { method: 'POST', path: '/api/chores/rewards/emoji', body: {} },
  { method: 'POST', path: '/api/chores/rewards/needs-approval', body: {} },
  { method: 'DELETE', path: '/api/chores/rewards/kid1/r1' },
  { method: 'POST', path: '/api/chores/up-for-grabs/add', body: {} },
  { method: 'POST', path: '/api/chores/up-for-grabs/edit', body: {} },
  { method: 'POST', path: '/api/chores/up-for-grabs/reorder', body: {} },
  { method: 'POST', path: '/api/chores/up-for-grabs/reset', body: {} },
  { method: 'POST', path: '/api/chores/up-for-grabs/set-stars', body: {} },
  { method: 'DELETE', path: '/api/chores/up-for-grabs/none' },
];

function writeSeed({
  dates = [],
  streak = null,
  badges = [],
  badgeCounts = undefined,
  prestige = undefined,
  pause = null,
  stars = 0,
  rewards = [{ id: 'r1', name: 'Extra screen time', starsRequired: 5, emoji: '📱' }],
  history = [],
  pending = [],
  notices = [],
  showCelebration = true,
  chores = null,
} = {}) {
  const kid = {
    id: 'kid1',
    name: 'Kid 1',
    color: '#db2777',
    totalStars: stars,
    rewardGoal: { name: 'Ice cream trip', stars: 20 },
    rewards,
    rewardHistory: history,
    pendingRedemptions: pending,
    rewardNotices: notices,
    chores: chores || [{
      id: 'c1', name: 'Make bed', emoji: '🛏️', reset: 'daily',
      done: false, doneAt: null, stars: 1, periods: ['morning'],
      periodDone: {}, periodDoneAt: {},
    }],
  };
  if (dates.length) kid.celebrationDates = dates;
  if (streak !== null) kid.choreStreak = { count: streak, last: dates.length ? dates[dates.length - 1] : null };
  if (badges.length) kid.choreBadges = [...badges];
  if (badgeCounts) kid.choreBadgeCounts = { ...badgeCounts };
  if (Number.isInteger(prestige)) kid.chorePrestige = prestige;

  fs.writeFileSync(path.join(dataDir, 'chores.json'), JSON.stringify({ people: [kid], upForGrabs: [] }, null, 2));
  fs.writeFileSync(path.join(dataDir, 'people.json'), JSON.stringify({
    people: [{ id: 'kid1', name: 'Kid 1', color: '#db2777', type: 'child' }],
  }, null, 2));
  // Rewrite the whole settings file so a pause from one test can't leak into
  // the next.
  fs.writeFileSync(path.join(dataDir, 'general-settings.json'), JSON.stringify({
    hiddenNavItems: [],
    hiddenHomePanels: [],
    navLabels: {},
    countdownHideAfterDays: 1,
    routineTimeCutoffs: { morning: '11:00', afternoon: '17:00', evening: '21:00', bedtime: '23:59' },
    homeCalendarView: 'month',
    hideRecipeSourceLinks: false,
    showMealsOnHome: false,
    showChoreCelebration: showCelebration,
    chorePause: pause,
  }, null, 2));
}

// Push a waiting request's clock back past the one-second TTL this run uses,
// writing the file directly so no GET expires it first.
function ageWaitingRequest(requestId) {
  const choresFile = path.join(dataDir, 'chores.json');
  const data = JSON.parse(fs.readFileSync(choresFile, 'utf8'));
  const request = data.people
    .flatMap(p => p.pendingRedemptions || [])
    .find(r => r.id === requestId);
  request.at = new Date(Date.now() - 5000).toISOString();
  fs.writeFileSync(choresFile, JSON.stringify(data));
}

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

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['server.js'], {
  cwd: BACKEND_DIR,
  env: {
    ...process.env,
    TZ: 'UTC',
    DATA_DIR: dataDir,
    PORT: String(port),
    GROWN_UP_PIN_LOCK_MS: '250',
    REWARD_REQUEST_TTL_MS: '1000',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', chunk => { serverLog += chunk; });
child.stderr.on('data', chunk => { serverLog += chunk; });

async function waitForServer() {
  const deadline = Date.now() + 15000;
  for (;;) {
    try {
      const res = await fetch(`${base}/api/chores`);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`server did not start\n${serverLog}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function get(pathname) {
  const res = await fetch(base + pathname);
  assert.equal(res.status, 200, `GET ${pathname} returned ${res.status}`);
  return res.json();
}

async function post(pathname, body, token) {
  const res = await fetch(base + pathname, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'X-Grown-Up-Token': token } : {}),
    },
    body: JSON.stringify(body),
  });
  const parsed = await res.json().catch(() => ({}));
  return { status: res.status, body: parsed };
}

// The token a correct PIN hands out for the Manage settings routes.
async function unlockPin(pin = PIN) {
  const res = await post('/api/settings/grown-up-pin/verify', { pin });
  assert.equal(res.status, 200, 'the PIN should unlock');
  return res.body.token;
}

// Sends one guarded Manage save, optionally with the unlock token.
async function callManageSave(testCase, token) {
  const headers = token ? { 'X-Grown-Up-Token': token } : {};
  if (testCase.multipart) {
    const form = new FormData();
    form.append('photo', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'tiny.png');
    return fetch(base + testCase.path, { method: testCase.method, headers, body: form });
  }
  if (testCase.body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(base + testCase.path, {
    method: testCase.method,
    headers,
    body: testCase.body !== undefined ? JSON.stringify(testCase.body) : undefined,
  });
}

const kidFromApi = async () => (await get('/api/chores')).people.find(person => person.id === 'kid1');
const toggle = () => post('/api/chores/toggle', { personId: 'kid1', choreId: 'c1', period: 'morning' });

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}\n     ${err.message}`);
  }
}

try {
  await waitForServer();

  await test('finishing a daily chore extends the streak and earns the 7-day badge', async () => {
    writeSeed({ dates: lastDays(6), streak: 6 });
    const res = await toggle();
    assert.equal(res.status, 200);
    assert.equal(res.body.celebrate, true);
    assert.equal(res.body.streak, 7);
    assert.equal(res.body.newBadge, 7);
    assert.equal(res.body.badgeCounts[7], 1);
    const kid = await kidFromApi();
    assert.deepEqual(kid.choreBadges, [7]);
    assert.equal(kid.choreBadgeCounts[7], 1);
    assert.equal(kid.currentStreak, 7, 'the board reads the live streak from the saved data');
    assert.equal(kid.celebrationDates.length, 7);
    assert.deepEqual(kid.choreStreak, { count: 7, last: today });
  });

  await test('the all-done card counts daily rows, not the chores behind them', async () => {
    // Two daily chores, one of them in two periods, plus a weekly one: the
    // chart shows three daily rows and the card has to name three.
    writeSeed({
      chores: [
        { id: 'c1', name: 'Make bed', reset: 'daily', done: false, stars: 1, periods: ['morning'], periodDone: {}, periodDoneAt: {} },
        { id: 'c2', name: 'Dishes', reset: 'daily', done: false, stars: 1, periods: ['afternoon', 'nightly'], periodDone: {}, periodDoneAt: {} },
        { id: 'c3', name: 'Vacuum', reset: 'weekly', done: false, stars: 1, periods: ['morning'], periodDone: {}, periodDoneAt: {} },
      ],
    });
    await post('/api/chores/toggle', { personId: 'kid1', choreId: 'c1', period: 'morning' });
    await post('/api/chores/toggle', { personId: 'kid1', choreId: 'c2', period: 'afternoon' });
    const last = await post('/api/chores/toggle', { personId: 'kid1', choreId: 'c2', period: 'nightly' });
    assert.equal(last.body.celebrate, true, 'finishing the daily rows earns the card');
    assert.equal(last.body.dailyTotal, 3, 'the weekly chore and the doubled period both count right');
  });

  await test('a 30-day run is owed both the 7 and the 30 badge, and announces the 30', async () => {
    writeSeed({ dates: lastDays(29), streak: 29 });
    const res = await toggle();
    assert.equal(res.body.streak, 30);
    assert.equal(res.body.newBadge, 30);
    assert.deepEqual((await kidFromApi()).choreBadges, [7, 30]);
  });

  await test('a new run earns a badge already held one more time', async () => {
    writeSeed({ dates: lastDays(6), streak: 6, badges: [7] });
    const res = await toggle();
    assert.equal(res.body.streak, 7);
    assert.equal(res.body.newBadge, 7);
    assert.equal(res.body.badgeCounts[7], 2, 'the held badge counts once, and this run adds one');
    const kid = await kidFromApi();
    assert.deepEqual(kid.choreBadges, [7]);
    assert.equal(kid.choreBadgeCounts[7], 2);
  });

  await test('a second 30-day run earns the 30-day badge again but not the 7-day badge', async () => {
    writeSeed({ dates: lastDays(29), streak: 29, badges: [7, 30], badgeCounts: { 7: 1, 30: 1 } });
    const res = await toggle();
    assert.equal(res.body.streak, 30);
    assert.equal(res.body.newBadge, 30);
    assert.equal(res.body.badgeCounts[7], 1, 'this run crossed 7 long ago');
    assert.equal(res.body.badgeCounts[30], 2);
    const kid = await kidFromApi();
    assert.equal(kid.choreBadgeCounts[7], 1);
    assert.equal(kid.choreBadgeCounts[30], 2);
  });

  await test('staying past a badge target does not add another earning', async () => {
    writeSeed({ dates: lastDays(30), streak: 30, badges: [7, 30], badgeCounts: { 7: 1, 30: 1 } });
    const res = await toggle();
    assert.equal(res.body.streak, 31);
    assert.equal(res.body.newBadge, null);
    assert.equal(res.body.badgeCounts[7], 1);
    assert.equal(res.body.badgeCounts[30], 1);
  });

  await test('crossing 100 days earns the 100 badge and one prestige', async () => {
    writeSeed({ dates: lastDays(99), streak: 99, badges: [7, 30] });
    const res = await toggle();
    assert.equal(res.body.streak, 100);
    assert.equal(res.body.newBadge, 100);
    assert.equal(res.body.prestige, 1);
    assert.equal(res.body.badgeCounts[7], 1, 'old held badges still count once');
    assert.equal(res.body.badgeCounts[30], 1);
    assert.equal(res.body.badgeCounts[100], 1);
    const kid = await kidFromApi();
    assert.deepEqual(kid.choreBadges, [7, 30, 100]);
    assert.deepEqual(kid.choreBadgeCounts, { 7: 1, 30: 1 });
    assert.equal(kid.chorePrestige, 1);
  });

  await test('every day past 100 does not add another prestige', async () => {
    writeSeed({ dates: lastDays(100), streak: 100, badges: [7, 30, 100], prestige: 1 });
    const res = await toggle();
    assert.equal(res.body.streak, 101);
    assert.equal(res.body.newBadge, null);
    assert.equal(res.body.prestige, 1);
  });

  await test('a missed day restarts the streak at one', async () => {
    writeSeed({ dates: [dayKey(-4), dayKey(-2)], streak: 2, badges: [7] });
    const res = await toggle();
    assert.equal(res.body.streak, 1);
    assert.equal(res.body.newBadge, null);
    assert.deepEqual((await kidFromApi()).choreBadges, [7]);
  });

  await test('a pause bridges the days away without breaking the streak', async () => {
    writeSeed({
      dates: [dayKey(-5), dayKey(-4), dayKey(-3)],
      streak: 3,
      pause: { start: dayKey(-2), end: dayKey(-1) },
    });
    const res = await toggle();
    assert.equal(res.body.celebrate, true);
    assert.equal(res.body.streak, 4);
  });

  await test('a paused today fires no card and records no celebration', async () => {
    writeSeed({ pause: { start: today, end: today } });
    const res = await toggle();
    assert.equal(res.body.celebrate, false);
    const kid = await kidFromApi();
    assert.equal(kid.celebrationDates, undefined);
    assert.equal(kid.choreStreak, undefined);
  });

  await test('a backwards pause is refused and the existing pause survives', async () => {
    writeSeed({ pause: { start: today, end: today } });
    const bad = await post('/api/settings/general', { chorePause: { start: today, end: dayKey(-1) } });
    assert.equal(bad.status, 400);
    const settings = await get('/api/settings/general');
    assert.deepEqual(settings.chorePause, { start: today, end: today });
  });

  await test('the redemption history keeps only the last 20 entries', async () => {
    const history = Array.from({ length: 20 }, (_, i) => ({
      id: `h${i}`, name: 'Extra screen time', emoji: '📱', stars: 1,
      at: new Date(Date.now() - (20 - i) * DAY_MS).toISOString(),
    }));
    writeSeed({ stars: 100, history });
    const res = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    assert.equal(res.status, 200);
    assert.equal(res.body.remainingStars, 95);
    assert.equal(res.body.rewardHistory.length, 20);
    assert.equal(res.body.rewardHistory[0].id, 'h1', 'oldest entry should be dropped');
    assert.equal(res.body.rewardHistory.at(-1).id, res.body.redeemed.id);
  });

  await test('undo returns the stars and drops only that history entry', async () => {
    writeSeed({
      stars: 10,
      history: [{ id: 'h-old', name: 'Ice cream trip', emoji: '🍦', stars: 2, at: '2025-01-01T12:00:00.000Z' }],
    });
    const redeemed = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    assert.equal(redeemed.body.remainingStars, 5);

    const undid = await post('/api/chores/redeem/undo', {
      personId: 'kid1',
      redemptionId: redeemed.body.redeemed.id,
    });
    assert.equal(undid.status, 200);
    assert.equal(undid.body.totalStars, 10);
    assert.deepEqual(undid.body.rewardHistory.map(entry => entry.id), ['h-old']);
  });

  await test('only the newest redemption can be undone', async () => {
    writeSeed({
      stars: 10,
      history: [{ id: 'h-old', name: 'Ice cream trip', emoji: '🍦', stars: 2, at: '2025-01-01T12:00:00.000Z' }],
    });
    const redeemed = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });

    const stale = await post('/api/chores/redeem/undo', { personId: 'kid1', redemptionId: 'h-old' });
    assert.equal(stale.status, 409);
    const unknown = await post('/api/chores/redeem/undo', { personId: 'kid1', redemptionId: 'nope' });
    assert.equal(unknown.status, 409);

    // The stars from the stale attempt are still spent.
    assert.equal((await kidFromApi()).totalStars, 5);
    const undid = await post('/api/chores/redeem/undo', {
      personId: 'kid1',
      redemptionId: redeemed.body.redeemed.id,
    });
    assert.equal(undid.status, 200);
    assert.equal(undid.body.totalStars, 10);
  });

  await test('the grown-up PIN can be set, and only a hash is stored', async () => {
    assert.equal((await get('/api/settings/grown-up-pin')).isSet, false);
    assert.equal((await post('/api/settings/grown-up-pin', { pin: '123' })).status, 400);

    const set = await post('/api/settings/grown-up-pin', { pin: PIN });
    assert.equal(set.status, 200);
    assert.equal((await get('/api/settings/grown-up-pin')).isSet, true);

    const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'grown-up-pin.json'), 'utf8'));
    assert.ok(stored.salt && stored.hash);
    assert.ok(!JSON.stringify(stored).includes(PIN), 'the PIN itself must not be stored or returned');
  });

  await test('changing or clearing the PIN takes the current one', async () => {
    const noCurrent = await post('/api/settings/grown-up-pin', { pin: '1357' });
    assert.equal(noCurrent.status, 403);
    const wrongCurrent = await post('/api/settings/grown-up-pin', { pin: '1357', currentPin: '0000' });
    assert.equal(wrongCurrent.status, 403);
    assert.equal(
      (await post('/api/settings/grown-up-pin/verify', { pin: PIN })).status,
      200,
      'a failed change must leave the old PIN working',
    );

    const changed = await post('/api/settings/grown-up-pin', { pin: '1357', currentPin: PIN });
    assert.equal(changed.status, 200);
    assert.equal((await post('/api/settings/grown-up-pin/verify', { pin: PIN })).status, 403);
    assert.equal((await post('/api/settings/grown-up-pin/verify', { pin: '1357' })).status, 200);

    assert.equal((await post('/api/settings/grown-up-pin', { pin: '' })).status, 403);
    const cleared = await post('/api/settings/grown-up-pin', { pin: '', currentPin: '1357' });
    assert.equal(cleared.status, 200);
    assert.equal((await get('/api/settings/grown-up-pin')).isSet, false);

    // Put it back for the rest of the suite.
    assert.equal((await post('/api/settings/grown-up-pin', { pin: PIN })).status, 200);
  });

  await test('a recovery code sets a new PIN when the old one is forgotten', async () => {
    const reset = await post('/api/settings/grown-up-pin', { pin: PIN, currentPin: PIN });
    assert.equal(reset.status, 200);
    const code = reset.body.recoveryCode;
    assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // The code is stored as a hash and the read route never hands it back.
    const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'grown-up-pin.json'), 'utf8'));
    assert.ok(stored.recovery && stored.recovery.hash, 'the recovery code should be stored as a hash');
    assert.ok(!JSON.stringify(stored).includes(code.replace('-', '')), 'the code itself must not be stored');
    assert.deepEqual(Object.keys(await get('/api/settings/grown-up-pin')), ['isSet']);

    const wrong = await post('/api/settings/grown-up-pin/recover', { code: 'AAAAAAAA', pin: '9753' });
    assert.equal(wrong.status, 403);
    assert.equal(
      (await post('/api/settings/grown-up-pin/verify', { pin: PIN })).status,
      200,
      'a wrong code must not change the PIN',
    );

    const recovered = await post('/api/settings/grown-up-pin/recover', { code, pin: '9753' });
    assert.equal(recovered.status, 200);
    assert.match(recovered.body.recoveryCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal((await post('/api/settings/grown-up-pin/verify', { pin: PIN })).status, 403);
    assert.equal((await post('/api/settings/grown-up-pin/verify', { pin: '9753' })).status, 200);

    // A code works once; the replacement code is the only one left.
    assert.equal((await post('/api/settings/grown-up-pin/recover', { code, pin: '1111' })).status, 403);
    assert.equal((await post('/api/settings/grown-up-pin/verify', { pin: '9753' })).status, 200);

    // Put the suite's PIN back for the tests that follow.
    assert.equal((await post('/api/settings/grown-up-pin', { pin: PIN, currentPin: '9753' })).status, 200);
  });

  await test('a damaged PIN file keeps the gate shut instead of opening it', async () => {
    const pinPath = path.join(dataDir, 'grown-up-pin.json');
    const good = fs.readFileSync(pinPath, 'utf8');
    fs.writeFileSync(pinPath, '{"hash":"deadbeef"'); // what a crash mid-write used to leave

    const first = await callManageSave({ method: 'POST', path: '/api/settings/general', body: {} });
    assert.equal(first.status, 503, 'a damaged PIN file must not open the Manage saves');
    // The first read sets the file aside; the gate must stay shut afterwards.
    const second = await callManageSave({ method: 'POST', path: '/api/settings/general', body: {} });
    assert.equal(second.status, 503, 'the gate must not turn itself off once the file is moved aside');
    assert.equal(
      (await post('/api/settings/grown-up-pin', { pin: '0000' })).status,
      503,
      'a kid must not be able to set a new PIN over a damaged one',
    );
    assert.equal(
      (await post('/api/settings/grown-up-pin/verify', { pin: PIN })).status,
      503,
      'the unlock must not run against a record it cannot read',
    );
    assert.equal((await get('/api/people')).people.length, 1, 'kid-facing routes keep working');
    assert.ok(
      fs.readdirSync(dataDir).some(name => name.startsWith('grown-up-pin.json.corrupt-')),
      'the damaged bytes are kept so they can be restored',
    );

    // Restoring the record puts the usual unlock check back.
    fs.writeFileSync(pinPath, good);
    assert.equal(
      (await callManageSave({ method: 'POST', path: '/api/settings/general', body: {} })).status,
      401,
    );
    assert.equal((await post('/api/settings/grown-up-pin/verify', { pin: PIN })).status, 200);
  });

  await test('a PIN from before recovery codes is saved one only when the parent writes it down', async () => {
    assert.equal((await post('/api/settings/grown-up-pin', { pin: PIN, currentPin: PIN })).status, 200);
    // Emulate a PIN stored before recovery codes existed.
    const pinFile = path.join(dataDir, 'grown-up-pin.json');
    const older = JSON.parse(fs.readFileSync(pinFile, 'utf8'));
    delete older.recovery;
    fs.writeFileSync(pinFile, JSON.stringify(older));

    // Every reload asks for the PIN again, and each correct unlock shows a
    // fresh code without storing it, so a reload never burns the only code.
    const first = await post('/api/settings/grown-up-pin/verify', { pin: PIN });
    assert.equal(first.status, 200);
    assert.match(first.body.recoveryCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal(JSON.parse(fs.readFileSync(pinFile, 'utf8')).recovery, undefined, 'unlocking must not store the code');

    const second = await post('/api/settings/grown-up-pin/verify', { pin: PIN });
    assert.equal(second.status, 200);
    const code = second.body.recoveryCode;
    assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.notEqual(code, first.body.recoveryCode, 'a reload gets a fresh code');
    assert.equal(JSON.parse(fs.readFileSync(pinFile, 'utf8')).recovery, undefined);

    // Saving takes the PIN too, and a malformed code is refused.
    assert.equal((await post('/api/settings/grown-up-pin/recovery', { pin: '0000', code })).status, 403);
    assert.equal((await post('/api/settings/grown-up-pin/recovery', { pin: PIN, code: 'SHORT' })).status, 400);
    assert.equal(JSON.parse(fs.readFileSync(pinFile, 'utf8')).recovery, undefined);

    assert.equal((await post('/api/settings/grown-up-pin/recovery', { pin: PIN, code })).status, 200);
    const stored = JSON.parse(fs.readFileSync(pinFile, 'utf8'));
    assert.ok(stored.recovery && stored.recovery.hash, 'the saved code should be stored as a hash');
    assert.ok(!JSON.stringify(stored).includes(code.replace('-', '')), 'the code itself must not be stored');

    // Once saved, the gate stops handing out codes.
    const again = await post('/api/settings/grown-up-pin/verify', { pin: PIN });
    assert.equal(again.status, 200);
    assert.equal(again.body.recoveryCode, undefined);

    // And the saved code really reopens the gate when the PIN is forgotten.
    assert.equal((await post('/api/settings/grown-up-pin/recover', { code, pin: '9753' })).status, 200);
    assert.equal((await post('/api/settings/grown-up-pin/verify', { pin: '9753' })).status, 200);

    // Put the suite's PIN back for the tests that follow.
    assert.equal((await post('/api/settings/grown-up-pin', { pin: PIN, currentPin: '9753' })).status, 200);
  });

  await test('five wrong tries lock the PIN until the lock runs out', async () => {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const res = await post('/api/chores/redeem/approve', {
        personId: 'kid1', requestId: 'nope', pin: '0000',
      });
      assert.equal(res.status, attempt < 5 ? 403 : 429, `attempt ${attempt}`);
    }
    assert.equal(
      (await post('/api/settings/grown-up-pin/verify', { pin: PIN })).status,
      429,
      'even the right PIN is refused while locked',
    );
    assert.equal(
      (await post('/api/settings/grown-up-pin/recover', { code: 'AAAAAAAA', pin: '9753' })).status,
      429,
      'recovery shares the lock, so it is no way around it',
    );

    // The lock is 250ms in this run instead of the five minutes in production.
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal((await post('/api/settings/grown-up-pin/verify', { pin: PIN })).status, 200);
  });

  await test("Manage settings take the unlock token, while a kid's own routes stay open", async () => {
    writeSeed({ stars: 20 });

    // Without an unlock these change nothing.
    const intruder = await post('/api/people/add', { name: 'Intruder', type: 'child', color: '#000000' });
    assert.equal(intruder.status, 401);
    assert.ok(!(await get('/api/people')).people.some(p => p.name === 'Intruder'));
    const settings = await get('/api/settings/general');
    assert.equal((await post('/api/settings/general', { countdownHideAfterDays: 9 })).status, 401);
    assert.equal((await get('/api/settings/general')).countdownHideAfterDays, settings.countdownHideAfterDays);
    assert.equal((await post('/api/chores/add', {
      personId: 'kid1', name: 'Secret', emoji: '🕵️', reset: 'daily', periods: ['morning'],
    })).status, 401);

    // A kid's own actions need no unlock.
    assert.equal((await toggle()).status, 200);

    // The token a correct PIN hands out opens all of them.
    const token = await unlockPin();
    assert.equal((await post('/api/settings/general', { countdownHideAfterDays: 9 }, token)).status, 200);
    assert.equal((await get('/api/settings/general')).countdownHideAfterDays, 9);
    assert.equal((await post('/api/chores/add', {
      personId: 'kid1', name: 'Secret', emoji: '🕵️', reset: 'daily', periods: ['morning'],
    }, token)).status, 200);
    assert.equal((await post('/api/people/add', { name: 'Guest', type: 'child', color: '#123456' }, token)).status, 200);

    // Changing the PIN drops the old unlock.
    assert.equal((await post('/api/settings/grown-up-pin', { pin: '9753', currentPin: PIN })).status, 200);
    assert.equal((await post('/api/settings/general', { countdownHideAfterDays: 3 }, token)).status, 401);
    assert.equal((await post('/api/settings/grown-up-pin', { pin: PIN, currentPin: '9753' })).status, 200);
  });

  await test('weather, screensaver, calendar and recipe saves take the unlock too', async () => {
    const weather = { lat: 40.7, lon: -74, label: 'New York' };
    const calendar = { name: 'School', url: 'https://example.com/a.ics' };
    const spoonacular = { apiKey: 'abc' };
    const mealie = { url: 'https://mealie.example', apiToken: 'xyz' };

    assert.equal((await post('/api/settings/weather-location', weather)).status, 401);
    assert.equal((await post('/api/photos/settings', { inactivityMinutes: 5 })).status, 401);
    assert.equal((await post('/api/calendars', calendar)).status, 401);
    assert.equal((await post('/api/ics-feeds', { name: 'Team', url: 'https://example.com/b.ics' })).status, 401);
    assert.equal((await post('/api/google-oauth-config', { clientId: 'a', clientSecret: 'b', redirectUri: 'https://x' })).status, 401);
    assert.equal((await post('/api/google-events/calendars', { accountId: 'a', calendars: [] })).status, 401);
    assert.equal((await post('/api/spoonacular/settings', spoonacular)).status, 401);
    assert.equal((await post('/api/mealie/settings', mealie)).status, 401);

    // Refreshing is a read, not a save, so it stays open.
    assert.equal((await post('/api/calendars/refresh', {})).status, 200);
    assert.equal((await post('/api/ics-feeds/refresh', {})).status, 200);

    const token = await unlockPin();
    assert.equal((await post('/api/settings/weather-location', weather, token)).status, 200);
    assert.equal((await post('/api/photos/settings', { inactivityMinutes: 5 }, token)).status, 200);
    assert.equal((await post('/api/calendars', calendar, token)).status, 200);
    assert.equal((await post('/api/spoonacular/settings', spoonacular, token)).status, 200);
    assert.equal((await post('/api/mealie/settings', mealie, token)).status, 200);
  });

  await test('screensaver photo upload, delete and add-from-URL take the unlock', async () => {
    const tinyPng = new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' });
    async function upload(token) {
      const form = new FormData();
      form.append('photo', tinyPng, 'tiny.png');
      const res = await fetch(`${base}/api/photos/upload`, {
        method: 'POST',
        headers: token ? { 'X-Grown-Up-Token': token } : {},
        body: form,
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    }

    assert.equal((await upload()).status, 401);
    assert.equal((await fetch(`${base}/api/photos/fetch-url?url=https%3A%2F%2Fexample.com%2Fa.png`)).status, 401);
    assert.equal((await fetch(`${base}/api/photos/photo_none.png`, { method: 'DELETE' })).status, 401);

    const token = await unlockPin();
    const uploaded = await upload(token);
    assert.equal(uploaded.status, 200);
    const removed = await fetch(`${base}/api/photos/${encodeURIComponent(uploaded.body.filename)}`, {
      method: 'DELETE',
      headers: { 'X-Grown-Up-Token': token },
    });
    assert.equal(removed.status, 200);
  });

  await test('person photo upload refuses a non-image and a file over 8 MB', async () => {
    const token = await unlockPin();
    async function upload(buffer, filename) {
      const form = new FormData();
      form.append('photo', new Blob([buffer]), filename);
      const res = await fetch(`${base}/api/people/kid1/photo`, {
        method: 'POST',
        headers: { 'X-Grown-Up-Token': token },
        body: form,
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    }

    const notAnImage = await upload(Buffer.from('not an image'), 'notes.txt');
    assert.equal(notAnImage.status, 400);
    assert.equal(notAnImage.body.error, 'Unsupported file type');

    const tooBig = await upload(Buffer.alloc(9 * 1024 * 1024), 'big.png');
    assert.equal(tooBig.status, 400);
    assert.equal(tooBig.body.error, 'File too large');

    // The stored file keeps its own extension, so a JPEG comes back as one.
    const tinyJpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
    assert.equal((await upload(tinyJpeg, 'portrait.jpg')).status, 200);
    const served = await fetch(`${base}/api/people/kid1/photo`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/jpeg');
  });

  await test('deleting a .jpg person photo removes the stored file', async () => {
    const token = await unlockPin();
    const form = new FormData();
    form.append('photo', new Blob([Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex')]), 'portrait.jpg');
    const uploaded = await fetch(`${base}/api/people/kid1/photo`, {
      method: 'POST',
      headers: { 'X-Grown-Up-Token': token },
      body: form,
    });
    assert.equal(uploaded.status, 200);
    const photoFile = path.join(dataDir, 'people-photos', 'kid1.jpg');
    assert.ok(fs.existsSync(photoFile), 'expected kid1.jpg on disk after the upload');

    const removed = await fetch(`${base}/api/people/kid1/photo`, {
      method: 'DELETE',
      headers: { 'X-Grown-Up-Token': token },
    });
    assert.equal(removed.status, 200);
    assert.equal(fs.existsSync(photoFile), false, 'expected kid1.jpg to be gone');
    assert.equal((await fetch(`${base}/api/people/kid1/photo`)).status, 404);
  });

  await test('every guarded Manage route refuses a save without the unlock', async () => {
    writeSeed({ stars: 5 });

    // A new guarded route without a case here fails the suite.
    for (const [method, pattern] of GROWN_UP_ROUTES) {
      assert.ok(
        MANAGE_SAVES.some(testCase => testCase.method === method && pattern.test(testCase.path)),
        `no test case covers ${method} ${pattern}`,
      );
    }
    for (const testCase of MANAGE_SAVES) {
      const res = await callManageSave(testCase);
      assert.equal(res.status, 401, `${testCase.method} ${testCase.path} should need the unlock`);
    }

    // Every refusal happened before the handler, so nothing changed.
    assert.equal((await get('/api/people')).people.length, 1);
    const kid = await kidFromApi();
    assert.equal(kid.chores.length, 1);
    assert.equal(kid.rewards.length, 1);
    assert.equal(kid.totalStars, 5);
  });

  await test('the Manage saves the suite used to skip accept the unlock', async () => {
    writeSeed({ stars: 5 });
    const token = await unlockPin();
    const tokenDelete = pathname => fetch(base + pathname, {
      method: 'DELETE',
      headers: { 'X-Grown-Up-Token': token },
    });

    assert.equal((await post('/api/people/update', { id: 'kid1', name: 'Kid 1' }, token)).status, 200);
    assert.equal((await callManageSave({ method: 'POST', path: '/api/people/kid1/photo', multipart: true }, token)).status, 200);
    assert.equal((await tokenDelete('/api/people/kid1/photo')).status, 200);

    assert.equal((await post('/api/chores/edit', { personId: 'kid1', choreId: 'c1', name: 'Make bed' }, token)).status, 200);
    assert.equal((await post('/api/chores/reorder', { personId: 'kid1', choreIds: ['c1'] }, token)).status, 200);
    assert.equal((await post('/api/chores/set-person-hidden', { personId: 'kid1', hidden: false }, token)).status, 200);
    assert.equal((await post('/api/chores/set-stars', { personId: 'kid1', choreId: 'c1', stars: 1 }, token)).status, 200);
    assert.equal((await post('/api/chores/set-reward', { personId: 'kid1', rewardName: 'Ice cream trip', rewardStars: 20 }, token)).status, 200);
    assert.equal((await post('/api/chores/adjust-stars', { personId: 'kid1', amount: 0 }, token)).status, 200);
    assert.equal((await post('/api/chores/randomize', {}, token)).status, 200);

    const newReward = await post('/api/chores/rewards/add', { personId: 'kid1', name: 'Treat', starsRequired: 2, emoji: '🍬' }, token);
    assert.equal(newReward.status, 200);
    const rewardId = newReward.body.reward.id;
    assert.equal((await post('/api/chores/rewards/emoji', { personId: 'kid1', rewardId, emoji: '🧁' }, token)).status, 200);
    assert.equal((await post('/api/chores/rewards/needs-approval', { personId: 'kid1', rewardId, needsApproval: true }, token)).status, 200);
    assert.equal((await tokenDelete(`/api/chores/rewards/kid1/${rewardId}`)).status, 200);

    const grab = await post('/api/chores/up-for-grabs/add', { name: 'Wash car', emoji: '🚗', stars: 2, reset: 'weekly' }, token);
    assert.equal(grab.status, 200);
    const grabId = grab.body.chore.id;
    assert.equal((await post('/api/chores/up-for-grabs/edit', { choreId: grabId, name: 'Wash the car' }, token)).status, 200);
    assert.equal((await post('/api/chores/up-for-grabs/set-stars', { choreId: grabId, stars: 3 }, token)).status, 200);
    assert.equal((await post('/api/chores/up-for-grabs/reorder', { choreIds: [grabId] }, token)).status, 200);
    assert.equal((await post('/api/chores/up-for-grabs/reset', {}, token)).status, 200);
    assert.equal((await tokenDelete(`/api/chores/up-for-grabs/${grabId}`)).status, 200);

    const feed = await post('/api/ics-feeds', { name: 'Team', url: 'https://example.com/team.ics' }, token);
    assert.equal(feed.status, 200);
    assert.equal((await post(`/api/ics-feeds/${feed.body.feed.id}`, { name: 'Team calendar' }, token)).status, 200);
    assert.equal((await tokenDelete(`/api/ics-feeds/${feed.body.feed.id}`)).status, 200);

    const calendar = await post('/api/calendars', { name: 'School', url: 'https://example.com/a.ics' }, token);
    assert.equal(calendar.status, 200);
    assert.equal((await post(`/api/calendars/${calendar.body.source.id}`, { name: 'School year' }, token)).status, 200);
    assert.equal((await tokenDelete(`/api/calendars/${calendar.body.source.id}`)).status, 200);

    assert.equal((await post('/api/google-oauth-config', { clientId: 'a', clientSecret: 'b', redirectUri: 'https://example.com/cb' }, token)).status, 200);
    assert.equal((await tokenDelete('/api/auth/google/accounts/none')).status, 200);

    // Last, because it removes seeded data the checks above use.
    assert.equal((await tokenDelete('/api/chores/kid1/c1')).status, 200);
  });

  await test('meals come back in slot order and keep their slot on a plain save', async () => {
    const date = '2030-01-07';
    fs.writeFileSync(path.join(dataDir, 'meals.json'), JSON.stringify({
      days: {
        [date]: {
          meals: ['Tacos', 'Cereal', 'Sandwich'],
          mealSlots: { Tacos: 'dinner', Cereal: 'breakfast' },
          mealData: {},
        },
      },
    }));

    const read = await get(`/api/meals?start=${date}&end=${date}`);
    assert.deepEqual(read.days[date].meals, ['Cereal', 'Tacos', 'Sandwich'], 'breakfast first, unplaced last');
    assert.deepEqual(read.days[date].mealSlots, { Cereal: 'breakfast', Tacos: 'dinner' }, 'a legacy day still reports its slots');

    // A save that only knows names (the Manage editor) leaves the slots alone,
    // and a new meal with no slot joins the unplaced end.
    assert.equal((await post('/api/meals/update', { date, meals: ['Cereal', 'Tacos', 'Sandwich', 'Soup'] })).status, 200);
    const kept = await get(`/api/meals?start=${date}&end=${date}`);
    assert.deepEqual(kept.days[date].mealSlots, { Cereal: 'breakfast', Tacos: 'dinner' });
    assert.deepEqual(kept.days[date].meals, ['Cereal', 'Tacos', 'Sandwich', 'Soup']);

    // Slots that move are re-read in the new order, and a meal taken off the
    // day takes its slot with it.
    assert.equal((await post('/api/meals/update', {
      date,
      meals: ['Sandwich', 'Cereal', 'Tacos'],
      mealSlots: { Cereal: 'lunch', Tacos: 'dinner', Sandwich: 'snack' },
    })).status, 200);
    const moved = await get(`/api/meals?start=${date}&end=${date}`);
    assert.deepEqual(moved.days[date].meals, ['Cereal', 'Tacos', 'Sandwich']);
    assert.deepEqual(moved.days[date].mealSlots, { Cereal: 'lunch', Tacos: 'dinner', Sandwich: 'snack' });

    // Only real slots are stored.
    assert.equal((await post('/api/meals/update', { date, meals: ['Cereal'], mealSlots: { Cereal: 'brunch' } })).status, 200);
    const ignored = await get(`/api/meals?start=${date}&end=${date}`);
    assert.deepEqual(ignored.days[date].mealSlots, {});
  });

  await test('a Google event brings its own colour, else keeps the calendar\'s', async () => {
    const { paletteFromColors, eventColor } = googleEventColors;
    const palette = paletteFromColors({
      event: {
        '9': { background: '#5484ed', foreground: '#1d1d1d' },
        '11': { background: '#d50000', foreground: '#ffffff' },
      },
    });

    assert.equal(eventColor({ colorId: '9' }, palette, '#7986cb'), '#5484ed');
    assert.equal(eventColor({ colorId: 11 }, palette, '#7986cb'), '#d50000', 'ids can arrive as numbers');
    assert.equal(eventColor({}, palette, '#7986cb'), '#7986cb', 'no override means the calendar colour');
    assert.equal(eventColor({ colorId: '42' }, palette, '#7986cb'), '#7986cb', 'an unknown id falls back');
    assert.equal(eventColor({ colorId: '9' }, null, '#7986cb'), '#7986cb', 'no palette at all falls back');
  });

  await test('randomize evens out star totals with each kid\'s fixed chores counted', async () => {
    const chore = (id, name, stars, randomPool = false) => ({
      id, name, emoji: '🛏️', reset: 'daily', done: false, doneAt: null,
      stars, periods: ['morning'], periodDone: {}, periodDoneAt: {}, randomPool,
    });
    fs.writeFileSync(path.join(dataDir, 'people.json'), JSON.stringify({
      people: [
        { id: 'kid1', name: 'Kid 1', color: '#db2777', type: 'child' },
        { id: 'kid2', name: 'Kid 2', color: '#2563eb', type: 'child' },
        { id: 'kid3', name: 'Kid 3', color: '#16a34a', type: 'child' },
      ],
    }));
    // Fixed chores are worth 1, 2 and 4 stars; the pool is five 1-star jobs, so
    // an even day is 4 stars each: kid 1 takes three of the pool, kid 2 two and
    // kid 3 none. The pool names match no chore kind, so a same-kind clash can
    // never override the star order, and stars or chore count decide every
    // placement — the random tie-break only ever sees two identical seats. That
    // keeps this run the same every time; the 30-run test below is where the
    // kind rules and the clash fallback get exercised.
    fs.writeFileSync(path.join(dataDir, 'chores.json'), JSON.stringify({
      people: [
        { id: 'kid1', totalStars: 0, chores: [chore('k1a', 'Make bed', 1)] },
        { id: 'kid2', totalStars: 0, chores: [chore('k2a', 'Brush teeth', 2)] },
        { id: 'kid3', totalStars: 0, chores: [
          chore('k3a', 'Practice violin', 4),
          chore('p1', 'Water plants', 1, true),
          chore('p2', 'Feed the cat', 1, true),
          chore('p3', 'Dust shelves', 1, true),
          chore('p4', 'Sort the mail', 1, true),
          chore('p5', 'Water the garden', 1, true),
        ] },
      ],
      upForGrabs: [],
    }));

    const token = await unlockPin();
    assert.equal((await post('/api/chores/randomize', {}, token)).status, 200);

    const people = (await get('/api/chores')).people;
    const stars = people.map(p => (p.chores || []).reduce((sum, c) => sum + (Number(c.stars) || 1), 0));
    assert.deepEqual(stars, [4, 4, 4], JSON.stringify(people.map(p => ({ id: p.id, chores: p.chores.map(c => [c.name, c.stars]) }))));
    // Fixed chores stay with their own kid; only the pool moved.
    const names = people.map(p => (p.chores || []).map(c => c.name));
    assert.ok(names[0].includes('Make bed'));
    assert.ok(names[1].includes('Brush teeth'));
    assert.ok(names[2].includes('Practice violin'));
    // The kid with the fewest fixed stars carries most of the pool.
    const dealt = ['Water plants', 'Feed the cat', 'Dust shelves', 'Sort the mail', 'Water the garden'];
    assert.deepEqual(names.map(list => list.filter(n => dealt.includes(n)).length), [3, 2, 0]);
  });

  await test('randomize still evens the totals when a clash blocks the one-job repair', async () => {
    const chore = (id, name, stars, randomPool = false) => ({
      id, name, emoji: '🛏️', reset: 'daily', done: false, doneAt: null,
      stars, periods: ['morning'], periodDone: {}, periodDoneAt: {}, randomPool,
    });
    // Fixed chores worth 2, 3 and 4 stars and three 1-star pool jobs of two
    // kinds, so the only even day is 4 stars each: kid 1 takes two pool jobs of
    // different kinds and kid 3 takes none. Some pool orders leave the kid who
    // is behind holding a table job, so the extra table job cannot move down
    // in one step and the repair has to go through a level move first.
    const seed = () => fs.writeFileSync(path.join(dataDir, 'chores.json'), JSON.stringify({
      people: [
        { id: 'kid1', totalStars: 0, chores: [chore('k1a', 'Make bed', 2)] },
        { id: 'kid2', totalStars: 0, chores: [chore('k2a', 'Brush teeth', 3)] },
        { id: 'kid3', totalStars: 0, chores: [
          chore('k3a', 'Practice violin', 4),
          chore('p1', 'Set the table', 1, true),
          chore('p2', 'Clean table', 1, true),
          chore('p3', 'Sweep floor', 1, true),
        ] },
      ],
      upForGrabs: [],
    }));
    fs.writeFileSync(path.join(dataDir, 'people.json'), JSON.stringify({
      people: [
        { id: 'kid1', name: 'Kid 1', color: '#db2777', type: 'child' },
        { id: 'kid2', name: 'Kid 2', color: '#2563eb', type: 'child' },
        { id: 'kid3', name: 'Kid 3', color: '#16a34a', type: 'child' },
      ],
    }));

    const token = await unlockPin();
    for (let run = 0; run < 25; run++) {
      seed();
      assert.equal((await post('/api/chores/randomize', {}, token)).status, 200);
      const people = (await get('/api/chores')).people;
      const stars = people.map(p => (p.chores || []).reduce((sum, c) => sum + (Number(c.stars) || 1), 0));
      const spread = Math.max(...stars) - Math.min(...stars);
      const detail = JSON.stringify(people.map(p => ({ id: p.id, chores: p.chores.map(c => [c.name, c.stars]) })));
      assert.ok(spread <= 1, `run ${run}: star totals ${stars.join('/')} are more than one star apart: ${detail}`);
      // Rebalancing moves jobs around, so it must not lose or clone one.
      const all = people.flatMap(p => p.chores || []);
      assert.deepEqual(['p1', 'p2', 'p3'].map(id => all.filter(c => c.id === id).length), [1, 1, 1],
        `run ${run}: a pool chore was dropped or duplicated: ${detail}`);
      assert.equal(all.length, 6, `run ${run}: expected the 3 fixed and 3 pool chores: ${detail}`);
      // 2, 3 and 4 fixed stars plus three one-star jobs can always reach 4/4/4
      // without a clash, so the last-resort pass must not fire here: the two
      // table jobs never land on the same kid.
      const tableHolders = people.filter(p => (p.chores || []).some(c => c.id === 'p1' || c.id === 'p2'));
      assert.equal(tableHolders.length, 2, `run ${run}: a duplicate table job appeared: ${detail}`);
    }
  });

  await test('randomize allows a duplicate kind only as a last resort for eight jobs a day', async () => {
    const chore = (id, name, randomPool = false) => ({
      id, name, emoji: '🧹', reset: 'daily', done: false, doneAt: null,
      stars: 1, periods: ['morning'], periodDone: {}, periodDoneAt: {}, randomPool,
    });
    fs.writeFileSync(path.join(dataDir, 'people.json'), JSON.stringify({
      people: [
        { id: 'kid1', name: 'Kid 1', color: '#db2777', type: 'child' },
        { id: 'kid2', name: 'Kid 2', color: '#2563eb', type: 'child' },
        { id: 'kid3', name: 'Kid 3', color: '#16a34a', type: 'child' },
      ],
    }));
    // Four morning jobs of each of the six kinds the app knows: 24 one-star
    // jobs, so an even day is eight each. Six kinds can only fill six
    // clash-free morning slots a kid, so every even day here needs two
    // duplicate kinds and only the last-resort pass can reach it.
    const names = [
      ['Set the table', 'Clean table', 'Wipe table', 'Clear the table'],
      ['Sweep floor', 'Mop floor', 'Vacuum floor', 'Scrub floor'],
      ['Wash dishes', 'Dry dishes', 'Load dishwasher', 'Empty dishwasher'],
      ['Fold laundry', 'Hang laundry', 'Sort laundry', 'Iron laundry'],
      ['Take out trash', 'Sort rubbish', 'Empty the bins', 'Wash the bin'],
      ['Wipe counter', 'Spray counter', 'Clear counter', 'Scrub counter'],
    ];
    const pool = names.flat().map((name, i) => chore(`p${i + 1}`, name, true));
    const kindOf = new Map(pool.map((c, i) => [c.id, Math.floor(i / 4)]));
    const seed = () => fs.writeFileSync(path.join(dataDir, 'chores.json'), JSON.stringify({
      people: [
        { id: 'kid1', totalStars: 0, chores: pool.map(c => ({ ...c })) },
        { id: 'kid2', totalStars: 0, chores: [] },
        { id: 'kid3', totalStars: 0, chores: [] },
      ],
      upForGrabs: [],
    }));

    const token = await unlockPin();
    for (let run = 0; run < 30; run++) {
      seed();
      assert.equal((await post('/api/chores/randomize', {}, token)).status, 200);
      const people = (await get('/api/chores')).people;
      const counts = people.map(p => (p.chores || []).length);
      const detail = JSON.stringify(people.map(p => ({ id: p.id, chores: p.chores.map(c => c.name) })));
      assert.deepEqual(counts, [8, 8, 8], `run ${run}: 24 jobs over three kids is 8 each, got ${counts.join('/')}: ${detail}`);

      const all = people.flatMap(p => p.chores || []);
      assert.deepEqual(pool.map(c => all.filter(job => job.id === c.id).length), pool.map(() => 1),
        `run ${run}: a pool chore was dropped or duplicated: ${detail}`);

      // Eight jobs over six kinds has to repeat a kind on every kid, so a day
      // that is now even proves the duplicate was allowed for a reason.
      for (const person of people) {
        const perKind = new Map();
        for (const job of person.chores || []) {
          const kind = kindOf.get(job.id);
          perKind.set(kind, (perKind.get(kind) || 0) + 1);
        }
        assert.ok([...perKind.values()].some(n => n > 1), `run ${run}: ${person.id} has no duplicate kind: ${detail}`);
      }
    }
  });

  await test('randomize spreads same-kind chores so table and floor jobs do not pile up', async () => {
    const chore = (id, name, randomPool = false, stars = 1) => ({
      id, name, emoji: '🧹', reset: 'daily', done: false, doneAt: null,
      stars, periods: ['morning'], periodDone: {}, periodDoneAt: {}, randomPool,
    });
    fs.writeFileSync(path.join(dataDir, 'people.json'), JSON.stringify({
      people: [
        { id: 'kid1', name: 'Kid 1', color: '#db2777', type: 'child' },
        { id: 'kid2', name: 'Kid 2', color: '#2563eb', type: 'child' },
        { id: 'kid3', name: 'Kid 3', color: '#16a34a', type: 'child' },
      ],
    }));
    fs.writeFileSync(path.join(dataDir, 'chores.json'), JSON.stringify({
      people: [
        { id: 'kid1', totalStars: 0, chores: [chore('k1a', 'Set the table')] },
        { id: 'kid2', totalStars: 0, chores: [chore('k2a', 'Brush teeth')] },
        { id: 'kid3', totalStars: 0, chores: [chore('k3a', 'Make bed')] },
      ],
      upForGrabs: [],
    }));
    // Put the pool on kid 1 so the route has something to collect.
    const seeded = JSON.parse(fs.readFileSync(path.join(dataDir, 'chores.json'), 'utf8'));
    seeded.people[0].chores.push(
      chore('p1', 'Clean table', true),
      chore('p2', 'Wipe table', true),
      chore('p3', 'Sweep floor', true),
      chore('p4', 'Mop floor', true),
    );
    fs.writeFileSync(path.join(dataDir, 'chores.json'), JSON.stringify(seeded));

    const token = await unlockPin();
    assert.equal((await post('/api/chores/randomize', {}, token)).status, 200);

    const people = (await get('/api/chores')).people;
    const detail = JSON.stringify(people.map(p => ({ id: p.id, chores: (p.chores || []).map(c => c.name) })));
    const holders = name => people.filter(p => (p.chores || []).some(c => c.name === name)).map(p => p.id);
    const tables = [...holders('Clean table'), ...holders('Wipe table')];
    const floors = [...holders('Sweep floor'), ...holders('Mop floor')];

    assert.equal(tables.length, 2, detail);
    assert.notEqual(tables[0], tables[1], `both table jobs went to one kid: ${detail}`);
    assert.ok(!tables.includes('kid1'), `kid 1 already sets the table every morning: ${detail}`);
    assert.equal(floors.length, 2, detail);
    assert.notEqual(floors[0], floors[1], `both floor jobs went to one kid: ${detail}`);
    // Nothing is dropped: three fixed chores plus the four dealt out.
    assert.equal(people.reduce((sum, p) => sum + (p.chores || []).length, 0), 7, detail);

    // Uneven fixed stars, so star balancing alone would keep feeding the kid who
    // is behind: kid 1 has none, kid 2 has four. Without the kind rule both
    // table jobs land on kid 1.
    fs.writeFileSync(path.join(dataDir, 'people.json'), JSON.stringify({
      people: [
        { id: 'kid1', name: 'Kid 1', color: '#db2777', type: 'child' },
        { id: 'kid2', name: 'Kid 2', color: '#2563eb', type: 'child' },
      ],
    }));
    fs.writeFileSync(path.join(dataDir, 'chores.json'), JSON.stringify({
      people: [
        { id: 'kid1', totalStars: 0, chores: [chore('p5', 'Clean table', true)] },
        { id: 'kid2', totalStars: 0, chores: [
          chore('k2a', 'Practice violin', false, 4),
          chore('p6', 'Wipe table', true),
        ] },
      ],
      upForGrabs: [],
    }));

    assert.equal((await post('/api/chores/randomize', {}, token)).status, 200);

    const split = (await get('/api/chores')).people;
    const tableJobs = split.map(p => (p.chores || []).filter(c => ['Clean table', 'Wipe table'].includes(c.name)).length);
    assert.deepEqual(tableJobs, [1, 1], JSON.stringify(split.map(p => ({ id: p.id, chores: p.chores.map(c => c.name) }))));
  });

  await test('randomize keeps the star totals even while spreading same-kind chores', async () => {
    const chore = (id, name, randomPool = false, periods = ['morning']) => ({
      id, name, emoji: '🧹', reset: 'daily', done: false, doneAt: null,
      stars: 1, periods, periodDone: {}, periodDoneAt: {}, randomPool,
    });
    fs.writeFileSync(path.join(dataDir, 'people.json'), JSON.stringify({
      people: ['kid1', 'kid2', 'kid3', 'kid4'].map(id => ({ id, name: id, color: '#db2777', type: 'child' })),
    }));
    // Four table jobs but only three kids free for them (kid 4 already sets the
    // table), so one kid has to take two and the clash can never cost a star.
    const fixed = {
      kid1: [chore('k1a', 'Make bed'), chore('k1b', 'Brush teeth', false, ['morning', 'nightly']), chore('k1c', 'Practice piano', false, ['afternoon'])],
      kid2: [chore('k2a', 'Make bed'), chore('k2b', 'Brush teeth', false, ['morning', 'nightly']), chore('k2c', 'Pick up toys', false, ['nightly'])],
      kid3: [chore('k3a', 'Make bed'), chore('k3b', 'Brush teeth', false, ['morning', 'nightly']), chore('k3c', 'Clean changing table', false, ['nightly'])],
      kid4: [chore('k4a', 'Make bed'), chore('k4b', 'Brush teeth', false, ['morning', 'nightly']), chore('k4c', 'Set the table')],
    };
    const pool = [
      chore('q1', 'Set the Table', true), chore('q2', 'Clean Table', true),
      chore('q3', 'Wipe Table', true), chore('q4', 'Clean Kitchen Table', true),
      chore('q5', 'Sweep floor', true), chore('q6', 'Mop floor', true),
      chore('q7', 'Vacuum hallway', true), chore('q8', 'Laundry', true, ['afternoon']),
      chore('q9', 'Dishes', true, ['afternoon']), chore('q10', 'Take out trash', true, ['nightly']),
      chore('q11', 'Clean Bathroom Floors', true, ['nightly']), chore('q12', 'Vacuum stairs', true, ['nightly']),
    ];
    fs.writeFileSync(path.join(dataDir, 'chores.json'), JSON.stringify({
      people: Object.entries(fixed).map(([id, chores]) => ({
        id, totalStars: 0, chores: id === 'kid1' ? [...chores, ...pool] : chores,
      })),
      upForGrabs: [],
    }));

    const token = await unlockPin();
    // 24 one-star chores over four kids: six each is reachable every week, so a
    // same-kind clash must never leave one kid two stars off.
    for (let run = 0; run < 30; run++) {
      assert.equal((await post('/api/chores/randomize', {}, token)).status, 200);
      const people = (await get('/api/chores')).people;
      const stars = people.map(p => (p.chores || []).reduce((sum, c) => sum + (Number(c.stars) || 1), 0));
      const spread = Math.max(...stars) - Math.min(...stars);
      assert.ok(spread <= 1, `run ${run}: star totals ${stars.join('/')} are not even`);
    }
  });

  await test('a reward that needs a grown-up holds the stars and waits', async () => {
    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const res = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    assert.equal(res.status, 200);
    assert.ok(res.body.pending, 'expected a pending request instead of a redemption');
    assert.equal(res.body.pending.stars, 15);
    assert.equal(res.body.remainingStars, 5);

    const kid = await kidFromApi();
    assert.equal(kid.totalStars, 5, 'the stars should be held');
    assert.deepEqual(kid.rewardHistory, [], 'nothing is redeemed until a grown-up says yes');
    assert.equal(kid.pendingRedemptions.length, 1);
    assert.equal(kid.pendingRedemptions[0].name, 'Ice cream trip');
  });

  await test('a reward without the flag still redeems straight away', async () => {
    writeSeed({ stars: 10 });
    const res = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    assert.equal(res.body.pending, undefined);
    assert.equal(res.body.remainingStars, 5);
    assert.equal((await kidFromApi()).rewardHistory.length, 1);
  });

  await test('answering a request takes the grown-up PIN', async () => {
    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const asked = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    const requestId = asked.body.pending.id;

    const missing = await post('/api/chores/redeem/approve', { personId: 'kid1', requestId });
    assert.equal(missing.status, 403);
    const wrong = await post('/api/chores/redeem/deny', { personId: 'kid1', requestId, pin: '0000' });
    assert.equal(wrong.status, 403);

    const kid = await kidFromApi();
    assert.equal(kid.pendingRedemptions.length, 1, 'the request should still be waiting');
    assert.equal(kid.totalStars, 5, 'no answer means neither a refund nor another charge');

    const answered = await post('/api/chores/redeem/approve', { personId: 'kid1', requestId, pin: PIN });
    assert.equal(answered.status, 200);
  });

  await test('approving a request records the treat without charging again', async () => {
    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const asked = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });

    const approved = await post('/api/chores/redeem/approve', {
      personId: 'kid1',
      requestId: asked.body.pending.id,
      pin: PIN,
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.totalStars, 5, 'approval must not charge a second time');
    assert.equal(approved.body.rewardHistory.length, 1);
    assert.equal(approved.body.rewardHistory[0].name, 'Ice cream trip');
    assert.deepEqual(approved.body.pendingRedemptions, []);

    const kid = await kidFromApi();
    assert.equal(kid.totalStars, 5);
    assert.deepEqual(kid.pendingRedemptions, []);
  });

  await test('undoing an approved redemption takes its approved note back', async () => {
    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const asked = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    const approved = await post('/api/chores/redeem/approve', {
      personId: 'kid1',
      requestId: asked.body.pending.id,
      pin: PIN,
    });
    assert.equal(approved.body.rewardNotices[0].status, 'approved');

    const undid = await post('/api/chores/redeem/undo', {
      personId: 'kid1',
      redemptionId: approved.body.rewardHistory[0].id,
    });
    assert.equal(undid.status, 200);
    assert.equal(undid.body.totalStars, 20, 'the stars come back');
    assert.deepEqual(undid.body.rewardHistory, []);
    assert.deepEqual(undid.body.rewardNotices, [], 'a taken-back treat must not still say approved');

    const kid = await kidFromApi();
    assert.deepEqual(kid.rewardHistory, []);
    assert.deepEqual(kid.rewardNotices, [], 'the board reads no approval after the undo');
  });

  await test('undoing an approval saved before notes carried a redemption clears its note', async () => {
    writeSeed({
      stars: 5,
      rewards: [ADULT_REWARD, { id: 'r2', name: 'Extra screen time', starsRequired: 5, emoji: '📱' }],
      history: [{
        id: 'rh-old', name: 'Ice cream trip', emoji: '🍦', stars: 15,
        at: '2025-01-01T12:00:00.000Z',
      }],
      notices: [
        {
          id: 'rn-screen', name: 'Extra screen time', emoji: '📱', stars: 5,
          status: 'approved', at: '2025-01-02T12:00:00.000Z',
        },
        {
          id: 'rn-old', name: 'Ice cream trip', emoji: '🍦', stars: 15,
          status: 'approved', at: '2025-01-01T12:00:01.000Z',
        },
      ],
    });

    const undid = await post('/api/chores/redeem/undo', {
      personId: 'kid1',
      redemptionId: 'rh-old',
    });
    assert.equal(undid.status, 200);
    assert.equal(undid.body.totalStars, 20, 'the stars come back');
    assert.deepEqual(
      undid.body.rewardNotices.map(notice => notice.id),
      ['rn-screen'],
      'only the undone treat loses its note',
    );
  });

  await test('undoing a plain redemption keeps an older approval note for the same treat', async () => {
    writeSeed({
      stars: 20,
      rewards: [{ id: 'r1', name: 'Ice cream trip', starsRequired: 15, emoji: '🍦' }],
      notices: [{
        id: 'rn-old', name: 'Ice cream trip', emoji: '🍦', stars: 15,
        status: 'approved', at: '2025-01-01T12:00:01.000Z',
      }],
    });

    const redeemed = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    assert.equal(redeemed.status, 200);
    assert.equal(redeemed.body.remainingStars, 5);

    const undid = await post('/api/chores/redeem/undo', {
      personId: 'kid1',
      redemptionId: redeemed.body.redeemed.id,
    });
    assert.equal(undid.status, 200);
    assert.equal(undid.body.totalStars, 20);
    assert.deepEqual(
      undid.body.rewardNotices.map(notice => notice.id),
      ['rn-old'],
      "an older note for the same treat is not this redemption's",
    );
  });

  await test('denying a request puts the held stars back', async () => {
    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const asked = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });

    const denied = await post('/api/chores/redeem/deny', {
      personId: 'kid1',
      requestId: asked.body.pending.id,
      pin: PIN,
    });
    assert.equal(denied.status, 200);
    assert.equal(denied.body.totalStars, 20);
    assert.deepEqual(denied.body.pendingRedemptions, []);

    const kid = await kidFromApi();
    assert.equal(kid.totalStars, 20);
    assert.deepEqual(kid.rewardHistory, []);
  });

  await test('a kid can cancel a waiting request and get the held stars back', async () => {
    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const asked = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    const requestId = asked.body.pending.id;
    assert.equal((await kidFromApi()).totalStars, 5, 'the request holds the stars');

    const cancelled = await post('/api/chores/redeem/cancel', { personId: 'kid1', requestId });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.totalStars, 20);
    assert.deepEqual(cancelled.body.pendingRedemptions, []);

    const kid = await kidFromApi();
    assert.equal(kid.totalStars, 20);
    assert.deepEqual(kid.rewardHistory, [], 'cancelling is not a redemption');

    // It is gone, so it can neither be cancelled nor answered a second time.
    assert.equal((await post('/api/chores/redeem/cancel', { personId: 'kid1', requestId })).status, 409);
    assert.equal((await post('/api/chores/redeem/deny', { personId: 'kid1', requestId, pin: PIN })).status, 409);
    assert.equal((await kidFromApi()).totalStars, 20, 'a stale cancel must not refund twice');
  });

  await test('answering a request leaves the kid a notice', async () => {
    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const asked = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    const approved = await post('/api/chores/redeem/approve', {
      personId: 'kid1', requestId: asked.body.pending.id, pin: PIN,
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.rewardNotices.length, 1);
    assert.equal(approved.body.rewardNotices[0].status, 'approved');
    assert.equal(approved.body.rewardNotices[0].name, 'Ice cream trip');
    assert.equal(approved.body.rewardNotices[0].stars, 15);
    assert.equal((await kidFromApi()).rewardNotices[0].status, 'approved');

    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const second = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    const denied = await post('/api/chores/redeem/deny', {
      personId: 'kid1', requestId: second.body.pending.id, pin: PIN,
    });
    assert.equal(denied.status, 200);
    assert.equal(denied.body.rewardNotices[0].status, 'denied');
    assert.equal((await kidFromApi()).totalStars, 20, 'the stars came back');

    const noticeId = denied.body.rewardNotices[0].id;
    const dismissed = await post('/api/chores/rewards/notice-dismiss', { personId: 'kid1', noticeId });
    assert.equal(dismissed.status, 200);
    assert.deepEqual(dismissed.body.rewardNotices, []);
    assert.deepEqual((await kidFromApi()).rewardNotices, []);
  });

  await test('a request nobody answers expires and gives the stars back', async () => {
    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const asked = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    assert.ok(asked.body.pending, 'expected a request');
    assert.equal((await kidFromApi()).totalStars, 5, 'the request holds the stars');
    assert.equal((await kidFromApi()).pendingRedemptions.length, 1, 'a fresh request still waits');

    // Five seconds is well past the one-second wait this run uses.
    const choresFile = path.join(dataDir, 'chores.json');
    const data = JSON.parse(fs.readFileSync(choresFile, 'utf8'));
    const kid = data.people.find(p => p.id === 'kid1');
    kid.pendingRedemptions[0].at = new Date(Date.now() - 5000).toISOString();
    fs.writeFileSync(choresFile, JSON.stringify(data));

    const expired = await kidFromApi();
    assert.deepEqual(expired.pendingRedemptions, [], 'the request is gone');
    assert.equal(expired.totalStars, 20, 'the held stars came back');
    assert.equal(expired.rewardNotices[0].status, 'expired');
    assert.equal(expired.rewardNotices[0].name, 'Ice cream trip');
  });

  // A grown-up answering an aged request must not approve it: the held stars go
  // back even when nobody opened the board after the deadline passed.
  await test('approving an aged request refuses and hands the stars back', async () => {
    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const asked = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    ageWaitingRequest(asked.body.pending.id);

    const approved = await post('/api/chores/redeem/approve', {
      personId: 'kid1', requestId: asked.body.pending.id, pin: PIN,
    });
    assert.equal(approved.status, 409, 'an aged request cannot be approved');
    assert.equal(approved.body.expired, true);

    const kid = await kidFromApi();
    assert.deepEqual(kid.pendingRedemptions, []);
    assert.equal(kid.totalStars, 20, 'the held stars came back once');
    assert.deepEqual(kid.rewardHistory, [], 'an aged request is not a treat');
    assert.equal(kid.rewardNotices[0].status, 'expired');
  });

  await test('denying an aged request refuses instead of refunding twice', async () => {
    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const asked = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    ageWaitingRequest(asked.body.pending.id);

    const denied = await post('/api/chores/redeem/deny', {
      personId: 'kid1', requestId: asked.body.pending.id, pin: PIN,
    });
    assert.equal(denied.status, 409, 'an aged request cannot be denied');
    assert.equal(denied.body.expired, true);

    const kid = await kidFromApi();
    assert.deepEqual(kid.pendingRedemptions, []);
    assert.equal(kid.totalStars, 20, 'the stars came back once, not twice');
    assert.equal(kid.rewardNotices.length, 1, 'one note for one expired request');
    assert.equal(kid.rewardNotices[0].status, 'expired');
  });

  await test('a request can only be answered once', async () => {
    writeSeed({ stars: 20, rewards: [ADULT_REWARD] });
    const asked = await post('/api/chores/redeem', { personId: 'kid1', rewardId: 'r1' });
    const requestId = asked.body.pending.id;

    assert.equal((await post('/api/chores/redeem/approve', { personId: 'kid1', requestId, pin: PIN })).status, 200);
    assert.equal((await post('/api/chores/redeem/approve', { personId: 'kid1', requestId, pin: PIN })).status, 409);
    assert.equal((await post('/api/chores/redeem/deny', { personId: 'kid1', requestId, pin: PIN })).status, 409);
    assert.equal((await kidFromApi()).totalStars, 5, 'a stale approve must not charge again');
  });

  await test('the grown-up flag can be set on a reward and cleared again', async () => {
    writeSeed({ stars: 0 });
    const token = await unlockPin();
    const on = await post('/api/chores/rewards/needs-approval', {
      personId: 'kid1', rewardId: 'r1', needsApproval: true,
    }, token);
    assert.equal(on.status, 200);
    assert.equal(on.body.reward.needsApproval, true);
    assert.equal((await kidFromApi()).rewards[0].needsApproval, true);

    const off = await post('/api/chores/rewards/needs-approval', {
      personId: 'kid1', rewardId: 'r1', needsApproval: false,
    }, token);
    assert.equal(off.body.reward.needsApproval, undefined);
  });

  await test('redemption dates show the year only outside the current year', async () => {
    const year = new Date().getFullYear();
    assert.equal(redeemedOn(''), '');
    const thisYear = redeemedOn(`${year}-06-03T12:00:00.000Z`);
    assert.ok(thisYear.length > 0);
    assert.ok(!thisYear.includes(String(year)), `this year should omit it: ${thisYear}`);
    const earlier = redeemedOn(`${year - 1}-06-03T12:00:00.000Z`);
    assert.ok(earlier.includes(String(year - 1)), `an earlier year should show it: ${earlier}`);
  });

  await test('the shopping-list remove route deletes only the given ids and counts them', async () => {
    const rows = [
      { id: 'keep1', name: 'Beans', amount: null, unit: '', checked: false, mealSource: 'General' },
      { id: 'gone1', name: 'Cream', amount: null, unit: '', checked: false, mealSource: 'Meal plan' },
      { id: 'keep2', name: 'Rice', amount: '2', unit: 'kg', checked: true, mealSource: 'General' },
      { id: 'gone2', name: 'Lemons', amount: null, unit: '', checked: false, mealSource: 'Meal plan' },
    ];
    fs.writeFileSync(path.join(dataDir, 'shopping-list.json'), JSON.stringify({ items: rows }));

    // Undo for "Add all": only the rows that tap created, never one that was
    // already on the list.
    const res = await post('/api/shopping-list/remove', { ids: ['gone1', 'gone2'] });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, removed: 2 });

    const list = await get('/api/shopping-list');
    assert.deepEqual(list.items.map(item => item.id), ['keep1', 'keep2'], 'the other rows stay');
    assert.deepEqual(list.items[1], rows[2], 'a kept row, ticked or not, is untouched');
  });

  await test('editing a pantry row renames it, takes a count and refuses a duplicate name', async () => {
    fs.writeFileSync(path.join(dataDir, 'pantry.json'), JSON.stringify({
      items: [
        { id: 'p1', name: 'Tomatoes', quantity: 3, unit: 'cans', addedAt: '2026-01-01' },
        { id: 'p2', name: 'Cumin', quantity: null, unit: '', addedAt: '2026-01-01' },
      ],
    }));

    const renamed = await post('/api/pantry/update', { id: 'p1', name: 'Chopped tomatoes', quantity: 2, unit: 'tins', size: '400 g' });
    assert.equal(renamed.status, 200);
    assert.deepEqual((await get('/api/pantry')).items.map(i => [i.id, i.name, i.quantity, i.unit, i.size]), [
      ['p1', 'Chopped tomatoes', 2, 'tins', '400 g'],
      ['p2', 'Cumin', null, '', undefined],
    ], 'only the edited row changes');

    // A cleared count means "some in the cupboard", not "none left", and the
    // package size survives it.
    assert.equal((await post('/api/pantry/update', { id: 'p1', name: 'Chopped tomatoes', quantity: '', unit: '', size: '400 g' })).status, 200);
    const kept = (await get('/api/pantry')).items.find(i => i.id === 'p1');
    assert.equal(kept.quantity, null);
    assert.equal(kept.size, '400 g');

    // A name that already exists is refused instead of merging the two rows.
    assert.equal((await post('/api/pantry/update', { id: 'p1', name: 'cumin', quantity: 1, unit: '' })).status, 409);
    assert.equal((await get('/api/pantry')).items.find(i => i.id === 'p1').name, 'Chopped tomatoes');

    assert.equal((await post('/api/pantry/update', { id: 'missing', name: 'Salt', quantity: 1, unit: '' })).status, 404);
    assert.equal((await post('/api/pantry/update', { id: 'p1', name: '  ', quantity: 1, unit: '' })).status, 400);

    // A new row normalizes its count through the same helper, and keeps its size.
    const added = await post('/api/pantry/add', { name: 'Beans', quantity: '4', unit: 'cans', size: '400 g' });
    assert.equal(added.status, 200);
    assert.equal(added.body.added[0].quantity, 4);
    assert.equal(added.body.added[0].size, '400 g');
  });

  await test('editing a shopping-list row changes its name, amount, unit and size', async () => {
    fs.writeFileSync(path.join(dataDir, 'shopping-list.json'), JSON.stringify({ items: [
      { id: 's1', name: 'Milk', amount: '2', unit: 'bottles', size: '', checked: false, mealSource: 'General' },
      { id: 's2', name: 'Bread', amount: null, unit: '', checked: false, mealSource: 'General' },
    ] }));

    const edited = await post('/api/shopping-list/update', { id: 's1', name: 'Oat milk', amount: '3', unit: 'cartons', size: '1 L' });
    assert.equal(edited.status, 200);
    assert.deepEqual((await get('/api/shopping-list')).items.map(i => [i.id, i.name, i.amount, i.unit, i.size]), [
      ['s1', 'Oat milk', '3', 'cartons', '1 L'],
      ['s2', 'Bread', null, '', undefined],
    ], 'only the edited row changes');

    // Blank fields clear rather than keeping the old text.
    assert.equal((await post('/api/shopping-list/update', { id: 's1', name: 'Oat milk', amount: '', unit: '', size: '' })).status, 200);
    const cleared = (await get('/api/shopping-list')).items.find(i => i.id === 's1');
    assert.deepEqual([cleared.amount, cleared.unit, cleared.size], [null, '', '']);
    assert.equal((await post('/api/shopping-list/update', { id: 'missing', name: 'X' })).status, 404);
    assert.equal((await post('/api/shopping-list/update', { id: 's1', name: ' ' })).status, 400);

    // Buying a sized item keeps that size on the pantry row.
    fs.writeFileSync(path.join(dataDir, 'pantry.json'), JSON.stringify({ items: [] }));
    fs.writeFileSync(path.join(dataDir, 'shopping-list.json'), JSON.stringify({ items: [
      { id: 's3', name: 'Chopped tomatoes', amount: '2', unit: 'cans', size: '400 g', checked: true, mealSource: 'General' },
    ] }));
    assert.equal((await post('/api/shopping-list/to-pantry', {})).status, 200);
    assert.equal((await get('/api/pantry')).items.find(i => i.name === 'Chopped tomatoes').size, '400 g');
  });

  await test('a bought pack size replaces the pantry row\'s old one', async () => {
    fs.writeFileSync(path.join(dataDir, 'pantry.json'), JSON.stringify({ items: [
      { id: 'p1', name: 'Chopped tomatoes', quantity: 2, unit: 'tins', size: '400 g', addedAt: '2026-01-01' },
      { id: 'p2', name: 'Cumin', quantity: null, unit: '', size: '50 g', addedAt: '2026-01-01' },
    ] }));
    fs.writeFileSync(path.join(dataDir, 'shopping-list.json'), JSON.stringify({ items: [
      { id: 's1', name: 'Chopped tomatoes', amount: '2', unit: 'tins', size: '800 g', checked: true, mealSource: 'General' },
      { id: 's2', name: 'Cumin', amount: '', unit: '', size: '100 g', checked: true, mealSource: 'General' },
    ] }));

    assert.equal((await post('/api/shopping-list/to-pantry', {})).status, 200);
    const rows = (await get('/api/pantry')).items;
    const tomato = rows.find(i => i.id === 'p1');
    const cumin = rows.find(i => i.id === 'p2');
    // The count is left alone; the pack on the shelf is the one just bought.
    assert.deepEqual([tomato.quantity, tomato.size], [2, '800 g']);
    assert.deepEqual([cumin.quantity, cumin.size], [null, '100 g']);
  });

  await test('adding an existing "have it" row records its size', async () => {
    fs.writeFileSync(path.join(dataDir, 'pantry.json'), JSON.stringify({ items: [
      { id: 'p1', name: 'Cumin', quantity: null, unit: '', size: '50 g', addedAt: '2026-01-01' },
    ] }));

    const res = await post('/api/pantry/add', { name: 'Cumin', size: '100 g' });
    assert.equal(res.status, 200);
    assert.equal(res.body.updated.length, 1);
    assert.equal(res.body.updated[0].quantity, null);
    assert.equal(res.body.updated[0].size, '100 g');

    // Nothing new to record leaves the old size alone.
    assert.equal((await post('/api/pantry/add', { name: 'Cumin' })).body.skipped.length, 1);
    assert.equal((await get('/api/pantry')).items[0].size, '100 g');
  });
} finally {
  child.kill('SIGTERM');
  await Promise.race([
    new Promise(resolve => child.once('exit', resolve)),
    new Promise(resolve => setTimeout(resolve, 2000)),
  ]);
  fs.rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
