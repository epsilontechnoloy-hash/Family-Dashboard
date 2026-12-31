// Route coverage for the half of the API the suite did not touch: the calendar
// connections (CalDAV, Google, .ics feeds), weather, tides, meals, reminders and
// the photo library. These are the routes a household's data actually flows
// through, and several of them talk to the outside world, so this file keeps
// that traffic honest two ways:
//
//   * CalDAV, .ics feeds and photo-from-URL use a URL the test supplies, so they
//     run against a real HTTP fixture server in this process — real requests,
//     real parsing, nothing to mock.
//   * Weather and tides have their URLs hardcoded, so test/support/fetch-stub.cjs
//     is preloaded with --require to answer just those three hosts from fixtures
//     and to pass every other URL to the real node-fetch (which is how the
//     fixture server's own URLs still work).
//
// No PIN is set in the scratch data dir, so the grown-up gate is off, exactly as
// it is for a fresh install; the PIN cases live in chore-rules.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FETCH_STUB = path.join(BACKEND_DIR, 'test', 'support', 'fetch-stub.cjs');

// The calendar routes read the current month (refresh always does), so the
// fixtures are dated today rather than pinned to a month that would go stale.
function icsDay() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}
const NOW = new Date();
const NOW_YEAR = NOW.getUTCFullYear();
const NOW_MONTH = NOW.getUTCMonth() + 1;

const CALDAV_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:dav-1',
  'SUMMARY:CalDAV Dentist',
  `DTSTART:${icsDay()}T150000Z`,
  `DTEND:${icsDay()}T160000Z`,
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const CALDAV_XML = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/caldav/ev1.ics</d:href>
    <d:propstat>
      <d:prop>
        <cal:calendar-data>${CALDAV_ICS}</cal:calendar-data>
      </d:prop>
    </d:propstat>
  </d:response>
</d:multistatus>`;

const FEED_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:feed-1',
  'SUMMARY:School Fair',
  `DTSTART:${icsDay()}T170000Z`,
  `DTEND:${icsDay()}T190000Z`,
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

// A real 1x1 PNG, so the photo route sees bytes a browser could show.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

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

// The fixture stands in for the household's calendar server and photo sources.
// Its paths map to the cases the routes have to handle: a working DAV report, a
// working feed, a broken feed, a dead calendar host, image bytes and a URL that
// is not an image.
const fixture = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    const send = (status, type, body) => {
      res.writeHead(status, { 'content-type': type });
      res.end(body);
    };

    switch (pathname) {
      case '/caldav':
        if (req.method !== 'REPORT') return send(405, 'text/plain', 'REPORT only');
        return send(207, 'application/xml; charset=utf-8', CALDAV_XML);
      case '/caldav-broken':
        return send(503, 'text/plain', 'unavailable');
      case '/feed.ics':
        return send(200, 'text/calendar; charset=utf-8', FEED_ICS);
      case '/dead.ics':
        return send(500, 'text/plain', 'gone');
      case '/pic.png':
        return send(200, 'image/png', PNG);
      case '/note.txt':
        return send(200, 'text/plain', 'not a picture');
      default:
        return send(404, 'text/plain', 'not found');
    }
  });
});

let fixtureBase;
let child;
let base;
let dataDir;
let stubLog;
let serverLog = '';

before(async () => {
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  fixtureBase = `http://127.0.0.1:${fixture.address().port}`;

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-api-'));
  stubLog = path.join(dataDir, 'fetch-stub.log');
  base = `http://127.0.0.1:${await freePort()}`;
  child = spawn(process.execPath, ['--require', FETCH_STUB, 'server.js'], {
    cwd: BACKEND_DIR,
    env: {
      ...process.env,
      TZ: 'UTC',
      DATA_DIR: dataDir,
      PORT: new URL(base).port,
      // A fresh install: no PIN, no CORS list, and a dashboard URL, so the
      // Google round trip is a redirect rather than a live Google call.
      DASHBOARD_URL: 'http://localhost:3000/',
      CORS_ORIGINS: '',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      GOOGLE_REDIRECT_URI: '',
      FETCH_STUB_LOG: stubLog,
      TIDE_BEACHES: JSON.stringify([
        { id: 'test-beach', name: 'Test Beach', station: '1234567' },
        { id: 'dead-beach', name: 'Dead Beach', station: '9999999' },
      ]),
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

after(async () => {
  if (child) child.kill();
  await new Promise((resolve) => fixture.close(resolve));
});

async function call(pathname, options) {
  const res = await fetch(`${base}${pathname}`, options);
  const text = await res.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON (a photo, say): keep the text
  }
  return { status: res.status, headers: res.headers, body };
}

const get = (pathname) => call(pathname);
const post = (pathname, json) =>
  call(pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(json),
  });
const del = (pathname) => call(pathname, { method: 'DELETE' });

function stubCalls(host) {
  if (!fs.existsSync(stubLog)) return [];
  return fs
    .readFileSync(stubLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((entry) => !host || entry.host === host);
}

// ── Weather ──────────────────────────────────────────────────────────────────

test('the weather route reads the saved location and passes the forecast through', async () => {
  const saved = await post('/api/settings/weather-location', {
    lat: 40.6501,
    lon: -73.9496,
    label: 'Brooklyn, NY',
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.settings, { lat: 40.6501, lon: -73.9496, label: 'Brooklyn, NY' });
  assert.deepEqual((await get('/api/settings/weather-location')).body, saved.body.settings);

  const weather = await get('/api/weather');
  assert.equal(weather.status, 200);
  assert.equal(weather.body.location, 'Brooklyn, NY');
  assert.equal(weather.body.current.temperature_2m, 61.5);
  assert.deepEqual(weather.body.daily.temperature_2m_max, [70.1]);

  const [forecastCall] = stubCalls('api.open-meteo.com').slice(-1);
  assert.ok(forecastCall, 'the forecast was fetched');
  assert.ok(forecastCall.url.includes('latitude=40.6501'), 'the saved latitude is what was asked for');
  assert.ok(forecastCall.url.includes('longitude=-73.9496'));
  assert.ok(forecastCall.url.includes('temperature_unit=fahrenheit'));
});

test('geocoding labels a US place with its state and other places with their region', async () => {
  const found = await get('/api/weather/geocode?q=Brooklyn');
  assert.equal(found.status, 200);
  assert.deepEqual(found.body.results[0], { label: 'Brooklyn, NY', lat: 40.6501, lon: -73.9496 });
  assert.deepEqual(found.body.results[1], {
    label: 'Brooklyn, Victoria, Australia',
    lat: -37.8167,
    lon: 144.95,
  });

  assert.equal((await get('/api/weather/geocode')).status, 400, 'no query is a bad request');
  assert.equal((await get('/api/weather/geocode?q=%20')).status, 400, 'a blank query too');
});

// ── Tides ────────────────────────────────────────────────────────────────────

test('tides come back for the next 24 hours only, and a dead station says so', async () => {
  const tides = await get('/api/tides');

  assert.equal(tides.status, 200);
  const [working, dead] = tides.body.beaches;

  assert.equal(working.id, 'test-beach');
  assert.equal(working.state, 'falling', 'the next event is a low tide');
  assert.deepEqual(
    working.events.map((event) => ({ type: event.type, height: event.height })),
    [
      { type: 'low', height: 1.2 },
      { type: 'high', height: 4.8 },
    ],
    "yesterday's high is outside the window",
  );
  assert.match(working.events[0].time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

  assert.equal(dead.error, 'Unavailable', 'one failing station does not take the others down');
  assert.equal(dead.events, undefined);
});

// ── Reminders ────────────────────────────────────────────────────────────────

test('reminders are saved, edited, listed as active for today, and deleted', async () => {
  const todayDow = new Date().getUTCDay(); // the server runs with TZ=UTC

  const missing = await post('/api/reminders/add', { dayOfWeek: todayDow });
  assert.equal(missing.status, 400, 'a reminder needs a message');

  const badDay = await post('/api/reminders/add', { message: 'Bins', dayOfWeek: 7 });
  assert.equal(badDay.status, 400, 'dayOfWeek is 0-6');

  const added = await post('/api/reminders/add', {
    message: 'Take out the bins',
    dayOfWeek: todayDow,
    displayHours: 24,
  });
  assert.equal(added.status, 200);
  const reminder = added.body.reminder;
  assert.equal(reminder.recurrence, 'weekly');
  assert.match(reminder.startDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(reminder.displayHours, 24);

  const otherDay = await post('/api/reminders/add', {
    message: 'Library books',
    dayOfWeek: (todayDow + 1) % 7,
  });
  assert.equal(otherDay.status, 200);

  const active = await get('/api/reminders/active');
  assert.deepEqual(
    active.body.reminders.map((r) => r.id),
    [reminder.id],
    'only the day that is today is active',
  );

  const edited = await post('/api/reminders/update', {
    id: reminder.id,
    message: 'Bins and recycling',
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.reminder.message, 'Bins and recycling');

  assert.equal((await post('/api/reminders/update', { id: 'nope', message: 'x' })).status, 404);

  assert.equal((await del(`/api/reminders/${reminder.id}`)).status, 200);
  const left = (await get('/api/reminders')).body.reminders.map((r) => r.id);
  assert.deepEqual(left, [otherDay.body.reminder.id]);
});

// ── Meals ────────────────────────────────────────────────────────────────────

test('a meal plan saves names and slots, and the week reads back in a date range', async () => {
  const empty = await get('/api/meals?start=2026-03-01&end=2026-03-03');
  assert.equal(empty.status, 200);
  assert.deepEqual(Object.keys(empty.body.days), ['2026-03-01', '2026-03-02', '2026-03-03']);

  assert.equal((await post('/api/meals/update', { meals: ['Tacos'] })).status, 400, 'a date is required');

  const saved = await post('/api/meals/update', {
    date: '2026-03-02',
    meals: ['Tacos', 'Soup'],
    mealSlots: { Tacos: 'dinner' },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.meals, ['Tacos', 'Soup']);
  assert.deepEqual(saved.body.mealSlots, { Tacos: 'dinner' });

  const day = (await get('/api/meals?start=2026-03-02&end=2026-03-02')).body.days['2026-03-02'];
  assert.deepEqual([...day.meals].sort(), ['Soup', 'Tacos']);
  assert.equal(day.mealSlots.Tacos, 'dinner', 'a name-only save keeps the slot it had');
  assert.equal(day.mealData.Tacos, undefined);
});

test('a two-day meal move saves both days or neither', async () => {
  await post('/api/meals/update', {
    date: '2026-03-05',
    meals: ['Soup', 'Tacos'],
    mealSlots: { Soup: 'dinner', Tacos: 'dinner' },
  });
  await post('/api/meals/update', { date: '2026-03-06', meals: ['Pasta'] });

  const readDay = async (date) =>
    (await get(`/api/meals?start=${date}&end=${date}`)).body.days[date];

  // The second day has no date, so the whole batch is refused before any write.
  const refused = await post('/api/meals/update-days', {
    days: [
      { date: '2026-03-05', meals: ['Tacos'], mealSlots: { Tacos: 'dinner' } },
      { meals: ['Pasta', 'Soup'] },
    ],
  });
  assert.equal(refused.status, 400);
  assert.deepEqual((await readDay('2026-03-05')).meals, ['Soup', 'Tacos'], 'the old day keeps its meal');
  assert.deepEqual((await readDay('2026-03-06')).meals, ['Pasta'], 'the new day is unchanged');

  const moved = await post('/api/meals/update-days', {
    days: [
      { date: '2026-03-05', meals: ['Tacos'], mealSlots: { Tacos: 'dinner' } },
      { date: '2026-03-06', meals: ['Pasta', 'Soup'], mealSlots: { Pasta: 'dinner', Soup: 'dinner' } },
    ],
  });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.days.length, 2);
  const oldDay = await readDay('2026-03-05');
  const newDay = await readDay('2026-03-06');
  assert.deepEqual(oldDay.meals, ['Tacos']);
  assert.deepEqual(oldDay.mealSlots, { Tacos: 'dinner' });
  assert.deepEqual(newDay.meals, ['Pasta', 'Soup']);
  assert.deepEqual(newDay.mealSlots, { Pasta: 'dinner', Soup: 'dinner' });

  assert.equal((await post('/api/meals/update-days', { days: [] })).status, 400, 'an empty batch is refused');
});

test('the no-shopping flag and a weekly rating land on that night', async () => {
  assert.equal((await post('/api/meals/no-pantry', { date: '2026-03-04' })).status, 400);
  assert.equal(
    (await post('/api/meals/no-pantry', { date: '2026-03-09', mealName: 'Tacos', noPantry: true })).status,
    404,
    'a night that was never planned has nowhere to put the flag',
  );

  await post('/api/meals/update', { date: '2026-03-04', meals: ['Leftovers'] });
  const flagged = await post('/api/meals/no-pantry', {
    date: '2026-03-04',
    mealName: 'Leftovers',
    noPantry: true,
  });
  assert.deepEqual(flagged.body, { ok: true, noPantry: true });

  let day = (await get('/api/meals?start=2026-03-04&end=2026-03-04')).body.days['2026-03-04'];
  assert.equal(day.mealData.Leftovers.noPantry, true);

  const cleared = await post('/api/meals/no-pantry', {
    date: '2026-03-04',
    mealName: 'Leftovers',
    noPantry: false,
  });
  assert.equal(cleared.body.noPantry, false);
  day = (await get('/api/meals?start=2026-03-04&end=2026-03-04')).body.days['2026-03-04'];
  assert.equal(day.mealData.Leftovers, undefined, 'clearing the flag leaves no empty record');

  assert.equal((await post('/api/meals/rate-weekly', { date: '2026-03-04', mealName: 'Leftovers' })).status, 400);
  assert.equal((await post('/api/meals/rate-weekly', { mealName: 'Leftovers', stars: 4 })).status, 400);

  const rated = await post('/api/meals/rate-weekly', {
    date: '2026-03-04',
    mealName: 'Leftovers',
    stars: 5,
  });
  assert.equal(rated.status, 200);
  assert.equal(rated.body.meal.name, 'Leftovers');

  day = (await get('/api/meals?start=2026-03-04&end=2026-03-04')).body.days['2026-03-04'];
  assert.deepEqual(day.mealData.Leftovers, { rated: true, stars: 5 });
});

// ── Photo library ───────────────────────────────────────────────────────────

test('a photo can be added from a URL, listed, served, and deleted', async () => {
  assert.deepEqual((await get('/api/photos')).body, [], 'the scratch library starts empty');

  assert.equal((await get('/api/photos/fetch-url')).status, 400, 'a URL is required');
  const notImage = await get(`/api/photos/fetch-url?url=${encodeURIComponent(`${fixtureBase}/note.txt`)}`);
  assert.equal(notImage.status, 400);
  assert.match(notImage.body.error, /supported image type/);

  const added = await get(`/api/photos/fetch-url?url=${encodeURIComponent(`${fixtureBase}/pic.png`)}`);
  assert.equal(added.status, 200);
  const { filename } = added.body;
  assert.match(filename, /^url_\d+_[a-z0-9]+\.png$/);

  const listed = (await get('/api/photos')).body;
  assert.deepEqual(listed, [{ filename, url: `/api/photos/file/${filename}` }]);

  const file = await fetch(`${base}/api/photos/file/${filename}`);
  assert.equal(file.status, 200);
  assert.match(file.headers.get('content-type'), /^image\/png/);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), PNG, 'the bytes survived the round trip');

  assert.equal((await del(`/api/photos/${filename}`)).status, 200);
  assert.equal((await get(`/api/photos/file/${filename}`)).status, 404);
  assert.equal((await del(`/api/photos/${filename}`)).status, 404, 'deleting it twice is a miss, not a crash');
  assert.deepEqual((await get('/api/photos')).body, []);
});

test('the screensaver settings save and read back', async () => {
  const before = (await get('/api/photos/settings')).body;
  assert.equal(typeof before.inactivityMinutes, 'number');

  const saved = await post('/api/photos/settings', {
    inactivityMinutes: 3,
    transitionSeconds: 4,
    brightness: 60,
  });
  assert.deepEqual(saved.body.settings, {
    inactivityMinutes: 3,
    transitionSeconds: 4,
    brightness: 60,
  });
  assert.deepEqual((await get('/api/photos/settings')).body, saved.body.settings);
});

// ── CalDAV ──────────────────────────────────────────────────────────────────

test('a CalDAV calendar is stored, its secret kept private, and its events read', async () => {
  const added = await post('/api/calendars', {
    id: 'dav1',
    name: 'Home DAV',
    color: '#123456',
    url: `${fixtureBase}/caldav`,
    username: 'parent',
    password: 'sekret',
  });
  assert.equal(added.status, 200);
  assert.equal(added.body.source.hasPassword, true);
  assert.ok(!('password' in added.body.source), 'the saved password is never sent back');

  // initDefaults creates a calendar source per person, so look the new one up
  // by id rather than by position.
  const source = (await get('/api/calendars')).body.sources.find((s) => s.id === 'dav1');
  assert.ok(source, 'the new source is listed');
  assert.equal(source.hasPassword, true);
  assert.equal(source.password, undefined);
  assert.equal(source.status, null, 'nothing has been read yet');

  const refreshed = await post('/api/calendars/refresh', {});
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.body.statuses.dav1.ok, true);
  assert.equal(refreshed.body.statuses.dav1.events, 1);

  const listed = await get('/api/calendars');
  assert.equal(listed.body.sources.find((s) => s.id === 'dav1').status.events, 1);

  const events = await get(`/api/events?year=${NOW_YEAR}&month=${NOW_MONTH}`);
  assert.equal(events.status, 200);
  const dentist = events.body.events.find((event) => event.title === 'CalDAV Dentist');
  assert.ok(dentist, 'the REPORT body was parsed into an event');
  assert.equal(dentist.source, 'dav1');
  assert.equal(dentist.calendarName, 'Home DAV');
  assert.equal(dentist.color, '#123456');
  assert.equal(dentist.editable, false);
  assert.equal(dentist.connectionType, 'caldav');
  assert.deepEqual(events.body.failingSources, []);
});

test('a calendar that fails to load is named in the events response', async () => {
  await post('/api/calendars', {
    id: 'dav-broken',
    name: 'Broken DAV',
    url: `${fixtureBase}/caldav-broken`,
  });

  const refreshed = await post('/api/calendars/refresh', {});
  assert.equal(refreshed.body.statuses['dav-broken'].ok, false);
  assert.equal(refreshed.body.statuses['dav-broken'].error, 'HTTP 503');

  const events = await get(`/api/events?year=${NOW_YEAR}&month=${NOW_MONTH}`);
  assert.deepEqual(
    events.body.failingSources,
    [{ id: 'dav-broken', name: 'Broken DAV', error: 'HTTP 503' }],
    'an empty month must not read like a month with no events',
  );

  assert.equal((await del('/api/calendars/dav-broken')).status, 200);
  assert.equal((await post('/api/calendars/dav-broken', { name: 'x' })).status, 404);
  assert.equal((await del('/api/calendars/dav-broken')).status, 404);
});

// ── Subscribed .ics feeds ───────────────────────────────────────────────────

test('a subscribed feed is validated, saved, and its events merged in', async () => {
  assert.equal((await post('/api/ics-feeds', { name: 'School' })).status, 400, 'a URL is required');
  assert.equal((await post('/api/ics-feeds', { name: 'School', url: '   ' })).status, 400);
  const badScheme = await post('/api/ics-feeds', { name: 'School', url: 'ftp://example.com/school.ics' });
  assert.equal(badScheme.status, 400);
  assert.match(badScheme.body.error, /http/);

  const created = await post('/api/ics-feeds', {
    name: 'School',
    url: `${fixtureBase}/feed.ics`,
    color: '#0ea5e9',
  });
  assert.equal(created.status, 200);
  const { id } = created.body.feed;
  assert.equal(created.body.feed.enabled, true);

  const refreshed = await post('/api/ics-feeds/refresh', {});
  assert.equal(refreshed.body.statuses[id].ok, true);
  assert.equal(refreshed.body.statuses[id].events, 1);

  const chips = (await get('/api/calendar-chips')).body.sources;
  assert.deepEqual(
    chips.map((chip) => ({ id: chip.id, name: chip.name, color: chip.color })),
    [{ id: `ics_${id}`, name: 'School', color: '#0ea5e9' }],
    'the filter chip id matches the id the events are tagged with',
  );

  const events = await get(`/api/events?year=${NOW_YEAR}&month=${NOW_MONTH}`);
  const fair = events.body.events.find((event) => event.title === 'School Fair');
  assert.ok(fair);
  assert.equal(fair.source, `ics_${id}`);
  assert.equal(fair.connectionType, 'ics');
  assert.equal(fair.editable, false);

  await post(`/api/ics-feeds/${id}`, { name: 'School calendar', enabled: false });
  const disabled = await get(`/api/events?year=${NOW_YEAR}&month=${NOW_MONTH}`);
  assert.equal(
    disabled.body.events.some((event) => event.source === `ics_${id}`),
    false,
    'a switched-off feed contributes nothing',
  );
  assert.equal((await get('/api/calendar-chips')).body.sources.length, 0);

  await post(`/api/ics-feeds/${id}`, { name: 'School calendar', enabled: true });
  const renamed = (await get('/api/ics-feeds')).body.feeds.find((feed) => feed.id === id);
  assert.equal(renamed.name, 'School calendar');
});

test('a webcal link is stored as an https URL, and a dead feed is reported', async () => {
  const webcal = await post('/api/ics-feeds', {
    name: 'Webcal',
    url: 'webcal://calendar.example.com/family.ics',
  });
  assert.equal(webcal.status, 200);
  assert.equal(
    webcal.body.feed.url,
    'https://calendar.example.com/family.ics',
    'webcal:// is https:// with a hint for the OS',
  );
  await del(`/api/ics-feeds/${webcal.body.feed.id}`);

  const dead = await post('/api/ics-feeds', { name: 'Dead feed', url: `${fixtureBase}/dead.ics` });
  assert.equal(dead.status, 200);

  const refreshed = await post('/api/ics-feeds/refresh', {});
  assert.equal(refreshed.body.statuses[dead.body.feed.id].ok, false);
  assert.equal(refreshed.body.statuses[dead.body.feed.id].error, 'HTTP 500');

  const events = await get(`/api/events?year=${NOW_YEAR}&month=${NOW_MONTH}`);
  assert.deepEqual(
    events.body.failingSources,
    [{ id: `ics_${dead.body.feed.id}`, name: 'Dead feed', error: 'HTTP 500' }],
  );

  assert.equal((await del(`/api/ics-feeds/${dead.body.feed.id}`)).status, 200);
  assert.equal((await post(`/api/ics-feeds/${dead.body.feed.id}`, { name: 'x' })).status, 404);
});

// ── Google ──────────────────────────────────────────────────────────────────

test('Google is unconnected by default: no events, a clear redirect, no token leakage', async () => {
  assert.deepEqual((await get('/api/google-events')).body, { events: [] });

  const start = await fetch(`${base}/api/auth/google/start`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  assert.equal(
    start.headers.get('location'),
    'http://localhost:3000/?googleAuthError=missing_config',
    'a sign-in with no client configured comes back to the dashboard, not to Google',
  );

  const config = await get('/api/google-oauth-config');
  assert.deepEqual(config.body, { clientId: '', hasClientSecret: false, redirectUri: '' });

  assert.equal((await get('/api/google-events/calendars')).status, 400);
  assert.equal((await get('/api/google-events/calendars?accountId=nope')).status, 404);
  assert.equal(
    (await del('/api/google-events/nope/primary/event1')).status,
    404,
    'an unknown account never reaches the network',
  );
  assert.deepEqual((await get('/api/auth/google/accounts')).body, { accounts: [] });
});

test('the OAuth client config saves without echoing the secret back', async () => {
  const saved = await post('/api/google-oauth-config', {
    clientId: 'abc.apps.googleusercontent.com',
    clientSecret: 'shh-secret',
    redirectUri: 'http://localhost:3001/api/auth/google/callback',
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.hasClientSecret, true);
  assert.equal(saved.body.clientSecret, undefined);

  const config = await get('/api/google-oauth-config');
  assert.equal(config.body.clientId, 'abc.apps.googleusercontent.com');
  assert.equal(config.body.hasClientSecret, true);
  assert.ok(!JSON.stringify(config.body).includes('shh-secret'));

  // A blank submit means "keep the saved secret", not "clear it".
  const kept = await post('/api/google-oauth-config', { clientId: 'abc.apps.googleusercontent.com' });
  assert.equal(kept.body.hasClientSecret, true);
});

test('a connected account keeps its calendar choices, and the picker edits them', async () => {
  // Seeding the account stands in for the OAuth callback: the rest of this test
  // is the part a real sign-in would then put the household through.
  const tokensFile = path.join(dataDir, 'google-tokens.json');
  fs.writeFileSync(
    tokensFile,
    JSON.stringify({ accounts: [{ id: 'g1', email: 'parent@example.com', accessToken: 'token', calendars: [] }] }),
  );

  try {
    assert.equal(
      (await post('/api/google-events/calendars', { accountId: 'g1' })).status,
      400,
      'the calendar list is required',
    );
    assert.equal(
      (await post('/api/google-events/calendars', { accountId: 'nope', calendars: [] })).status,
      404,
    );

    const saved = await post('/api/google-events/calendars', {
      accountId: 'g1',
      calendars: [
        { id: 'family', enabled: true, displayName: 'Family', color: '#111111', order: 2 },
        { id: 'work', enabled: false, displayName: 'Work', color: '#222222', order: 1 },
      ],
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(
      saved.body.calendars.map((cal) => [cal.id, cal.enabled, cal.displayName]),
      [
        ['family', true, 'Family'],
        ['work', false, 'Work'],
      ],
    );

    const chips = (await get('/api/calendar-chips')).body.sources;
    assert.deepEqual(
      chips
        .filter((chip) => chip.id.startsWith('google_'))
        .map((chip) => ({ id: chip.id, name: chip.name, color: chip.color, order: chip.order })),
      [{ id: 'google_g1_family', name: 'Family', color: '#111111', order: 2 }],
      'only the enabled calendar gets a chip',
    );

    const accounts = (await get('/api/auth/google/accounts')).body.accounts;
    assert.deepEqual(accounts, [{ id: 'g1', email: 'parent@example.com', needsReconnect: false }]);
    assert.ok(
      !JSON.stringify(accounts).includes('token'),
      'the tokens stay on the server',
    );
  } finally {
    // Leave no account behind: a later calendar read would try to reach Google.
    fs.writeFileSync(tokensFile, JSON.stringify({ accounts: [] }));
  }
});

// ── Achievements ─────────────────────────────────────────────────────────────

test('achievements list earnable items and earned badges per person from saved data', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const dayOffset = n => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

  fs.writeFileSync(path.join(dataDir, 'workouts.json'), JSON.stringify({
    days: {
      [today]: { kid1: [{ id: 'w1', done: true }], parent1: [{ id: 'w2', done: false }] },
      [dayOffset(-1)]: { kid1: [{ id: 'w3', done: true }] },
    },
  }));
  const choresFile = path.join(dataDir, 'chores.json');
  const chores = JSON.parse(fs.readFileSync(choresFile, 'utf8'));
  const kid = chores.people.find(p => p.id === 'kid1');
  kid.choreBadges = [7];
  kid.choreBadgeCounts = { 7: 2, 30: 0 };
  kid.choreStreak = { count: 7, last: today };
  fs.writeFileSync(choresFile, JSON.stringify(chores));

  const res = await get('/api/achievements');
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.body.people.map(p => p.id),
    ['parent1', 'parent2', 'kid1', 'kid2'],
    'the family group is not a person',
  );

  const kid1 = res.body.people.find(p => p.id === 'kid1');
  assert.equal(kid1.type, 'child');
  assert.equal(kid1.achievements.length, 9);
  assert.equal(kid1.achievements.filter(a => a.earned).length, 1, 'only the held 7-day chore badge: two workout days is short of a streak');
  assert.equal(kid1.streaks.chores, 7);
  assert.deepEqual(kid1.streaks.workouts, { current: 2, best: 2 });
  const badge = kid1.achievements.find(a => a.id === 'chore-streak-7');
  assert.equal(badge.earned, true);
  assert.equal(badge.earnedTimes, 2, 'the stored count of separate runs comes through');
  assert.equal(badge.progress, 7);
  assert.equal(badge.nextProgress, 0, 'the run is already at the target, so the next repeat needs a new run');
  assert.equal('nextProgress' in kid1.achievements.find(a => a.id === 'chore-streak-100'), false);
  assert.equal(kid1.achievements.find(a => a.id === 'chore-streak-100').progress, 7);
  assert.equal(kid1.achievements.find(a => a.id === 'workout-streak-3').earned, false);
  assert.equal(kid1.achievements.find(a => a.id === 'workout-streak-3').progress, 2);
  assert.equal(kid1.achievements.find(a => a.id === 'workout-days-10').progress, 2);

  const parent1 = res.body.people.find(p => p.id === 'parent1');
  assert.equal(parent1.achievements.length, 6, 'adults get workout items only');
  assert.equal(parent1.achievements.some(a => a.earned), false);
  assert.deepEqual(parent1.streaks.workouts, { current: 0, best: 0 }, 'an undone workout never counts');
});

test('the workouts tab gets workout badge chips and a badge card fires once a day', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const dayOffset = n => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

  const days = {};
  for (let i = 6; i >= 1; i--) days[dayOffset(-i)] = { kid1: [{ id: `r${i}`, done: true }] };
  days[today] = { kid1: [{ id: 'today1', done: false }] };
  fs.writeFileSync(path.join(dataDir, 'workouts.json'), JSON.stringify({ days }));

  const list = await get('/api/workouts');
  assert.equal(list.status, 200);
  const before = list.body.badges.kid1;
  assert.equal(before.find(a => a.id === 'workout-streak-7').earned, false);
  assert.equal(before.find(a => a.id === 'workout-streak-7').progress, 6);
  assert.equal(before.find(a => a.id === 'workout-days-10').progress, 6);
  assert.equal(list.body.badges.family, undefined, 'the family group has no workout badges');

  const toggled = await post('/api/workouts/toggle', { date: today, personId: 'kid1', entryId: 'today1' });
  assert.equal(toggled.status, 200);
  assert.equal(toggled.body.done, true);
  assert.deepEqual(toggled.body.newBadge, { kind: 'streak', target: 7, times: 1 });
  const streak7 = toggled.body.badges.find(a => a.id === 'workout-streak-7');
  assert.equal(streak7.earned, true);
  assert.equal(streak7.earnedTimes, 1);
  assert.equal(streak7.nextProgress, 0, 'the run that earned it already crossed the target');

  // An undo and a re-tick on the same day keep the card from firing twice.
  await post('/api/workouts/toggle', { date: today, personId: 'kid1', entryId: 'today1' });
  const again = await post('/api/workouts/toggle', { date: today, personId: 'kid1', entryId: 'today1' });
  assert.equal(again.body.newBadge, null);
  assert.equal(again.body.badges.find(a => a.id === 'workout-streak-7').earnedTimes, 1, 're-ticking adds no second earning');

  const refreshed = await get('/api/workouts');
  assert.equal(refreshed.body.badges.kid1.find(a => a.id === 'workout-streak-7').earned, true);
});

test('a workout-day total badge is earned once and celebrates on the tick that reaches it', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const dayOffset = n => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

  const days = {};
  // Nine days, each with a gap after it, so no streak badge is crossed.
  for (let i = 0; i < 9; i++) days[dayOffset(-(i * 2 + 2))] = { parent1: [{ id: `d${i}`, done: true }] };
  days[today] = { parent1: [{ id: 'today1', done: false }] };
  fs.writeFileSync(path.join(dataDir, 'workouts.json'), JSON.stringify({ days }));

  const toggled = await post('/api/workouts/toggle', { date: today, personId: 'parent1', entryId: 'today1' });
  assert.equal(toggled.status, 200);
  assert.deepEqual(toggled.body.newBadge, { kind: 'days', target: 10, times: 1 });
  const total = toggled.body.badges.find(a => a.id === 'workout-days-10');
  assert.equal(total.earned, true);
  assert.equal(total.earnedTimes, 1);
  assert.equal(toggled.body.badges.find(a => a.id === 'workout-streak-3').earned, false, 'no streak badge was crossed');
});
