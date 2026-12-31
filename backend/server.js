const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const fetch = require('node-fetch');
const cron = require('node-cron');
const { backupIfDue, listBackups } = require('./backup');
const multer = require('multer');
const { randomUUID, randomBytes, scryptSync, timingSafeEqual } = require('crypto');
const { google } = require('googleapis');
const { loadEventPalette, eventColor } = require('./google-event-colors');
const { probeDataDir, checkDataDirWritable } = require('./data-dir-check');
const { toDateStr, parseDateStr, getWeekBounds, weekStartFromDateKey } = require('./weekDates');
const { buildAchievements, workoutBadgesFor } = require('./achievements');
const { DATE_KEY_RE, CHORE_BADGE_DAYS, CHORE_PRESTIGE_DAYS, badgeCounts, isPausedDay, liveChoreStreak, shiftDayKey } = require('./choreStreak');
const { workoutSummary, newWorkoutBadge } = require('./workoutStreak');
const { readJSON, readJSONSafe, listCorruptCopies, writeJSON } = require('./jsonStore');

const app = express();
// Browsers attach Origin to writes, so this is also what keeps a page open on
// another site from reading or saving into the household data. The dashboard is
// same-origin in both setups — nginx proxies /api in the container, vite proxies
// it in dev — so nothing needs cross-origin access by default.
//
// Allowed: no Origin at all (curl, the healthcheck, server-to-server), the host
// this request arrived on (the dashboard's own origin), DASHBOARD_URL, and any
// origin listed in CORS_ORIGINS. Everything else is refused before a route
// handler runs, and the log names the origin and the fix.
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((value) => value.trim().replace(/\/+$/, ''))
  .filter(Boolean);

function hostName(value) {
  if (!value) return '';
  return value
    .split(',')[0]
    .trim()
    .replace(/:\d+$/, '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
}

function originHostName(origin) {
  try {
    return new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return ''; // "null" from a sandboxed frame or file://, or not an origin at all
  }
}

// Set for the Google OAuth round trip and documented as the dashboard's public
// URL, so it is also the page's own origin when a proxy rewrites Host.
const DASHBOARD_ORIGIN = (() => {
  const raw = (process.env.DASHBOARD_URL || '').trim();
  return /^https?:\/\//i.test(raw) ? new URL(raw).origin : '';
})();

function isAllowedOrigin(req) {
  const origin = req.get('origin');
  if (!origin) return true;
  const normalized = origin.replace(/\/+$/, '');
  if (CORS_ORIGINS.includes(normalized)) return true;
  if (DASHBOARD_ORIGIN && normalized === DASHBOARD_ORIGIN) return true;
  const host = originHostName(origin);
  if (!host) return false;
  return [req.get('host'), req.get('x-forwarded-host')].some((value) => hostName(value) === host);
}

app.use((req, res, next) => {
  if (isAllowedOrigin(req)) return next();
  console.warn(
    `[cors] refused ${req.method} ${req.originalUrl} from ${req.get('origin')}` +
      ' — add it to CORS_ORIGINS to allow it',
  );
  res.status(403).json({ error: `Origin ${req.get('origin')} is not allowed. Add it to CORS_ORIGINS.` });
});
app.use(cors({ origin: true }));
app.use(express.json());

// Default matches the container's bind mount; DATA_DIR lets the backend run
// against a scratch directory outside Docker for checks.
const DATA_DIR = process.env.DATA_DIR || '/app/data';
const PHOTOS_DIR = path.join(DATA_DIR, 'photos');
const PEOPLE_PHOTOS_DIR = path.join(DATA_DIR, 'people-photos');

// Household timezone for all "what day is it" logic (chore/routine resets).
// Falls back to America/New_York if TZ isn't set in the environment.
const APP_TIMEZONE = process.env.TZ || 'America/New_York';
const FILES = {
  chores: path.join(DATA_DIR, 'chores.json'),
  grownUpPin: path.join(DATA_DIR, 'grown-up-pin.json'),
  meals: path.join(DATA_DIR, 'meals.json'),
  calendars: path.join(DATA_DIR, 'calendars.json'),
  icsFeeds: path.join(DATA_DIR, 'ics-feeds.json'),
  mealLibrary: path.join(DATA_DIR, 'meal-library.json'),
  shoppingList: path.join(DATA_DIR, 'shopping-list.json'),
  pantry: path.join(DATA_DIR, 'pantry.json'),
  people: path.join(DATA_DIR, 'people.json'),
  tasks: path.join(DATA_DIR, 'tasks.json'),
  photosSettings: path.join(DATA_DIR, 'photos-settings.json'),
  countdowns: path.join(DATA_DIR, 'countdowns.json'),
  routines: path.join(DATA_DIR, 'routines.json'),
  exerciseLibrary: path.join(DATA_DIR, 'exercise-library.json'),
  workouts: path.join(DATA_DIR, 'workouts.json'),
  reminders: path.join(DATA_DIR, 'reminders.json'),
  googleTokens: path.join(DATA_DIR, 'google-tokens.json'),
  googleOAuthConfig: path.join(DATA_DIR, 'google-oauth-config.json'),
  homeschool: path.join(DATA_DIR, 'homeschool.json'),
  mealieSettings: path.join(DATA_DIR, 'mealie-settings.json'),
  spoonacularSettings: path.join(DATA_DIR, 'spoonacular-settings.json'),
  generalSettings: path.join(DATA_DIR, 'general-settings.json'),
  weatherLocation: path.join(DATA_DIR, 'weather-location.json'),
};

// ── Grown-up gate for the Manage settings routes ─────────────────────────────
// The guarded route list lives in grown-up-routes.js so the server tests can
// check every pattern has a case. Tokens live in memory only, so a restart or a
// PIN change drops them.
const GROWN_UP_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
const { GROWN_UP_ROUTES } = require('./grown-up-routes');
const grownUpTokens = new Map(); // token -> expiry

function clearGrownUpTokens() {
  grownUpTokens.clear();
}

function issueGrownUpToken() {
  const now = Date.now();
  for (const [token, expires] of grownUpTokens) {
    if (expires <= now) grownUpTokens.delete(token);
  }
  const token = randomBytes(24).toString('hex');
  grownUpTokens.set(token, now + GROWN_UP_TOKEN_TTL_MS);
  return token;
}

const GROWN_UP_PIN_ROUTES = /^\/api\/settings\/grown-up-pin(\/|$)/;
const GROWN_UP_PIN_DAMAGED =
  'The grown-up PIN file could not be read, so settings stay locked. ' +
  'Restore it on the server with: docker compose exec backend npm run restore -- grown-up-pin.json';

// true: a PIN is set · false: none is, so the gate is off like the UI ·
// 'damaged': the record can't be trusted, so the gate fails closed.
function grownUpPinState() {
  const { value, state } = readJSONSafe(FILES.grownUpPin, null);
  if (state === 'ok') return !!(value && value.hash);
  if (state === 'missing') {
    // A copy set aside means the PIN existed and was damaged, not that it was
    // never set: stay shut until it is restored (or deliberately discarded).
    return listCorruptCopies(FILES.grownUpPin).length ? 'damaged' : false;
  }
  return 'damaged'; // unreadable (permissions) or not JSON
}

app.use((req, res, next) => {
  const pinState = grownUpPinState();
  if (pinState === false) return next();
  const isManageRoute = GROWN_UP_ROUTES.some(
    ([method, pattern]) => req.method === method && pattern.test(req.path),
  );
  if (pinState === 'damaged') {
    // Nothing can be checked against a damaged record, and setting a PIN must
    // not be the way around a lock, so both the saves and the PIN routes refuse.
    const isPinRoute = GROWN_UP_PIN_ROUTES.test(req.path);
    if (!isManageRoute && !isPinRoute) return next();
    return res.status(503).json({ error: GROWN_UP_PIN_DAMAGED });
  }
  if (!isManageRoute) return next();
  const token = req.get('x-grown-up-token');
  const expires = token ? grownUpTokens.get(token) : undefined;
  if (!expires || expires <= Date.now()) {
    return res.status(401).json({ error: 'Unlock the grown-up settings again.' });
  }
  next();
});
// ── Homeschool defaults ───────────────────────────────────────────────────────
const HOMESCHOOL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const DEFAULT_DAY_THEMES = {
  Mon: 'Grow & Know Monday',
  Tue: 'Bake & Shake Tuesday',
  Wed: 'Community Wednesday',
  Thu: 'Thoughtful Thursday',
  Fri: 'Faithful Friday',
};
function homeschoolDefault() {
  return { dayThemes: { ...DEFAULT_DAY_THEMES }, schedules: {}, templates: {}, recentActivities: [] };
}

// Every calendar provider the Calendar page reads from is a network call made
// while the month is being built, so one provider that accepts the connection
// and then stalls must not hold the whole request open. Each read is capped;
// a hang then lands in the provider's ordinary "couldn't read it" path.
const CALENDAR_FETCH_TIMEOUT_MS = 10 * 1000;

async function fetchTextWithTimeout(url, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CALENDAR_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.text();
  } catch (err) {
    // The body read is aborted too, so a provider that sends headers and then
    // stalls is caught here as well as one that never answers.
    if (controller.signal.aborted) throw new Error(`Timed out after ${CALENDAR_FETCH_TIMEOUT_MS / 1000}s`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ── Google OAuth ────────────────────────────────────────────────────────────

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI;
// Google's consent screen shows the calendar permission as its own checkbox,
// and a sign-in that leaves it unticked returns a valid token that can only
// read the email address — so the grant is checked, not just requested.
const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';
const GOOGLE_DASHBOARD_URL = process.env.DASHBOARD_URL || 'http://localhost:3000/';
const GOOGLE_ACCOUNT_COLORS = ['#3b82f6', '#db2777', '#16a34a', '#d97706', '#8b5cf6', '#059669', '#0891b2'];

// Client ID/secret/redirect URI can be set two ways: env vars (GOOGLE_CLIENT_ID
// etc. in docker-compose/.env) or the Connected Accounts settings screen,
// which saves to google-oauth-config.json and requires no container restart —
// the same in-app-configurable approach as the old PHP dashboard. Saved
// values win when present so the settings screen can override a blank or
// outdated env var without editing .env.
function getGoogleOAuthConfig() {
  const saved = readJSON(FILES.googleOAuthConfig, {});
  return {
    clientId: saved.clientId || GOOGLE_CLIENT_ID || '',
    clientSecret: saved.clientSecret || GOOGLE_CLIENT_SECRET || '',
    redirectUri: saved.redirectUri || GOOGLE_REDIRECT_URI || '',
  };
}

function createGoogleOAuthClient(extra = {}) {
  const { clientId, clientSecret, redirectUri } = getGoogleOAuthConfig();
  return new google.auth.OAuth2({ clientId, clientSecret, redirectUri, ...extra });
}

// Ensures the account's access token is valid, refreshing it via the stored
// refresh token if it's missing or past its expiry. Persists any refreshed
// token back to google-tokens.json so subsequent calls reuse it.
async function getFreshGoogleClient(account) {
  // The token refresh is a network read on the same path as the events fetch,
  // so it gets the same cap — otherwise an unreachable token endpoint hangs
  // the calendar just as well as an unreachable calendar endpoint.
  // gaxios (and google-auth-library, which forces `retry: true` on token
  // requests) retries a timeout by default, which would multiply the cap by
  // its three attempts — one try per read is what "capped" has to mean here.
  const oauth2Client = createGoogleOAuthClient({ transporterOptions: { timeout: CALENDAR_FETCH_TIMEOUT_MS, retryConfig: { noResponseRetries: 0 } } });
  oauth2Client.setCredentials({
    access_token: account.accessToken,
    refresh_token: account.refreshToken,
    expiry_date: account.expiryDate,
  });

  const isExpired = !account.expiryDate || account.expiryDate <= Date.now() + 60000;
  if (isExpired) {
    let credentials;
    try {
      ({ credentials } = await oauth2Client.refreshAccessToken());
    } catch (err) {
      if (isDeadGoogleToken(err)) setGoogleAccountNeedsReconnect(account.id, true);
      throw err;
    }
    account.accessToken = credentials.access_token;
    account.expiryDate = credentials.expiry_date;
    if (credentials.refresh_token) account.refreshToken = credentials.refresh_token;
    oauth2Client.setCredentials({
      access_token: account.accessToken,
      refresh_token: account.refreshToken,
      expiry_date: account.expiryDate,
    });

    const tokensData = readJSON(FILES.googleTokens, { accounts: [] });
    const stored = tokensData.accounts.find(a => a.id === account.id);
    if (stored) {
      stored.accessToken = account.accessToken;
      stored.refreshToken = account.refreshToken;
      stored.expiryDate = account.expiryDate;
      // A refresh that just worked is proof the grant is good again.
      stored.needsReconnect = false;
      writeJSON(FILES.googleTokens, tokensData);
    }
  }

  return oauth2Client;
}

// Accounts saved before per-calendar selection existed (or that haven't
// visited the calendar picker yet) have no `calendars` list — fall back to
// just their primary calendar, tinted with the account's own color, so
// behavior is unchanged until the user opts into more calendars.
function getEnabledCalendars(account) {
  if (Array.isArray(account.calendars) && account.calendars.length > 0) {
    return account.calendars.filter(c => c.enabled !== false);
  }
  return [{ id: 'primary', displayName: account.email, color: account.color }];
}

// The same id the Calendar page's chips use, so hiding a Google chip hides its
// warning too — and the events themselves, which are tagged with it.
function googleSourceId(account, cal) {
  return `google_${account.id}_${cal.id}`;
}

// A refresh token Google no longer accepts comes back as a 400 `invalid_grant`
// ("Token has been expired or revoked"), and one that was never stored as
// "No refresh token is set" — neither is a network problem, and both can only
// be cured by granting access again. Shown raw on the calendar they read as a
// mystery, so name the cure instead. The usual cause on a self-hosted install
// is a Google Cloud OAuth consent screen still in "Testing" (its refresh
// tokens expire after 7 days), or access being removed from the account.
const GOOGLE_REAUTH_HINT = 'Google sign-in expired or was revoked — reconnect the account in Edit → Connected Accounts';
const GOOGLE_DEAD_TOKEN_RE = /invalid_grant|expired or revoked|no refresh token/i;

// Where Google's error body ends up depends on the failure: a JSON body lands
// in response.data, a plain-text one only in message. Check both (and tolerate
// response.data itself being a string).
function googleErrorDetail(err) {
  const body = err && err.response && err.response.data;
  return [
    body && typeof body === 'object' ? body.error_description : body,
    body && typeof body === 'object' ? body.error : '',
    err && err.message,
  ].filter(Boolean).join(' ');
}

// True only when Google says the grant itself is gone (invalid_grant, expired
// or revoked, or no refresh token was ever stored) — a timeout or an outage
// is not the sign-in's fault and must not be reported as one.
function isDeadGoogleToken(err) {
  return GOOGLE_DEAD_TOKEN_RE.test(googleErrorDetail(err));
}

// A 403 whose message is "Insufficient Permission" (reason
// `insufficientPermissions` in the JSON body) means the token's scopes don't
// cover the call — the grant went through without the calendar permission —
// not that this particular calendar is off limits. Raw, it reads like a
// permissions bug in the app, so the message returned to the UI says the cure.
const GOOGLE_SCOPE_HINT = "Google didn't give this account calendar access — reconnect and tick the Calendar permission";

function isGoogleScopeError(err) {
  const body = err && err.response && err.response.data;
  const text = [
    googleErrorDetail(err),
    body && typeof body === 'object' ? JSON.stringify(body) : (body || ''),
  ].join(' ');
  // The space is optional so one pattern matches both the message
  // "Insufficient Permission" and the JSON reason `insufficientPermissions`.
  return /insufficient ?permission/i.test(text);
}

// googleapis/gaxios reports its own deadline as a generic network error; say
// what actually happened so the log reads like the other providers' timeouts.
function googleErrorText(err) {
  const timedOut = err && (err.code === 'ETIMEDOUT' || err.type === 'request-timeout' || /network timeout/i.test(err.message || ''));
  if (timedOut) return `Timed out after ${CALENDAR_FETCH_TIMEOUT_MS / 1000}s`;
  if (isDeadGoogleToken(err)) return GOOGLE_REAUTH_HINT;
  if (isGoogleScopeError(err)) return GOOGLE_SCOPE_HINT;
  return (err && err.message) || String(err);
}

// Records on the stored account that Google stopped accepting its grant, so
// Connected Accounts can show the state (and the Reconnect button that fixes
// it) without waiting for somebody to notice the calendar's warning bar. Runs
// on every refresh attempt, so it only writes when the value actually changes.
function setGoogleAccountNeedsReconnect(accountId, needsReconnect) {
  const tokensData = readJSON(FILES.googleTokens, { accounts: [] });
  const stored = tokensData.accounts.find(a => a.id === accountId);
  if (!stored || !!stored.needsReconnect === needsReconnect) return;
  stored.needsReconnect = needsReconnect;
  writeJSON(FILES.googleTokens, tokensData);
}

async function fetchGoogleEvents(account, startDate, endDate) {
  const calendars = getEnabledCalendars(account);
  if (calendars.length === 0) return [];

  let calendarApi;
  try {
    const oauth2Client = await getFreshGoogleClient(account);
    // One attempt, capped: gaxios otherwise retries a timed-out request, which
    // would turn the 10s cap into half a minute on a provider that's already gone.
    calendarApi = google.calendar({ version: 'v3', auth: oauth2Client, timeout: CALENDAR_FETCH_TIMEOUT_MS, retry: false });
  } catch (err) {
    const message = googleErrorText(err);
    console.error(`Google Calendar auth failed for ${account.email}:`, message);
    calendars.forEach(cal => googleCalendarStatus.set(googleSourceId(account, cal), { ok: false, error: message }));
    return [];
  }

  const perCalendar = await Promise.all(calendars.map(async cal => {
    try {
      const response = await calendarApi.events.list({
        calendarId: cal.id,
        timeMin: startDate.toISOString(),
        timeMax: endDate.toISOString(),
        singleEvents: true,
        orderBy: 'startTime',
        maxResults: 2500,
      });

      const items = (response.data.items || [])
        .filter(ev => ev.start && (ev.start.date || ev.start.dateTime));

      // An event can carry its own colour (the ones picked event by event in
      // Google Calendar); the palette is one extra read, only paid for when an
      // event actually overrides the calendar's colour.
      let palette = null;
      if (items.some(ev => ev.colorId)) {
        try {
          palette = await loadEventPalette(calendarApi);
        } catch (err) {
          console.error(`Google event colours unavailable for ${account.email}:`, googleErrorText(err));
        }
      }

      googleCalendarStatus.set(googleSourceId(account, cal), { ok: true, error: null });
      return items
        .map(ev => {
          const allDay = !!ev.start.date;
          return {
            id: ev.id,
            title: ev.summary || '(No title)',
            allDay,
            description: ev.description || '',
            location: ev.location || '',
            source: googleSourceId(account, cal),
            color: eventColor(ev, palette, cal.color || account.color),
            calendarOrder: cal.order ?? 0,
            start: allDay ? ev.start.date : ev.start.dateTime,
            end: allDay ? (ev.end && ev.end.date) : (ev.end && ev.end.dateTime),
            connectionType: 'oauth',
            editable: true,
            accountId: account.id,
            calendarId: cal.id,
            calendarName: cal.displayName,
            googleEventId: ev.id,
          };
        });
    } catch (err) {
      const message = googleErrorText(err);
      console.error(`Google Calendar fetch failed for ${account.email} / ${cal.id}:`, message);
      // A scope failure is account-wide (the token, not this one calendar), so
      // it also lights up the Reconnect state in Connected Accounts.
      if (isGoogleScopeError(err)) setGoogleAccountNeedsReconnect(account.id, true);
      googleCalendarStatus.set(googleSourceId(account, cal), { ok: false, error: message });
      return [];
    }
  }));

  return perCalendar.flat();
}

// Same underlying calendar event can arrive via both CalDAV and OAuth when a
// household connects the same calendar both ways. CalDAV UIDs and Google
// event ids don't share a reliable format across protocols, so we match on
// normalized title + start time (minute precision, timezone offset ignored)
// instead, and prefer the OAuth copy since it's richer and write-capable.
function dedupeKey(ev) {
  const title = (ev.title || '').trim().toLowerCase();
  const start = (ev.start || '').slice(0, 16); // YYYY-MM-DDTHH:MM or YYYY-MM-DD
  return `${title}|${start}`;
}

function dedupeCaldavAgainstGoogle(caldavEvents, googleEvents) {
  const googleKeys = new Set(googleEvents.map(dedupeKey));
  let removed = 0;
  const deduped = caldavEvents.filter(ev => {
    if (googleKeys.has(dedupeKey(ev))) {
      removed++;
      return false;
    }
    return true;
  });
  return { events: deduped, removed };
}

// Enabling more than one calendar (own + a shared family calendar, say) can
// pull in the same underlying event twice — Google hands back its own copy
// on each calendar it's shared to. Same title/start match as above, but
// instead of just dropping the extra copies, merge them into one event that
// remembers every calendar (color + source) it appeared on, so the frontend
// can render a multi-color event instead of silently picking one calendar's
// color and hiding the rest.
function dedupeGoogleEvents(googleEvents) {
  const byKey = new Map();
  let merged = 0;
  googleEvents.forEach(ev => {
    const key = dedupeKey(ev);
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.colors.includes(ev.color)) existing.colors.push(ev.color);
      if (!existing.sources.includes(ev.source)) existing.sources.push(ev.source);
      merged++;
    } else {
      byKey.set(key, { ...ev, colors: [ev.color], sources: [ev.source] });
    }
  });
  return { events: [...byKey.values()], removed: merged };
}

// All-day events (no specific time to sort by) go first, ordered by their
// source calendar's position in the Google calendar picker — e.g. Holidays
// above Birthdays. Timed events follow, sorted by start time; calendar order
// intentionally has no effect there. Array.prototype.sort is stable, so
// equal-rank events keep their original relative order rather than needing
// an explicit tiebreaker.
function sortEventsForDisplay(events) {
  return [...events].sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    if (a.allDay) return (a.calendarOrder ?? 0) - (b.calendarOrder ?? 0);
    return (a.start || '').localeCompare(b.start || '');
  });
}

const TIME_OF_DAY_ORDER = ['morning', 'afternoon', 'evening', 'bedtime'];

const PHOTO_EXTS = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];

// Both upload routes write the bytes out as an image, so both check the
// extension before multer hands the file to the handler.
const photoFileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  if (!PHOTO_EXTS.includes(ext)) return cb(new Error('Unsupported file type'));
  cb(null, true);
};

const PHOTO_EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
};
const DEFAULT_PHOTO_SETTINGS = { inactivityMinutes: 5, transitionSeconds: 6, brightness: 100 };

// Sidebar nav items the household can hide from the "General" editor tab.
// Anything not in this list (home, calendar, chores, etc.) always shows.
const TOGGLEABLE_NAV_ITEMS = ['chores', 'tasks', 'meals', 'shopping', 'homeschool', 'beach', 'workouts', 'achievements', 'timer'];
// Every sidebar nav item id, including the always-shown ones — used to
// validate custom label overrides, which apply regardless of hideability.
const ALL_NAV_ITEMS = ['home', 'calendar', 'chores', 'tasks', 'meals', 'shopping', 'homeschool', 'beach', 'workouts', 'achievements', 'timer', 'edit'];
// The Home page's swipeable side panel (Chores/Routines/Tasks) — which of
// those panels the household can hide entirely from that carousel.
const HOME_PANEL_IDS = ['chores', 'routines', 'tasks'];
// Time of day by which each routine period's steps should be done, used to
// flag an incomplete routine as overdue and to auto-collapse a completed one.
const DEFAULT_ROUTINE_TIME_CUTOFFS = { morning: '11:00', afternoon: '17:00', evening: '21:00', bedtime: '23:59' };
const VALID_CALENDAR_VIEWS = ['day', 'week', '2week', 'month'];
const DEFAULT_GENERAL_SETTINGS = { hiddenNavItems: [], hiddenHomePanels: [], navLabels: {}, countdownHideAfterDays: 1, routineTimeCutoffs: DEFAULT_ROUTINE_TIME_CUTOFFS, homeCalendarView: 'month', hideRecipeSourceLinks: false, showMealsOnHome: false, showChoreCelebration: true, chorePause: null };
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// Keeps only entries whose key is a real nav item and whose value is a
// non-empty string — an empty/missing entry means "use that item's default
// label" rather than storing a blank override.
function sanitizeNavLabels(input, fallback) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fallback || {};
  const out = {};
  for (const id of ALL_NAV_ITEMS) {
    const v = input[id];
    if (typeof v === 'string' && v.trim()) out[id] = v.trim().slice(0, 20);
  }
  return out;
}

function parseRoutineTimeCutoffs(input, fallback) {
  if (!input || typeof input !== 'object') return fallback;
  const next = { ...fallback };
  for (const period of Object.keys(DEFAULT_ROUTINE_TIME_CUTOFFS)) {
    if (typeof input[period] === 'string' && HHMM_RE.test(input[period])) {
      next[period] = input[period];
    }
  }
  return next;
}

// Weather location: { lat, lon, label } once set via the General tab. Null
// fields mean "not yet configured" — /api/weather falls back to the
// WEATHER_LAT/WEATHER_LON/WEATHER_LOCATION_LABEL env vars, then NYC.
const DEFAULT_WEATHER_LOCATION = { lat: null, lon: null, label: '' };

// Get a free key at https://spoonacular.com/food-api — settable from the
// Manage UI (stored in spoonacular-settings.json) or the SPOONACULAR_API_KEY
// env var as a fallback default, same pattern as getMealieConfig() below.
function getSpoonacularApiKey() {
  const fileCfg = readJSON(FILES.spoonacularSettings, { apiKey: '' });
  return fileCfg.apiKey || process.env.SPOONACULAR_API_KEY || '';
}

// JSON file helpers (atomic write, damaged-file preservation) live in
// ./jsonStore.js so they can be unit-tested without booting the server.

// ── Mealie (self-hosted recipe manager) fallback ───────────────────────────────
// Used when Spoonacular's search/scrape can't find a recipe. Configured via the
// Connected Accounts editor (stored in mealie-settings.json) or MEALIE_URL /
// MEALIE_API_TOKEN env vars as a fallback default.

function getMealieConfig() {
  const fileCfg = readJSON(FILES.mealieSettings, { url: '', apiToken: '' });
  return {
    url: (fileCfg.url || process.env.MEALIE_URL || '').replace(/\/+$/, ''),
    apiToken: fileCfg.apiToken || process.env.MEALIE_API_TOKEN || '',
  };
}

function mealieConfigured() {
  const { url, apiToken } = getMealieConfig();
  return !!(url && apiToken);
}

function mealieIngredientToItem(ing) {
  if (typeof ing === 'string') return { name: ing, amount: null, unit: '' };
  const name = ing.display || ing.originalText || ing.note || ing.food?.name || '';
  return { name, amount: ing.quantity ?? null, unit: ing.unit?.name || '' };
}

function mealieInstructionsToList(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.map(st => (typeof st === 'string' ? st : st.text || '')).filter(Boolean);
}

async function mealieFetch(pathname, options = {}) {
  const { url, apiToken } = getMealieConfig();
  if (!url || !apiToken) throw new Error('Mealie is not configured');
  const r = await fetch(`${url}${pathname}`, {
    ...options,
    headers: { Authorization: `Bearer ${apiToken}`, ...(options.headers || {}) },
  });
  if (!r.ok) {
    // Mealie's own explanation is what separates "wrong URL" from "bad token"
    // from "that route moved" — the status code alone can't tell them apart.
    const detail = await r.text().catch(() => '');
    throw new Error(`Mealie request failed: ${r.status}${detail ? ` — ${detail.slice(0, 200)}` : ''}`);
  }
  return r.json();
}

async function mealieRecipeToResult(recipe) {
  return {
    title: recipe.name || 'Recipe',
    sourceUrl: recipe.orgURL || '',
    sourceName: 'Mealie',
    ingredients: (recipe.recipeIngredient || []).map(mealieIngredientToItem),
    instructions: mealieInstructionsToList(recipe.recipeInstructions),
  };
}

async function mealieImportFromUrl(url) {
  const slug = await mealieFetch('/api/recipes/create/url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, includeTags: false }),
  });
  const recipe = await mealieFetch(`/api/recipes/${encodeURIComponent(slug)}`);
  return mealieRecipeToResult(recipe);
}

async function mealieSearch(q) {
  const data = await mealieFetch(`/api/recipes?search=${encodeURIComponent(q)}&perPage=5`);
  const items = data.items || (Array.isArray(data) ? data : []);
  return items.slice(0, 5).map(item => ({
    id: `mealie:${item.slug}`,
    mealieSlug: item.slug,
    title: item.name,
    image: undefined,
    sourceUrl: item.orgURL || '',
    sourceName: 'Mealie',
    ingredients: [],
    instructions: [],
  }));
}

// ── Date helpers (meal planner) ───────────────────────────────────────────────
// toDateStr / parseDateStr / getWeekBounds live in ./weekDates, next to the
// frontend copy of the same week math, so both can be pinned by tests.

function initDefaults() {
  if (!fs.existsSync(FILES.chores)) {
    writeJSON(FILES.chores, {
      people: [
        {
          id: 'parent1', name: 'Parent 1', color: '#3b82f6', totalStars: 0, rewardGoal: { name: 'Ice cream trip', stars: 20 }, rewards: [],
          chores: [
            { id: 'c1', name: 'Take out trash', emoji: '🗑️', reset: 'weekly', done: false, doneAt: null, stars: 1 },
            { id: 'c2', name: 'Mow the lawn', emoji: '🌿', reset: 'weekly', done: false, doneAt: null, stars: 1 },
            { id: 'c3', name: 'Dishes', emoji: '🍽️', reset: 'daily', done: false, doneAt: null, stars: 1 },
          ]
        },
        {
          id: 'parent2', name: 'Parent 2', color: '#8b5cf6', totalStars: 0, rewardGoal: { name: 'Ice cream trip', stars: 20 }, rewards: [],
          chores: [
            { id: 'c4', name: 'Laundry', emoji: '🧺', reset: 'weekly', done: false, doneAt: null, stars: 1 },
            { id: 'c5', name: 'Vacuum living room', emoji: '🧹', reset: 'weekly', done: false, doneAt: null, stars: 1 },
            { id: 'c6', name: 'Grocery run', emoji: '🛒', reset: 'weekly', done: false, doneAt: null, stars: 1 },
          ]
        },
        {
          id: 'kid1', name: 'Kid 1', color: '#db2777', totalStars: 0, rewardGoal: { name: 'Ice cream trip', stars: 20 },
          rewards: [
            { id: 'r1', name: 'Extra screen time', starsRequired: 5, emoji: '📱' },
            { id: 'r2', name: 'Ice cream trip', starsRequired: 15, emoji: '🍦' },
          ],
          chores: [
            { id: 'c7', name: 'Make bed', emoji: '🛏️', reset: 'daily', done: false, doneAt: null, stars: 1 },
            { id: 'c8', name: 'Pick up toys', emoji: '🧸', reset: 'daily', done: false, doneAt: null, stars: 1 },
            { id: 'c9', name: 'Feed pets', emoji: '🐾', reset: 'daily', done: false, doneAt: null, stars: 1 },
          ]
        },
        {
          id: 'kid2', name: 'Kid 2', color: '#ea580c', totalStars: 0, rewardGoal: { name: 'Ice cream trip', stars: 20 },
          rewards: [
            { id: 'r3', name: 'Extra screen time', starsRequired: 5, emoji: '📱' },
            { id: 'r4', name: 'Ice cream trip', starsRequired: 15, emoji: '🍦' },
          ],
          chores: [
            { id: 'c10', name: 'Make bed', emoji: '🛏️', reset: 'daily', done: false, doneAt: null, stars: 1 },
            { id: 'c11', name: 'Pick up toys', emoji: '🧸', reset: 'daily', done: false, doneAt: null, stars: 1 },
            { id: 'c12', name: 'Set the table', emoji: '🍴', reset: 'daily', done: false, doneAt: null, stars: 1 },
          ]
        }
      ],
      upForGrabs: [
        { id: 'u1', name: 'Wash the car', emoji: '🚗', stars: 3, reset: 'weekly', done: false, doneAt: null, doneBy: null },
      ]
    });
  }

  if (!fs.existsSync(FILES.meals)) {
    const sampleMeals = [
      'Grilled chicken tacos', 'Pasta primavera', '', 'Beef stir fry',
      'Pizza night 🍕', 'Salmon & rice', 'BBQ ribs',
    ];
    const { start } = getWeekBounds(new Date());
    const days = {};
    sampleMeals.forEach((name, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      days[toDateStr(d)] = { meals: name ? [name] : [], mealData: {} };
    });
    writeJSON(FILES.meals, { days });
  }

  if (!fs.existsSync(FILES.mealLibrary)) {
    writeJSON(FILES.mealLibrary, { meals: [] });
  }

  if (!fs.existsSync(FILES.exerciseLibrary)) {
    let exId = 1;
    const ex = (name, equipment, type) => ({ id: `ex${exId++}`, name, equipment, type });
    writeJSON(FILES.exerciseLibrary, {
      exercises: [
        ex('Walk', 'Treadmill', 'cardio'),
        ex('Jog', 'Treadmill', 'cardio'),
        ex('Run', 'Treadmill', 'cardio'),
        ex('Incline Walk', 'Treadmill', 'cardio'),
        ex('Interval Sprints', 'Treadmill', 'cardio'),
        ex('Steady State Ride', 'Air Bike', 'cardio'),
        ex('Interval Sprints', 'Air Bike', 'cardio'),
        ex('Tabata Rounds', 'Air Bike', 'cardio'),
        ex('Goblet Squat', 'Dumbbells', 'strength'),
        ex('Dumbbell Deadlift', 'Dumbbells', 'strength'),
        ex('Bench Press', 'Dumbbells', 'strength'),
        ex('Shoulder Press', 'Dumbbells', 'strength'),
        ex('Bent-Over Row', 'Dumbbells', 'strength'),
        ex('Bicep Curl', 'Dumbbells', 'strength'),
        ex('Tricep Kickback', 'Dumbbells', 'strength'),
        ex('Lateral Raise', 'Dumbbells', 'strength'),
        ex('Lunges', 'Dumbbells', 'strength'),
        ex('Romanian Deadlift', 'Dumbbells', 'strength'),
        ex('Renegade Row', 'Dumbbells', 'strength'),
        ex('Dumbbell Snatch', 'Dumbbells', 'strength'),
        ex("Farmer's Carry", 'Dumbbells', 'strength'),
        ex('Chest Fly', 'Dumbbells', 'strength'),
        ex('Front Raise', 'Dumbbells', 'strength'),
      ],
    });
  }

  if (!fs.existsSync(FILES.workouts)) {
    writeJSON(FILES.workouts, { days: {} });
  }

  if (!fs.existsSync(FILES.shoppingList)) {
    writeJSON(FILES.shoppingList, { items: [] });
  }

  if (!fs.existsSync(FILES.people)) {
    writeJSON(FILES.people, {
      people: [
        { id: 'parent1', name: 'Parent 1', color: '#166534', type: 'adult' },
        { id: 'parent2', name: 'Parent 2', color: '#1e3a5f', type: 'adult' },
        { id: 'kid1',    name: 'Kid 1',    color: '#db2777', type: 'child' },
        { id: 'kid2',    name: 'Kid 2',    color: '#ea580c', type: 'child' },
        { id: 'family',  name: 'Family',   color: '#166534', type: 'group' },
      ]
    });
  }

  if (!fs.existsSync(FILES.tasks)) {
    writeJSON(FILES.tasks, {
      lists: [
        {
          id: 'l1', name: 'To Do', color: '#2563eb',
          tasks: [
            { id: 't1', text: 'Schedule dentist appointment', done: false },
            { id: 't2', text: 'Pay electric bill', done: false },
          ]
        },
        {
          id: 'l2', name: 'Errands', color: '#059669',
          tasks: [
            { id: 't3', text: 'Drop off dry cleaning', done: false },
          ]
        },
      ]
    });
  }

  if (!fs.existsSync(FILES.calendars)) {
    writeJSON(FILES.calendars, {
      sources: [
        {
          id: 'parent1',
          name: 'Parent 1',
          color: '#3b82f6',
          url: process.env.CALDAV_URL,
          username: process.env.CALDAV_USERNAME,
          password: process.env.CALDAV_PASSWORD,
          enabled: true
        }
      ]
    });
  }

  if (!fs.existsSync(FILES.icsFeeds)) {
    writeJSON(FILES.icsFeeds, { feeds: [] });
  }

  if (!fs.existsSync(PHOTOS_DIR)) {
    fs.mkdirSync(PHOTOS_DIR, { recursive: true });
  }

  if (!fs.existsSync(PEOPLE_PHOTOS_DIR)) {
    fs.mkdirSync(PEOPLE_PHOTOS_DIR, { recursive: true });
  }

  if (!fs.existsSync(FILES.photosSettings)) {
    writeJSON(FILES.photosSettings, DEFAULT_PHOTO_SETTINGS);
  }

  if (!fs.existsSync(FILES.countdowns)) {
    writeJSON(FILES.countdowns, { countdowns: [] });
  }

  if (!fs.existsSync(FILES.routines)) {
    writeJSON(FILES.routines, { routines: [] });
  }

  if (!fs.existsSync(FILES.reminders)) {
    writeJSON(FILES.reminders, { reminders: [] });
  }

  if (!fs.existsSync(FILES.googleTokens)) {
    writeJSON(FILES.googleTokens, { accounts: [] });
  }

  if (!fs.existsSync(FILES.homeschool)) {
    writeJSON(FILES.homeschool, homeschoolDefault());
  }

  if (!fs.existsSync(FILES.generalSettings)) {
    writeJSON(FILES.generalSettings, DEFAULT_GENERAL_SETTINGS);
  }

  if (!fs.existsSync(FILES.weatherLocation)) {
    writeJSON(FILES.weatherLocation, DEFAULT_WEATHER_LOCATION);
  }
}

// ── CalDAV Fetcher ────────────────────────────────────────────────────────────

async function fetchCalDAVEvents(source, startDate, endDate) {
  try {
    const start = startDate.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    const end = endDate.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';

    const reportBody = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag/>
    <c:calendar-data/>
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT">
        <c:time-range start="${start}" end="${end}"/>
      </c:comp-filter>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`;

    const auth = Buffer.from(`${source.username}:${source.password}`).toString('base64');
    const text = await fetchTextWithTimeout(source.url, {
      method: 'REPORT',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/xml',
        'Depth': '1',
      },
      body: reportBody,
    });

    const events = parseICalData(text, source).filter(ev => {
      if (!ev.start) return false;
      const evDate = new Date(ev.start);
      return evDate >= startDate && evDate <= endDate;
    });
    // Record when and how much was read too, so the Manage card can say
    // "Read 2 min ago · 3 events" the way the subscriptions card does.
    caldavSourceStatus.set(source.id, { ok: true, error: null, at: new Date().toISOString(), events: events.length });
    return events;
  } catch (err) {
    if (err.status) console.error(`CalDAV fetch failed for ${source.name}: ${err.status}`);
    else console.error(`CalDAV error for ${source.name}:`, err.message);
    caldavSourceStatus.set(source.id, { ok: false, error: err.message, at: new Date().toISOString() });
    return [];
  }
}

// One iCalendar body (a fetched .ics file, or one calendar-data block lifted
// out of a CalDAV report) → this app's event shape. Shared by both so a
// subscribed feed and a CalDAV calendar can't drift in how they read events.
// ── Subscribed calendars (.ics / webcal) ────────────────────────────────────
// Apple's "public calendar", Outlook's published calendar, a school or team
// feed: all of these are just a URL that returns an iCalendar file. No
// account, no OAuth, and nothing to write back to — they're read-only by
// nature, so every event they produce is `editable: false`.
const ICS_FEED_CACHE_MS = 10 * 60 * 1000;
// Serving the cached copy keeps the calendar instant, but a feed that has gone
// dead shouldn't stay invisible until the cache expires. Once the copy is this
// old, re-read it in the background so the next view carries the failure; the
// current one still answers from cache. Guarded to one read per feed at a time,
// so opening Home and Calendar or paging months can't pile up requests.
const ICS_FEED_CHECK_MS = 60 * 1000;
const ICS_FEED_COLORS = ['#0ea5e9', '#f97316', '#22c55e', '#a855f7', '#eab308', '#ec4899'];
const icsFeedCache = new Map();
const icsFeedChecks = new Set();

// webcal:// is https:// with a hint that the OS should hand the link to a
// calendar app; only http(s) is fetchable.
function normalizeFeedUrl(raw) {
  return String(raw || '').trim().replace(/^webcal:\/\//i, 'https://');
}

// The chip id has to match what the events are tagged with, so both come from
// here — same rule the Google chips follow.
function icsSourceFor(feed) {
  return {
    id: `ics_${feed.id}`,
    name: feed.name,
    color: feed.color,
    connectionType: 'ics',
    calendarOrder: 1000,
  };
}

function getEnabledIcsFeeds() {
  const data = readJSON(FILES.icsFeeds, { feeds: [] });
  return (data.feeds || []).filter(f => f.enabled !== false && f.url);
}

// A month view can re-request the same feed several times (month arrows, Home
// plus Calendar) — the file only changes when the school does, so hold it for
// a few minutes instead of refetching on every render.
async function fetchIcsFeedText(feed, force) {
  const cached = icsFeedCache.get(feed.id);
  if (!force && cached) {
    const age = Date.now() - cached.at;
    if (age < ICS_FEED_CACHE_MS) {
      if (age >= ICS_FEED_CHECK_MS) revalidateFeed(feed);
      return cached.text;
    }
  }

  const text = await fetchTextWithTimeout(normalizeFeedUrl(feed.url), {
    headers: { 'User-Agent': 'FamilyDashboard/1.0 (calendar subscription)' },
  });
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('URL did not return an iCalendar file');

  icsFeedCache.set(feed.id, { at: Date.now(), text });
  return text;
}

// Last read of each feed, so a URL that has gone dead shows up in Manage
// instead of silently contributing nothing. In memory only — after a restart
// the feeds report "not read yet" until the next calendar load.
const icsFeedStatus = new Map();

// Same idea for the other two kinds of connection: the Calendar page names
// whichever CalDAV source or Google calendar didn't load, so a dead connection
// reads as a missing calendar plus a warning instead of a quiet month. Google
// is tracked per calendar because that's the unit a household can hide with a
// chip; a failed sign-in marks every calendar on that account.
const caldavSourceStatus = new Map();
const googleCalendarStatus = new Map();

function recordFeedRead(feed, status) {
  icsFeedStatus.set(feed.id, { at: new Date().toISOString(), ...status });
}

function recordFeedFailure(feed, err) {
  console.error(`ICS feed error for ${feed.name}:`, err.message);
  recordFeedRead(feed, { ok: false, error: err.message, events: 0 });
  // The cached copy is what would otherwise keep painting events as if the feed
  // were fine, so drop it: an unreadable feed shows nothing plus the warning,
  // never a stale calendar that looks current.
  icsFeedCache.delete(feed.id);
}

// Fire-and-forget re-read of a feed whose cached copy is getting old. The caller
// has already answered from cache; whatever this finds is visible to the next
// request, including a failure.
function revalidateFeed(feed) {
  if (icsFeedChecks.has(feed.id)) return;
  icsFeedChecks.add(feed.id);
  readFeed(feed, true)
    .catch(err => recordFeedFailure(feed, err))
    .finally(() => icsFeedChecks.delete(feed.id));
}

async function readFeed(feed, force) {
  const text = await fetchIcsFeedText(feed, force);
  const events = parseICalText(text, icsSourceFor(feed));
  recordFeedRead(feed, { ok: true, error: null, events: events.length });
  return events;
}

async function fetchIcsFeedEvents(feed, startDate, endDate) {
  try {
    const events = await readFeed(feed);
    return events.filter(ev => {
      if (!ev.start) return false;
      const d = new Date(ev.start);
      return d >= startDate && d <= endDate;
    });
  } catch (err) {
    recordFeedFailure(feed, err);
    return [];
  }
}

function parseICalText(icsText, source) {
  const events = [];
  try {
    const lines = unfoldLines(String(icsText).split(/\r?\n/));
    let inEvent = false;
    let inAlarm = false;
    let event = {};

    for (let line of lines) {
      line = line.trim();
      if (line === 'BEGIN:VEVENT') { inEvent = true; inAlarm = false; event = {}; continue; }
      if (line === 'BEGIN:VALARM') { inAlarm = true; continue; }
      if (line === 'END:VALARM') { inAlarm = false; continue; }
      if (line === 'END:VEVENT') {
        if (event.dtstart && event.summary) {
          const parsed = buildEvents(event, source);
          events.push(...parsed);
        }
        inEvent = false; inAlarm = false; continue;
      }
      if (!inEvent || inAlarm) continue;

      if (line.startsWith('SUMMARY')) event.summary = line.split(':').slice(1).join(':').replace(/\\n/g,'\n').replace(/\\,/g,',').trim();
      else if (line.startsWith('DTSTART')) { event.dtstart = line.split(':').slice(1).join(':').trim(); event.dtstart_raw = line; }
      else if (line.startsWith('DTEND')) event.dtend = line.split(':').slice(1).join(':').trim();
      else if (line.startsWith('DURATION')) event.duration = line.split(':').slice(1).join(':').trim();
      else if (line.startsWith('UID:')) event.uid = line.slice(4).trim();
      else if (line.startsWith('RRULE:')) event.rrule = line.slice(6).trim();
      else if (line.startsWith('EXDATE')) event.exdates = [...(event.exdates || []), line.split(':').slice(1).join(':').trim()];
      else if (line.startsWith('DESCRIPTION')) event.description = line.split(':').slice(1).join(':').replace(/\\n/g,'\n').trim();
      else if (line.startsWith('LOCATION')) event.location = line.split(':').slice(1).join(':').trim();
    }
  } catch (e) { console.error('Parse error:', e.message); }
  return events;
}

function parseICalData(xmlText, source) {
  const events = [];
  const calDataMatches = xmlText.match(/<[^:]*:?calendar-data[^>]*>([\s\S]*?)<\/[^:]*:?calendar-data>/gi) || [];

  for (const block of calDataMatches) {
    const icalContent = block.replace(/<[^>]+>/g, '').trim();
    if (!icalContent) continue;
    events.push(...parseICalText(icalContent, source));
  }
  return events;
}

function buildEvents(event, source) {
  const allDay = !event.dtstart.includes('T');
  const start = parseICalDate(event.dtstart);
  const end = event.dtend ? parseICalDate(event.dtend) : start;

  const base = {
    id: event.uid || Math.random().toString(36),
    title: event.summary,
    allDay,
    description: event.description || '',
    location: event.location || '',
    source: source.id,
    calendarName: source.name,
    color: source.color,
    // CalDAV sources don't have a user-orderable position (only the Google
    // multi-calendar picker does) — sort them after any explicitly ordered
    // Google calendar's all-day events by default.
    calendarOrder: source.calendarOrder ?? 999,
    connectionType: source.connectionType || 'caldav',
    editable: false,
  };

  if (!event.rrule) {
    return [{ ...base, start, end }];
  }

  // Expand recurring events up to 2 years from now (or until UNTIL/COUNT).
  // BYDAY and EXDATE are what school and team feeds actually use: practice on
  // Mon/Wed/Fri, and a single cancelled session excluded with EXDATE.
  const params = {};
  event.rrule.split(';').forEach(p => {
    const [k, v] = p.split('=');
    params[k] = v;
  });

  const freq = params.FREQ;
  const count = parseInt(params.COUNT) || 200;
  const untilMs = params.UNTIL ? naiveToUtcMs(parseICalDate(params.UNTIL)) : null;
  const interval = parseInt(params.INTERVAL) || 1;
  const byMonthDay = params.BYMONTHDAY ? parseInt(params.BYMONTHDAY) : null;
  const byDay = params.BYDAY
    ? params.BYDAY.split(',')
      .map(d => ({ nth: parseInt(d) || null, wd: DAY_CODES.indexOf(d.trim().slice(-2)) }))
      .filter(d => d.wd >= 0)
    : null;

  const startMs = naiveToUtcMs(start);
  const duration = end ? naiveToUtcMs(end) - startMs : 0;
  const limitMs = untilMs ?? (Date.now() + 2 * 365 * 24 * 60 * 60 * 1000);

  // EXDATE may appear on several lines, and each line may list more than one
  // date ("EXDATE:20261208T170000,20261215T170000").
  const excluded = new Set();
  (event.exdates || []).forEach(line => {
    String(line).split(',').forEach(v => {
      const key = occurrenceKey(v, allDay);
      if (key) excluded.add(key);
    });
  });

  const occurrences = [];
  // COUNT counts recurrence instances, not surviving ones — an occurrence
  // removed by EXDATE still uses up one of them (RFC 5545), so the counter
  // ticks before the exclusion check.
  let candidates = 0;
  const push = ms => {
    if (!Number.isFinite(ms) || ms < startMs || ms > limitMs) return;
    candidates++;
    if (excluded.has(formatOccurrence(ms, allDay))) return;
    occurrences.push(ms);
  };
  // Monthly BYDAY lands on a calendar date; the start's time of day has to be
  // carried over, or "2nd Tuesday at 7pm" would come back as midnight.
  const timeOfDayMs = startMs - Date.UTC(
    new Date(startMs).getUTCFullYear(), new Date(startMs).getUTCMonth(), new Date(startMs).getUTCDate()
  );

  if (freq === 'WEEKLY' && byDay) {
    const weekStartMs = startMs - new Date(startMs).getUTCDay() * DAY_MS;
    const sorted = [...byDay].sort((a, b) => a.wd - b.wd);
    for (let week = 0; week < 600 && candidates < count; week++) {
      const base = weekStartMs + week * 7 * interval * DAY_MS;
      if (base > limitMs) break;
      sorted.forEach(part => push(base + part.wd * DAY_MS));
    }
  } else if (freq === 'MONTHLY' && byDay) {
    const startDate = new Date(startMs);
    for (let month = 0; month < 120 && candidates < count; month++) {
      const year = startDate.getUTCFullYear();
      const m = startDate.getUTCMonth() + month * interval;
      if (Date.UTC(year, m, 1) > limitMs) break;
      byDay.forEach(part => {
        if (part.nth) {
          const ms = nthWeekdayOfMonth(year, m, part.wd, part.nth);
          if (ms !== null) push(ms + timeOfDayMs);
        } else {
          const daysInMonth = new Date(Date.UTC(year, m + 1, 0)).getUTCDate();
          for (let d = 1; d <= daysInMonth; d++) {
            const ms = Date.UTC(year, m, d);
            if (new Date(ms).getUTCDay() === part.wd) push(ms + timeOfDayMs);
          }
        }
      });
    }
  } else {
    // Plain stepping for DAILY / WEEKLY / MONTHLY / YEARLY; BYDAY only filters
    // DAILY here, and BYMONTHDAY pins the day of the month on MONTHLY.
    let cur = startMs;
    for (let i = 0; i < 1000 && candidates < count; i++) {
      if (cur > limitMs) break;
      const skip = freq === 'DAILY' && byDay && !byDay.some(part => part.wd === new Date(cur).getUTCDay());
      if (!skip) push(cur);
      if (freq === 'DAILY') cur += interval * DAY_MS;
      else if (freq === 'WEEKLY') cur += 7 * interval * DAY_MS;
      else if (freq === 'MONTHLY') {
        const d = new Date(cur);
        cur = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + interval, byMonthDay ?? d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
      } else if (freq === 'YEARLY') {
        const d = new Date(cur);
        cur = Date.UTC(d.getUTCFullYear() + interval, d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
      } else break;
    }
  }

  return occurrences.map((ms, i) => ({
    ...base,
    id: `${base.id}_${i + 1}`,
    start: formatOccurrence(ms, allDay),
    end: formatOccurrence(ms + duration, allDay),
  }));
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

// Everything here works in the feed's wall-clock terms ("2026-12-01T17:00"),
// so occurrences are computed and formatted as if in UTC — the same "treat
// the feed's time as your time" rule the rest of the parser follows, but
// without depending on the server process's own timezone.
function naiveToUtcMs(str) {
  const m = String(str || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatOccurrence(ms, allDay) {
  const d = new Date(ms);
  const date = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  return allDay ? date : `${date}T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

// "20261215T170000[Z]" / "20261215" (already stripped of parameters by the
// parser) → the same key formatOccurrence produces, so EXDATE and occurrences
// compare directly.
function occurrenceKey(raw, allDay) {
  const s = String(raw || '').trim().replace(/^.*:/, '').replace(/Z$/i, '');
  if (!/^\d{8}/.test(s)) return null;
  const date = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (allDay) return date;
  return `${date}T${s.slice(9, 11)}:${s.slice(11, 13)}`;
}

// 1st..5th weekday of a month, or -1 for the last one.
function nthWeekdayOfMonth(year, month, weekday, nth) {
  if (nth === -1) {
    const lastDay = new Date(Date.UTC(year, month + 1, 0));
    const back = (lastDay.getUTCDay() - weekday + 7) % 7;
    return Date.UTC(year, month, lastDay.getUTCDate() - back);
  }
  if (nth < 1 || nth > 5) return null;
  const first = new Date(Date.UTC(year, month, 1));
  const forward = (weekday - first.getUTCDay() + 7) % 7;
  const day = 1 + forward + (nth - 1) * 7;
  if (day > new Date(Date.UTC(year, month + 1, 0)).getUTCDate()) return null;
  return Date.UTC(year, month, day);
}

function unfoldLines(lines) {
  const result = [];
  for (const line of lines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && result.length > 0) {
      result[result.length - 1] += line.slice(1);
    } else {
      result.push(line);
    }
  }
  return result;
}

function parseICalDate(str) {
  if (!str) return null;
  str = str.replace('Z', '').replace('VALUE=DATE:', '');
  if (str.length === 8) {
    return `${str.slice(0,4)}-${str.slice(4,6)}-${str.slice(6,8)}`;
  }
  return `${str.slice(0,4)}-${str.slice(4,6)}-${str.slice(6,8)}T${str.slice(9,11)}:${str.slice(11,13)}:${str.slice(13,15)}`;
}

// ── Auto-reset chores ─────────────────────────────────────────────────────────

// Returns the calendar date (YYYY-MM-DD) that `date` falls on in the household's
// local timezone, regardless of what timezone the Node process itself is in.
function localDateKey(date, timeZone = APP_TIMEZONE) {
  return date.toLocaleDateString('en-CA', { timeZone });
}

function calendarDaysBetween(fromDate, toDate) {
  const from = new Date(`${localDateKey(fromDate)}T00:00:00Z`);
  const to = new Date(`${localDateKey(toDate)}T00:00:00Z`);
  return Math.round((to - from) / (1000 * 60 * 60 * 24));
}

// ── Reminder timezone helpers ─────────────────────────────────────────────────

// Milliseconds to add to a UTC instant to get that same instant's wall-clock
// reading in `timeZone`, i.e. wallClockUTC = instant.getTime() + offset.
function tzOffsetMs(instant, timeZone = APP_TIMEZONE) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const parts = Object.fromEntries(dtf.formatToParts(instant).map(p => [p.type, p.value]));
  const wallClockAsUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return wallClockAsUTC - instant.getTime();
}

// Returns the real UTC instant (ms) corresponding to local midnight of `dateKey`
// (a YYYY-MM-DD string, interpreted in `timeZone`).
function startOfLocalDayMs(dateKey, timeZone = APP_TIMEZONE) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const naiveUTC = Date.UTC(y, m - 1, d, 0, 0, 0);
  const offset = tzOffsetMs(new Date(naiveUTC), timeZone);
  return naiveUTC - offset;
}

// Whole weeks elapsed between the calendar week containing `startDateKey`
// and the calendar week containing `todayDateKey` (Sunday-starting weeks).
function weeksElapsedSince(startDateKey, todayDateKey) {
  const anchorWeekStart = weekStartFromDateKey(startDateKey);
  const todayWeekStart = weekStartFromDateKey(todayDateKey);
  const diffDays = Math.round((todayWeekStart - anchorWeekStart) / (1000 * 60 * 60 * 24));
  return Math.floor(diffDays / 7);
}

function isReminderActiveNow(reminder, now) {
  const todayDateKey = localDateKey(now);
  const todayDow = parseDateStr(todayDateKey).getDay();
  if (reminder.dayOfWeek !== todayDow) return false;

  if (reminder.recurrence === 'biweekly') {
    const weeksElapsed = weeksElapsedSince(reminder.startDate, todayDateKey);
    if (weeksElapsed % 2 !== 0) return false;
  }

  const displayHours = Number(reminder.displayHours) || 24;
  const startOfDayMs = startOfLocalDayMs(todayDateKey);
  const hoursSinceStart = (now.getTime() - startOfDayMs) / (1000 * 60 * 60);
  return hoursSinceStart >= 0 && hoursSinceStart < displayHours;
}

function resetChores() {
  const data = readJSON(FILES.chores, { people: [] });
  const now = new Date();
  let changed = false;
  let resetCount = 0;

  for (const person of data.people) {
    for (const chore of person.chores) {
      const completionDates = Object.values(chore.periodDoneAt || {}).filter(Boolean);
      const completionStamp = completionDates.length ? completionDates.sort().at(-1) : chore.doneAt;
      if ((!chore.done && !completionStamp) || !completionStamp) continue;
      const doneDate = new Date(completionStamp);
      const daysPassed = calendarDaysBetween(doneDate, now);
      if ((chore.reset === 'daily' && daysPassed >= 1) || (chore.reset === 'weekly' && daysPassed >= 7)) {
        chore.done = false; chore.doneAt = null;
        if (chore.periodDone) chore.periodDone = {};
        if (chore.periodDoneAt) chore.periodDoneAt = {};
        changed = true; resetCount++;
      }
    }
  }

  for (const chore of data.upForGrabs || []) {
    if (!chore.done || !chore.doneAt) continue;
    const doneDate = new Date(chore.doneAt);
    const daysPassed = calendarDaysBetween(doneDate, now);
    if (chore.reset === 'daily' && daysPassed >= 1) {
      chore.done = false; chore.doneAt = null; chore.doneBy = null; changed = true; resetCount++;
    } else if (chore.reset === 'weekly' && daysPassed >= 7) {
      chore.done = false; chore.doneAt = null; chore.doneBy = null; changed = true; resetCount++;
    }
  }

  console.log(`[resetChores] ran at ${now.toISOString()} — reset ${resetCount} chore(s)`);

  if (changed) writeJSON(FILES.chores, data);
}

// The kids' weekly shuffle: on the first check after a new Sunday-starting week,
// every chore flagged "Weekly random" is pulled off the kids, shuffled and dealt
// back out evenly, clearing its done state. Unflagged chores never move.
function chorePeriods(chore) {
  return Array.isArray(chore.periods) && chore.periods.length ? chore.periods : ['morning'];
}

// chores.json only stores a person's id; their type lives in people.json. Same
// fallback rule as the weekly shuffle: an id starting with "kid" is a child when
// people.json doesn't say.
function isChildPerson(personId) {
  const peopleData = readJSON(FILES.people, { people: [] });
  const person = (peopleData.people || []).find(p => p.id === personId);
  const type = (person && person.type) || (personId.startsWith('kid') ? 'child' : 'adult');
  return type === 'child';
}

// How many celebrated days to remember per person — enough for a long streak,
// not so many that chores.json grows forever.
const CELEBRATION_HISTORY_DAYS = 60;

// How many redemptions to keep per person. This is a record of where the stars
// went, not a lifetime ledger, so it only holds the last handful.
const REWARD_HISTORY_LIMIT = 20;
// A request nobody answers would hold a kid's stars forever, so it expires after
// a week. The wait is shortened for tests.
const REWARD_REQUEST_TTL_MS = Number(process.env.REWARD_REQUEST_TTL_MS) > 0
  ? Number(process.env.REWARD_REQUEST_TTL_MS)
  : 7 * 24 * 60 * 60 * 1000;

// The pause helpers, badge thresholds and date stepping live in ./choreStreak,
// shared with the Achievements tab. A pause is one inclusive run of
// household-local dates — a holiday, say. No celebration cards fire on those
// days, and they don't break a streak.

// Returns a clean { start, end } or null. A missing or backwards end collapses
// onto the start, so "pause today" is just a start date.
function parseChorePause(value) {
  if (!value || !DATE_KEY_RE.test(value.start || '')) return null;
  const end = DATE_KEY_RE.test(value.end || '') ? value.end : value.start;
  return end < value.start ? null : { start: value.start, end };
}

// Consecutive days ending on `todayKey`, counting today. Dates are stored as
// household-local YYYY-MM-DD keys, so step back on a UTC noon anchor: noon
// never crosses a DST boundary in either direction. Paused days are stepped
// over without counting, so a holiday doesn't reset the run.
function celebrationStreak(dates, todayKey, pause) {
  const seen = new Set(dates);
  let streak = 0;
  let cursor = new Date(`${todayKey}T12:00:00Z`);
  for (;;) {
    const key = cursor.toISOString().slice(0, 10);
    if (seen.has(key)) streak++;
    else if (!isPausedDay(key, pause)) break;
    cursor = new Date(cursor.getTime() - 24 * 60 * 60 * 1000);
  }
  return streak;
}

// The streak as a number kept on the person, so it keeps counting past the
// history window above: the dates remember when, this remembers how many.
// Without it a streak could never pass CELEBRATION_HISTORY_DAYS, and the
// 100-day badge would be unreachable.
function nextStreak(person, dates, todayKey, pause) {
  const stored = person.choreStreak;
  if (stored && stored.last) {
    if (stored.last === shiftDayKey(todayKey, -1)) return stored.count + 1;
    if (stored.last === todayKey) return stored.count;
    // A break only ends the run if some day in it wasn't paused. Being away on
    // holiday shouldn't cost a child their streak.
    let bridged = true;
    for (let day = shiftDayKey(stored.last, 1); day < todayKey; day = shiftDayKey(day, 1)) {
      if (!isPausedDay(day, pause)) { bridged = false; break; }
    }
    if (bridged) return stored.count + 1;
  }
  // No counter yet (first run after it was added) or a real gap: work it out
  // from whatever history is still there.
  return celebrationStreak(dates, todayKey, pause);
}

// The children a whole-house moment has to wait for: anyone with at least one
// daily chore. Hidden people still count — they're only hidden from the board.
function dailyChoreChildren(choresData, peopleData) {
  const meta = new Map((peopleData.people || []).map(p => [p.id, p]));
  return (choresData.people || [])
    .filter(p => {
      const personMeta = meta.get(p.id) || {};
      const type = personMeta.type || (p.id.startsWith('kid') ? 'child' : 'adult');
      return type === 'child' && (p.chores || []).some(c => c.reset === 'daily');
    })
    .map(p => {
      const personMeta = meta.get(p.id) || {};
      const daily = (p.chores || []).filter(c => c.reset === 'daily');
      return {
        name: personMeta.name || p.name || 'Someone',
        done: daily.every(c => chorePeriods(c).every(period => !!c.periodDone[period])),
      };
    });
}

// Chore names that are the same job in different words, so "Set the table" and
// "Clean table" can't both land on one kid at the same time of day. First match
// wins, so "washing up" is dishes rather than the laundry that just says
// "washing".
const CHORE_KINDS = [
  ['table', /\b(table|tables)\b/i],
  ['floor', /\b(floor|floors|sweep|swept|vacuum|mop)\b/i],
  ['dishes', /\b(dishes|dishwasher|washing[- ]up)\b/i],
  ['laundry', /\b(laundry|washing)\b/i],
  ['trash', /\b(trash|rubbish|garbage|bins?)\b/i],
  ['counter', /\bcounters?\b/i],
];

function choreKind(chore) {
  const name = String(chore.name || '');
  const known = CHORE_KINDS.find(([, pattern]) => pattern.test(name));
  return known ? known[0] : null;
}

// The same chore can legitimately run at more than one time of day, so two
// chores of the same name or kind only hard-clash when they share a period.
// "Wipe table" in the morning and again at night are separate jobs. Different
// periods still count as a soft preference when dealing (see below), so one kid
// doesn't end up with every table job of the day.
function choresClash(a, b) {
  const periods = chorePeriods(a);
  if (!chorePeriods(b).some(p => periods.includes(p))) return false;
  if (a.name === b.name) return true;
  const kind = choreKind(a);
  return kind !== null && kind === choreKind(b);
}

// Deal the pool so each kid ends up with the same star total once their own
// fixed chores (teeth, bed, instrument…) are counted, and so a kid doesn't end
// up with two jobs of the same kind (two table jobs, say) at the same time of
// day while another kid has room. When the pool outgrows the kinds — eight
// morning jobs but only six kinds — a duplicate is the only way to an even day,
// so the rebalance at the end allows one as a last resort. Big chores go out
// first so the greedy can't leave one kid holding the expensive ones.
function dealPoolToKids(pool, kids) {
  const seats = kids.map(kid => {
    const fixed = kid.chores || [];
    const kinds = new Map();
    for (const chore of fixed) {
      const kind = choreKind(chore);
      if (kind) kinds.set(kind, (kinds.get(kind) || 0) + 1);
    }
    return {
      kid,
      count: 0,
      stars: fixed.reduce((sum, chore) => sum + (Number(chore.stars) || 1), 0),
      kinds,
      held: [...fixed],
      dealt: [],
    };
  });

  const ordered = pool
    .map(chore => ({ chore, tie: Math.random() }))
    .sort((a, b) => (Number(b.chore.stars) || 1) - (Number(a.chore.stars) || 1) || a.tie - b.tie)
    .map(entry => entry.chore);

  for (const chore of ordered) {
    const kind = choreKind(chore);
    const free = seats.filter(seat => !seat.held.some(existing => choresClash(existing, chore)));
    const kindCount = seat => (kind ? seat.kinds.get(kind) || 0 : 0);
    // Counting each kid's fixed chores in `stars` is what evens the day out, and
    // chore count keeps the pool itself even, since a kid with fewer fixed stars
    // has to take more of it to catch up. Only when both are level does the kind
    // spread decide, so table jobs don't all pile on one kid's day without ever
    // costing a star total.
    const candidates = (free.length ? free : seats)
      .slice()
      .sort((a, b) => a.stars - b.stars || a.count - b.count || kindCount(a) - kindCount(b) || Math.random() - 0.5);

    const seat = candidates[0];
    const stars = Number(chore.stars) || 1;
    if (kind) seat.kinds.set(kind, (seat.kinds.get(kind) || 0) + 1);
    chore.done = false;
    chore.doneAt = null;
    chore.periodDone = {};
    chore.periodDoneAt = {};
    seat.kid.chores.push(chore);
    seat.dealt.push(chore);
    seat.count += 1;
    seat.stars += stars;
    seat.held.push(chore);
  }

  // A same-day clash can force a chore onto a kid who is already ahead, which
  // would cost them the even star total. One richest→poorest transfer fixes
  // most of that, but the transfer it needs can be blocked by a clash: if the
  // kid who is behind already has a table job, the extra table job can't go
  // down — and the move that unlocks it can be a sideways one (the floor job
  // moving from the middle kid to the poor one, leaving the totals level, after
  // which the table job can go from the rich kid to the middle one). So this
  // searches instead of making one pass: every dealt job to every kid it
  // doesn't clash with, accepting moves that improve the split or leave it
  // level, for a bounded number of steps. Cost is spread first, then the
  // squared distance from the mean, so a level move only stands while it is
  // making the arrangement more even by the second measure; no move is allowed
  // to make the spread worse, so wherever this stops is no worse than the deal
  // it started from. Fixed chores never move, and removing a dealt chore can't
  // create a clash.
  //
  // A pool can also be bigger than the kinds can hold — eight morning jobs over
  // six kinds — and then no clash-free even split exists at all. So a second
  // pass runs afterwards that may hand a kid a duplicate kind, but only for a
  // move that strictly narrows the spread; it takes no level move and no move
  // that widens the gap. The clash-free pass gets first say and wins ties, so a
  // duplicate is only chosen where it evens the day out. If even that pass
  // can't get the totals to within a star, it is undone: a duplicate kind is
  // not worth buying a day that is still lopsided.
  if (seats.length < 2) return;
  const mean = seats.reduce((sum, seat) => sum + seat.stars, 0) / seats.length;
  const costOf = values => {
    const spread = Math.max(...values) - Math.min(...values);
    const squares = values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
    return [spread, squares];
  };
  const better = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  const noWorse = (a, b) => !better(b, a);
  // Only the seats' star totals and their chore lists matter once the greedy is
  // done: `kinds` and `count` steered the deal and are never read again.
  const snapshot = () => seats.map(seat => ({
    chores: seat.kid.chores.slice(),
    held: seat.held.slice(),
    dealt: seat.dealt.slice(),
    stars: seat.stars,
  }));
  const restore = snap => snap.forEach((saved, i) => {
    const seat = seats[i];
    seat.kid.chores = saved.chores;
    seat.held = saved.held;
    seat.dealt = saved.dealt;
    seat.stars = saved.stars;
  });

  const rebalance = allowDuplicateKind => {
    let cost = costOf(seats.map(seat => seat.stars));
    let sideways = 0;
    const maxSteps = pool.length * seats.length * 2 + seats.length;
    for (let step = 0; step < maxSteps && sideways <= seats.length * 2; step++) {
      let best = null;
      for (const from of seats) {
        for (const chore of from.dealt) {
          const value = Number(chore.stars) || 1;
          for (const to of seats) {
            if (to === from) continue;
            const clash = to.held.some(existing => choresClash(existing, chore));
            if (clash && !allowDuplicateKind) continue;
            const projected = seats.map(seat => seat.stars);
            projected[seats.indexOf(from)] -= value;
            projected[seats.indexOf(to)] += value;
            const next = costOf(projected);
            if (allowDuplicateKind ? next[0] >= cost[0] : !noWorse(next, cost)) continue;
            const tied = best && next[0] === best.cost[0] && next[1] === best.cost[1];
            if (!best || better(next, best.cost) || (tied && best.clash && !clash)) {
              best = { chore, from, to, cost: next, clash };
            }
          }
        }
      }
      if (!best) break;

      const { chore, from, to } = best;
      const value = Number(chore.stars) || 1;
      from.kid.chores.splice(from.kid.chores.indexOf(chore), 1);
      from.dealt.splice(from.dealt.indexOf(chore), 1);
      from.held.splice(from.held.indexOf(chore), 1);
      from.stars -= value;
      to.kid.chores.push(chore);
      to.dealt.push(chore);
      to.held.push(chore);
      to.stars += value;

      sideways = better(best.cost, cost) ? 0 : sideways + 1;
      cost = best.cost;
    }
  };

  rebalance(false);
  const clashFree = snapshot();
  rebalance(true);
  const finalStars = seats.map(seat => seat.stars);
  if (Math.max(...finalStars) - Math.min(...finalStars) > 1) restore(clashFree);
}

function randomizeWeeklyChores({ force = false } = {}) {
  const data = readJSON(FILES.chores, { people: [], upForGrabs: [] });
  const week = toDateStr(getWeekBounds(new Date()).start);
  if (!force && data.lastRandomWeek === week) return { changed: false, week, dealt: 0 };

  const peopleData = readJSON(FILES.people, { people: [] });
  const kidIds = new Set((peopleData.people || [])
    .filter(p => (p.type || (p.id.startsWith('kid') ? 'child' : 'adult')) === 'child')
    .map(p => p.id));
  const kids = (data.people || []).filter(p => kidIds.has(p.id));

  // Nothing to deal out with fewer than two kids, but the week still counts so
  // we don't retry the shuffle every hour.
  const pool = [];
  if (kids.length >= 2) {
    for (const kid of kids) {
      kid.chores = (kid.chores || []).filter(chore => {
        if (!chore.randomPool) return true;
        pool.push(chore);
        return false;
      });
    }
  }

  dealPoolToKids(pool, kids);

  data.lastRandomWeek = week;
  writeJSON(FILES.chores, data);
  return { changed: pool.length > 0, week, dealt: pool.length };
}

app.post('/api/chores/randomize', (req, res) => {
  res.json({ ok: true, ...randomizeWeeklyChores({ force: true }) });
});

cron.schedule('0 * * * *', () => {
  resetChores();
  randomizeWeeklyChores();
});

// ── Auto-reset routines (once per calendar day) ──────────────────────────────

function isSameCalendarDay(a, b) {
  return localDateKey(a) === localDateKey(b);
}

function resetRoutines() {
  const data = readJSON(FILES.routines, { routines: [] });
  const now = new Date();
  let changed = false;

  for (const routine of data.routines) {
    for (const step of routine.steps) {
      if (!step.done || !step.doneAt) continue;
      const doneDate = new Date(step.doneAt);
      if (!isSameCalendarDay(doneDate, now)) {
        step.done = false; step.doneAt = null; changed = true;
      }
    }
  }

  if (changed) writeJSON(FILES.routines, data);
}

cron.schedule('0 * * * *', resetRoutines);

// A timestamped tarball of the data folder, written to BACKUP_DIR — mounted
// from the host, so it is outside the container and outside ./data. Checked
// hourly and written at most once a day, so a container that was down at the
// scheduled minute still gets that day's copy. Only set in docker-compose.yml,
// which keeps `npm test` and a bare `node server.js` from writing backups.
if (process.env.BACKUP_DIR) {
  // Not awaited on purpose: tar runs as a child process, so the API keeps
  // answering while a large photos folder is compressed.
  let backingUp = false;
  const runDailyBackup = async () => {
    if (backingUp) return; // an archive can outlast the hourly tick
    backingUp = true;
    try {
      const made = await backupIfDue();
      if (made) {
        console.log(`[backup] wrote ${made.path} (${made.bytes} bytes)`);
        if (made.pushed) console.log(`[backup] mirrored the archives to ${made.pushed}`);
      }
    } catch (err) {
      console.error(`[backup] failed: ${err.message}`);
    } finally {
      backingUp = false;
    }
  };
  runDailyBackup();
  cron.schedule('0 * * * *', runDailyBackup);
}

// ── Chore rewards migration ──────────────────────────────────────────────────

function migrateChoreRewards() {
  const data = readJSON(FILES.chores, { people: [] });
  let changed = false;

  if (data.upForGrabs === undefined) { data.upForGrabs = []; changed = true; }

  for (const person of data.people) {
    if (person.totalStars === undefined) { person.totalStars = 0; changed = true; }
    if (!person.rewardGoal) { person.rewardGoal = { name: 'Ice cream trip', stars: 20 }; changed = true; }
    if (!person.rewards) { person.rewards = []; changed = true; }
    if (!Array.isArray(person.rewardHistory)) { person.rewardHistory = []; changed = true; }
    if (!Array.isArray(person.pendingRedemptions)) { person.pendingRedemptions = []; changed = true; }
    for (const chore of person.chores) {
      if (chore.stars === undefined) { chore.stars = 1; changed = true; }
      if (!Array.isArray(chore.periods) || chore.periods.length === 0) { chore.periods = ['morning']; changed = true; }
      if (!chore.periodDone || typeof chore.periodDone !== 'object') {
        chore.periodDone = chore.done ? { morning: true } : {};
        changed = true;
      }
      if (!chore.periodDoneAt || typeof chore.periodDoneAt !== 'object') { chore.periodDoneAt = {}; changed = true; }
      if (chore.done && chore.doneAt && chore.periodDone.morning && !chore.periodDoneAt.morning) {
        chore.periodDoneAt.morning = chore.doneAt;
        changed = true;
      }
    }
  }

  if (changed) writeJSON(FILES.chores, data);
}

// ── Meals migration (legacy "week" array → date-keyed "days") ────────────────

const DOW_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function migrateMealsToDays() {
  const data = readJSON(FILES.meals, null);
  if (!data || data.days) return; // already migrated (or nothing to migrate)

  if (Array.isArray(data.week)) {
    const { start } = getWeekBounds(new Date());
    const days = {};
    data.week.forEach((dayEntry, i) => {
      const offset = DOW_NAMES.indexOf(dayEntry.day);
      const d = new Date(start);
      d.setDate(start.getDate() + (offset >= 0 ? offset : i));
      days[toDateStr(d)] = {
        meals: dayEntry.meals || [],
        mealData: dayEntry.mealData || {},
      };
    });
    writeJSON(FILES.meals, { days });
    console.log(`[migrateMeals] migrated ${data.week.length} day(s) from legacy "week" array to date-keyed "days"`);
  } else {
    writeJSON(FILES.meals, { days: {} });
  }
}

// ── Homeschool migration (legacy Mon/Tue/... keyed schedules → date-keyed) ────

const HOMESCHOOL_DOW_OFFSET = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5 };

function migrateHomeschoolToDates() {
  const data = readJSON(FILES.homeschool, null);
  if (!data || !data.schedules) return;

  const hasLegacyDayKeys = Object.values(data.schedules).some(personSchedule =>
    Object.keys(personSchedule || {}).some(key => HOMESCHOOL_DAYS.includes(key))
  );
  if (!hasLegacyDayKeys) return;

  const { start } = getWeekBounds(new Date());
  const migrated = {};
  let count = 0;
  for (const [personId, personSchedule] of Object.entries(data.schedules)) {
    migrated[personId] = {};
    for (const [key, activities] of Object.entries(personSchedule || {})) {
      const offset = HOMESCHOOL_DOW_OFFSET[key];
      const dateKey = offset !== undefined
        ? toDateStr(new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset))
        : key; // already a date key
      migrated[personId][dateKey] = [...(migrated[personId][dateKey] || []), ...activities];
      count += activities.length;
    }
  }
  data.schedules = migrated;
  writeJSON(FILES.homeschool, data);
  console.log(`[migrateHomeschool] migrated ${count} activity(ies) from day-of-week keys to date keys`);
}

// ── Meal library ratings ──────────────────────────────────────────────────────

function computeAverageRating(ratings) {
  if (!ratings || ratings.length === 0) return null;
  const sum = ratings.reduce((a, r) => a + (r.stars || 0), 0);
  return Math.round((sum / ratings.length) * 10) / 10;
}

function migrateMealLibrary() {
  const data = readJSON(FILES.mealLibrary, { meals: [] });
  let changed = false;

  for (const meal of data.meals) {
    if (!meal.ratings) { meal.ratings = []; changed = true; }
    if (meal.averageRating === undefined) { meal.averageRating = computeAverageRating(meal.ratings); changed = true; }
    if (!meal.instructions) { meal.instructions = []; changed = true; }
  }

  if (changed) writeJSON(FILES.mealLibrary, data);
}

function rateMealInLibrary(mealName, stars, note, date, personId) {
  const data = readJSON(FILES.mealLibrary, { meals: [] });
  let meal = data.meals.find(m => m.name.toLowerCase() === (mealName || '').toLowerCase());

  if (!meal) {
    meal = { id: `m${Date.now()}`, name: mealName, sourceUrl: '', sourceName: '', ingredients: [], instructions: [], ratings: [], averageRating: null };
    data.meals.push(meal);
  }
  if (!meal.ratings) meal.ratings = [];

  meal.ratings.push({ date: date || toDateStr(new Date()), stars: Number(stars), note: note || '', personId: personId || null });
  meal.averageRating = computeAverageRating(meal.ratings);

  writeJSON(FILES.mealLibrary, data);
  return meal;
}

// ── Recipe instruction parsing ───────────────────────────────────────────────

function stripHtmlTags(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseInstructionsFromText(text) {
  if (!text) return [];
  const liMatches = [...text.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map(m => stripHtmlTags(m[1])).filter(Boolean);
  if (liMatches.length > 0) return liMatches.map((step, i) => ({ number: i + 1, step }));

  const pMatches = [...text.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map(m => stripHtmlTags(m[1])).filter(Boolean);
  if (pMatches.length > 0) return pMatches.map((step, i) => ({ number: i + 1, step }));

  return text
    .split(/\r?\n+/)
    .map(s => stripHtmlTags(s))
    .filter(Boolean)
    .map((step, i) => ({ number: i + 1, step }));
}

function flattenAnalyzedInstructions(analyzed) {
  if (!Array.isArray(analyzed)) return [];
  const steps = [];
  for (const group of analyzed) {
    for (const st of group.steps || []) {
      if (st && st.step) steps.push(String(st.step).trim());
    }
  }
  return steps.filter(Boolean).map((step, i) => ({ number: i + 1, step }));
}

function parseSchemaInstructions(value) {
  if (!value) return [];
  if (typeof value === 'string') {
    const step = value.trim();
    return step ? [{ number: 1, step }] : [];
  }
  if (Array.isArray(value)) {
    const steps = value.map(item => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object' && item.text) return String(item.text).trim();
      return '';
    }).filter(Boolean);
    return steps.map((step, i) => ({ number: i + 1, step }));
  }
  return [];
}

// ── Routes ────────────────────────────────────────────────────────────────────

// Health
// `ok: true` proves the process answers, which is what Docker's healthcheck
// needs, but not that it can still save anything. So the payload also says
// whether the data folder takes a write (a volume that went read-only or filled
// up shows as unhealthy instead of as chores that stop saving), how much room is
// left on that disk, and when the newest archive in BACKUP_DIR was written — the
// failure you would otherwise notice only when you needed the backup.

function diskFreeMb(dir) {
  try {
    const stats = fs.statfsSync(dir);
    return Math.floor((stats.bavail * stats.bsize) / (1024 * 1024));
  } catch {
    return null; // folder not created yet, or a platform without statfs
  }
}

app.get('/api/health', (req, res) => {
  const { writable: dataWritable } = probeDataDir(DATA_DIR);
  const newest = listBackups()[0]; // newest daily archive, [] when none exist yet
  res.json({
    ok: dataWritable,
    dataWritable,
    diskFreeMb: diskFreeMb(DATA_DIR),
    lastBackupAt: newest ? new Date(newest.mtimeMs).toISOString() : null,
  });
});

// Calendar events
app.get('/api/events', async (req, res) => {
  try {
    const { year, month } = req.query;
    const y = parseInt(year || new Date().getFullYear());
    const m = parseInt(month || new Date().getMonth() + 1) - 1;
    const start = new Date(y, m, 1);
    const end = new Date(y, m + 1, 0, 23, 59, 59);

    const calData = readJSON(FILES.calendars, { sources: [] });
    // A source with no URL was never connected: there's nothing to read, so
    // don't try (that only produced a setup error in the log on every load).
    const enabledSources = calData.sources.filter(s => s.enabled && s.url);
    const googleTokensData = readJSON(FILES.googleTokens, { accounts: [] });

    const icsFeeds = getEnabledIcsFeeds();
    const [caldavResults, googleResults, icsResults] = await Promise.all([
      Promise.all(enabledSources.map(source => fetchCalDAVEvents(source, start, end))),
      Promise.all(googleTokensData.accounts.map(account => fetchGoogleEvents(account, start, end))),
      Promise.all(icsFeeds.map(feed => fetchIcsFeedEvents(feed, start, end))),
    ]);

    const caldavFlat = caldavResults.flat();
    const { events: googleFlat, removed: mergedGoogleDupes } = dedupeGoogleEvents(googleResults.flat());
    const { events: dedupedCaldav, removed } = dedupeCaldavAgainstGoogle(caldavFlat, googleFlat);
    // A subscribed feed often mirrors a calendar that's also connected to
    // Google (the school feed and the school's Google calendar, say) — keep
    // the Google copy, which is the one that can be edited.
    const { events: icsFlat, removed: icsDupes } = dedupeCaldavAgainstGoogle(icsResults.flat(), googleFlat);
    console.log(`[/api/events] ${removed} duplicate event(s) removed (CalDAV vs OAuth), ${icsDupes} feed duplicate(s) removed, ${mergedGoogleDupes} merged into multi-calendar events (Google cross-calendar) for ${y}-${m + 1}`);

    // A connection that failed to load contributes no events, which looks
    // exactly like an empty day on the calendar — so say which ones didn't
    // load, in the same response that carries the events. Ids match the filter
    // chips, so one somebody has switched off doesn't shout.
    const failingSources = [
      ...icsFeeds.map(feed => ({
        id: `ics_${feed.id}`,
        name: feed.name,
        status: icsFeedStatus.get(feed.id),
      })),
      ...enabledSources.map(source => ({
        id: source.id,
        name: source.name || source.id,
        status: caldavSourceStatus.get(source.id),
      })),
      ...googleTokensData.accounts.flatMap(account => getEnabledCalendars(account).map(cal => ({
        id: googleSourceId(account, cal),
        // Name the account as well: two accounts can both call a calendar
        // "Family", and then one line would read as the other's failure.
        name: cal.displayName && account.email && cal.displayName !== account.email
          ? `${cal.displayName} (${account.email})`
          : account.email || cal.displayName || cal.id,
        status: googleCalendarStatus.get(googleSourceId(account, cal)),
      }))),
    ]
      .filter(s => s.status && !s.status.ok)
      .map(s => ({ id: s.id, name: s.name, error: s.status.error || 'Could not read it' }));

    res.json({ events: sortEventsForDisplay([...dedupedCaldav, ...icsFlat, ...googleFlat]), failingSources });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Google OAuth-connected calendars
app.get('/api/auth/google/start', (req, res) => {
  const { clientId, redirectUri } = getGoogleOAuthConfig();
  if (!clientId || !redirectUri) {
    // Without this guard an empty client_id sends the user straight to
    // Google's own generic "invalid_client" error page instead of back to
    // our settings screen, which is a dead end most people won't know how
    // to recover from.
    return res.redirect(`${GOOGLE_DASHBOARD_URL}?googleAuthError=missing_config`);
  }

  const oauth2Client = createGoogleOAuthClient();
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: [GOOGLE_CALENDAR_SCOPE, 'https://www.googleapis.com/auth/userinfo.email'],
  });
  res.redirect(url);
});

// Google OAuth client config (Client ID/Secret/redirect URI), editable from
// the Connected Accounts settings screen instead of requiring a .env edit +
// container restart.
app.get('/api/google-oauth-config', (req, res) => {
  const cfg = getGoogleOAuthConfig();
  res.json({
    clientId: cfg.clientId,
    hasClientSecret: !!cfg.clientSecret,
    redirectUri: cfg.redirectUri,
  });
});

app.post('/api/google-oauth-config', (req, res) => {
  const { clientId, clientSecret, redirectUri } = req.body;
  const existing = readJSON(FILES.googleOAuthConfig, {});
  const next = {
    clientId: clientId !== undefined ? clientId.trim() : (existing.clientId || ''),
    // Only overwrite the secret if a new one was actually typed — the
    // frontend never receives the saved secret back, so an empty submit
    // means "leave it alone", not "clear it".
    clientSecret: clientSecret ? clientSecret.trim() : (existing.clientSecret || ''),
    redirectUri: redirectUri !== undefined ? redirectUri.trim() : (existing.redirectUri || ''),
  };
  writeJSON(FILES.googleOAuthConfig, next);
  res.json({ ok: true, clientId: next.clientId, hasClientSecret: !!next.clientSecret, redirectUri: next.redirectUri });
});

app.get('/api/auth/google/callback', async (req, res) => {
  try {
    const { code } = req.query;
    if (!code) return res.status(400).send('Missing authorization code');

    const oauth2Client = createGoogleOAuthClient();
    const { tokens } = await oauth2Client.getToken(code);

    // Saving a grant without the calendar scope would report a success the
    // calendar can never live up to ("connected", then every read 403s). Send
    // the user back to the settings screen instead. Google returns exactly the
    // scopes it granted; an absent list means the response didn't say, so it is
    // left alone rather than blocking a sign-in that does work.
    if (tokens.scope && !tokens.scope.split(/\s+/).includes(GOOGLE_CALENDAR_SCOPE)) {
      console.error(`Google OAuth callback: calendar scope not granted (got: ${tokens.scope})`);
      return res.redirect(`${GOOGLE_DASHBOARD_URL}?googleAuthError=missing_calendar_scope`);
    }

    oauth2Client.setCredentials(tokens);

    const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
    const { data: userInfo } = await oauth2.userinfo.get();
    const email = userInfo.email;

    const tokensData = readJSON(FILES.googleTokens, { accounts: [] });
    let account = tokensData.accounts.find(a => a.email === email);
    if (account) {
      account.accessToken = tokens.access_token;
      if (tokens.refresh_token) account.refreshToken = tokens.refresh_token;
      account.expiryDate = tokens.expiry_date;
      // Signing in again is the cure, so the warning goes away with it.
      account.needsReconnect = false;
    } else {
      account = {
        id: `g${Date.now()}`,
        email,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiryDate: tokens.expiry_date,
        color: GOOGLE_ACCOUNT_COLORS[tokensData.accounts.length % GOOGLE_ACCOUNT_COLORS.length],
      };
      tokensData.accounts.push(account);
    }
    writeJSON(FILES.googleTokens, tokensData);

    res.redirect(`${GOOGLE_DASHBOARD_URL}?connected=google`);
  } catch (err) {
    console.error('Google OAuth callback error:', err.message);
    res.status(500).send('Google authorization failed');
  }
});

app.get('/api/auth/google/accounts', (req, res) => {
  const data = readJSON(FILES.googleTokens, { accounts: [] });
  const safe = data.accounts.map(({ id, email, color, needsReconnect }) => ({ id, email, color, needsReconnect: !!needsReconnect }));
  res.json({ accounts: safe });
});

app.delete('/api/auth/google/accounts/:id', (req, res) => {
  const data = readJSON(FILES.googleTokens, { accounts: [] });
  data.accounts = data.accounts.filter(a => a.id !== req.params.id);
  writeJSON(FILES.googleTokens, data);
  res.json({ ok: true });
});

app.get('/api/google-events', async (req, res) => {
  try {
    const { year, month } = req.query;
    const y = parseInt(year || new Date().getFullYear());
    const m = parseInt(month || new Date().getMonth() + 1) - 1;
    const start = new Date(y, m, 1);
    const end = new Date(y, m + 1, 0, 23, 59, 59);

    const tokensData = readJSON(FILES.googleTokens, { accounts: [] });
    const allEvents = await Promise.all(tokensData.accounts.map(account => fetchGoogleEvents(account, start, end)));
    res.json({ events: allEvents.flat() });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/google-events/calendars', async (req, res) => {
  try {
    const { accountId } = req.query;
    if (!accountId) return res.status(400).json({ error: 'Missing accountId' });

    const tokensData = readJSON(FILES.googleTokens, { accounts: [] });
    const account = tokensData.accounts.find(a => a.id === accountId);
    if (!account) return res.status(404).json({ error: 'Google account not found' });

    const oauth2Client = await getFreshGoogleClient(account);
    const calendar = google.calendar({ version: 'v3', auth: oauth2Client });
    const response = await calendar.calendarList.list();
    const items = response.data.items || [];

    // Merge in whatever this account has already saved (enabled/displayName/
    // color/order) so the picker reflects prior choices instead of resetting
    // to Google's defaults every time it's opened. A calendar with no saved
    // entry yet defaults to disabled — except the primary calendar, which
    // matches the pre-picker behavior of always including it.
    const saved = {};
    (account.calendars || []).forEach(c => { saved[c.id] = c; });

    const calendars = items
      .map((cal, i) => {
        const existing = saved[cal.id];
        return {
          id: cal.id,
          summary: cal.summary,
          primary: !!cal.primary,
          enabled: existing ? existing.enabled !== false : !!cal.primary,
          displayName: existing?.displayName ?? cal.summary,
          color: existing?.color || cal.backgroundColor || '#3b82f6',
          order: existing?.order ?? i,
        };
      })
      .sort((a, b) => a.order - b.order);

    res.json({ calendars });
  } catch (err) {
    const message = googleErrorText(err);
    console.error('Google calendarList error:', message);
    res.status(500).json({ error: message });
  }
});

app.post('/api/google-events/calendars', (req, res) => {
  const { accountId, calendars } = req.body;
  if (!accountId) return res.status(400).json({ error: 'Missing accountId' });
  if (!Array.isArray(calendars)) return res.status(400).json({ error: 'Missing calendars' });

  const tokensData = readJSON(FILES.googleTokens, { accounts: [] });
  const account = tokensData.accounts.find(a => a.id === accountId);
  if (!account) return res.status(404).json({ error: 'Google account not found' });

  account.calendars = calendars.map((c, i) => ({
    id: c.id,
    enabled: !!c.enabled,
    displayName: (c.displayName || '').trim() || c.id,
    color: c.color || '#3b82f6',
    order: Number.isFinite(c.order) ? c.order : i,
  }));
  writeJSON(FILES.googleTokens, tokensData);

  res.json({ ok: true, calendars: account.calendars });
});

app.post('/api/google-events/create', async (req, res) => {
  try {
    const { accountId, calendarId, title, startDateTime, endDateTime, allDay, recurrence, description, location } = req.body;
    if (!accountId) return res.status(400).json({ error: 'Missing accountId' });
    if (!title) return res.status(400).json({ error: 'Missing title' });
    if (!startDateTime || !endDateTime) return res.status(400).json({ error: 'Missing startDateTime/endDateTime' });

    const tokensData = readJSON(FILES.googleTokens, { accounts: [] });
    const account = tokensData.accounts.find(a => a.id === accountId);
    if (!account) return res.status(404).json({ error: 'Google account not found' });

    const oauth2Client = await getFreshGoogleClient(account);
    const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

    const eventBody = {
      summary: title,
      description: description || '',
      location: location || '',
    };

    if (allDay) {
      eventBody.start = { date: startDateTime.slice(0, 10) };
      eventBody.end = { date: endDateTime.slice(0, 10) };
    } else {
      eventBody.start = { dateTime: startDateTime, timeZone: APP_TIMEZONE };
      eventBody.end = { dateTime: endDateTime, timeZone: APP_TIMEZONE };
    }

    if (recurrence) eventBody.recurrence = [recurrence];

    const response = await calendar.events.insert({
      calendarId: calendarId || 'primary',
      requestBody: eventBody,
    });

    res.json({ ok: true, event: response.data });
  } catch (err) {
    const message = googleErrorText(err);
    console.error('Google event create error:', message);
    res.status(500).json({ error: message });
  }
});

app.post('/api/google-events/update', async (req, res) => {
  try {
    const { accountId, calendarId, eventId, title, startDateTime, endDateTime, allDay, description, location } = req.body;
    if (!accountId) return res.status(400).json({ error: 'Missing accountId' });
    if (!eventId) return res.status(400).json({ error: 'Missing eventId' });
    if (!title) return res.status(400).json({ error: 'Missing title' });
    if (!startDateTime || !endDateTime) return res.status(400).json({ error: 'Missing startDateTime/endDateTime' });

    const tokensData = readJSON(FILES.googleTokens, { accounts: [] });
    const account = tokensData.accounts.find(a => a.id === accountId);
    if (!account) return res.status(404).json({ error: 'Google account not found' });

    const oauth2Client = await getFreshGoogleClient(account);
    const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

    const eventBody = {
      summary: title,
      description: description || '',
      location: location || '',
    };

    if (allDay) {
      eventBody.start = { date: startDateTime.slice(0, 10) };
      eventBody.end = { date: endDateTime.slice(0, 10) };
    } else {
      eventBody.start = { dateTime: startDateTime, timeZone: APP_TIMEZONE };
      eventBody.end = { dateTime: endDateTime, timeZone: APP_TIMEZONE };
    }

    const response = await calendar.events.patch({
      calendarId: calendarId || 'primary',
      eventId,
      requestBody: eventBody,
    });

    res.json({ ok: true, event: response.data });
  } catch (err) {
    const message = googleErrorText(err);
    console.error('Google event update error:', message);
    res.status(500).json({ error: message });
  }
});

app.delete('/api/google-events/:accountId/:calendarId/:eventId', async (req, res) => {
  try {
    const { accountId, calendarId, eventId } = req.params;

    const tokensData = readJSON(FILES.googleTokens, { accounts: [] });
    const account = tokensData.accounts.find(a => a.id === accountId);
    if (!account) return res.status(404).json({ error: 'Google account not found' });

    const oauth2Client = await getFreshGoogleClient(account);
    const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

    await calendar.events.delete({
      calendarId,
      eventId,
    });

    res.json({ ok: true });
  } catch (err) {
    const message = googleErrorText(err);
    console.error('Google event delete error:', message);
    res.status(500).json({ error: message });
  }
});

// Calendar sources
app.get('/api/calendars', (req, res) => {
  const data = readJSON(FILES.calendars, { sources: [] });
  const peopleData = readJSON(FILES.people, { people: [] });
  const nameById = {};
  (peopleData.people || []).forEach(p => { nameById[p.id] = p.name; });
  // Don't expose passwords; say whether one is saved instead. A saved name is
  // the one to keep — a person's name only fills in where a source has none,
  // or renaming a calendar here would be undone on the next load.
  const safe = (data.sources || []).map(({ password, ...rest }) => ({
    ...rest,
    ...(!rest.name && nameById[rest.id] ? { name: nameById[rest.id] } : {}),
    hasPassword: Boolean(password),
    status: caldavSourceStatus.get(rest.id) || null,
  }));
  res.json({ sources: safe });
});

// Filter-chip list for the Calendar page: one chip per enabled calendar
// across every connected Google account, ordered to match the drag order
// set in Edit > Calendar. Reuses getEnabledCalendars so the chip id always
// matches the `source` field fetchGoogleEvents actually tags events with —
// no separate id-construction logic to drift out of sync.
app.get('/api/calendar-chips', (req, res) => {
  const tokensData = readJSON(FILES.googleTokens, { accounts: [] });
  const chips = [];
  tokensData.accounts.forEach(account => {
    getEnabledCalendars(account).forEach(cal => {
      chips.push({
        id: `google_${account.id}_${cal.id}`,
        name: cal.displayName || cal.id,
        color: cal.color || account.color,
        order: cal.order ?? 0,
      });
    });
  });
  // Subscribed feeds get chips too — that's what puts them in the filter row
  // and lets them be hidden/soloed like any connected calendar. Ordered after
  // the Google calendars so an existing setup's chip order doesn't shift.
  getEnabledIcsFeeds().forEach((feed, i) => {
    chips.push({ id: `ics_${feed.id}`, name: feed.name, color: feed.color, order: 1000 + i });
  });
  chips.sort((a, b) => a.order - b.order);
  res.json({ sources: chips });
});

app.post('/api/calendars', (req, res) => {
  const data = readJSON(FILES.calendars, { sources: [] });
  const { id, name, color, url, username, password } = req.body;
  const source = { id: id || Date.now().toString(), name, color, url, username, password, enabled: true };
  data.sources.push(source);
  writeJSON(FILES.calendars, data);
  const { password: savedPassword, ...rest } = source;
  res.json({ ok: true, source: { ...rest, hasPassword: Boolean(savedPassword), status: null } });
});

// Must come before the /:id routes, or "refresh" would be read as an id.
// CalDAV isn't cached, so this is just a read — the point is to hand the
// Manage card each source's result without waiting for the Calendar to load.
app.post('/api/calendars/refresh', async (req, res) => {
  const sources = (readJSON(FILES.calendars, { sources: [] }).sources || [])
    .filter(source => source.enabled && source.url);
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
  await Promise.all(sources.map(source => fetchCalDAVEvents(source, start, end)));
  res.json({ ok: true, statuses: Object.fromEntries(caldavSourceStatus) });
});

app.post('/api/calendars/:id', (req, res) => {
  const data = readJSON(FILES.calendars, { sources: [] });
  const source = (data.sources || []).find(s => s.id === req.params.id);
  if (!source) return res.status(404).json({ error: 'No such calendar source' });
  const { name, url, username, password, color, enabled } = req.body;
  if (typeof name === 'string' && name.trim()) source.name = name.trim();
  if (typeof url === 'string') source.url = url.trim();
  if (typeof username === 'string') source.username = username.trim();
  // A blank password means keep the saved one: the page never receives it.
  if (typeof password === 'string' && password !== '') source.password = password;
  if (typeof color === 'string') source.color = color;
  if (typeof enabled === 'boolean') source.enabled = enabled;
  writeJSON(FILES.calendars, data);
  const { password: savedPassword, ...rest } = source;
  res.json({
    ok: true,
    source: {
      ...rest,
      hasPassword: Boolean(savedPassword),
      status: caldavSourceStatus.get(source.id) || null,
    },
  });
});

app.delete('/api/calendars/:id', (req, res) => {
  const data = readJSON(FILES.calendars, { sources: [] });
  const before = (data.sources || []).length;
  data.sources = (data.sources || []).filter(s => s.id !== req.params.id);
  if (data.sources.length === before) return res.status(404).json({ error: 'No such calendar source' });
  writeJSON(FILES.calendars, data);
  caldavSourceStatus.delete(req.params.id);
  res.json({ ok: true });
});

// Read-only calendar subscriptions (.ics / webcal URLs)
app.get('/api/ics-feeds', (req, res) => {
  const data = readJSON(FILES.icsFeeds, { feeds: [] });
  res.json({
    feeds: (data.feeds || []).map(feed => ({ ...feed, status: icsFeedStatus.get(feed.id) || null })),
  });
});

// Must come before the /:id route, or "refresh" would be read as an id.
// Reads every feed now rather than just dropping the cache, so the Manage card
// can report what each URL actually did.
app.post('/api/ics-feeds/refresh', async (req, res) => {
  icsFeedCache.clear();
  const feeds = (readJSON(FILES.icsFeeds, { feeds: [] }).feeds || []).filter(f => f.url);
  await Promise.all(feeds.map(async feed => {
    try {
      await readFeed(feed, true);
    } catch (err) {
      recordFeedFailure(feed, err);
    }
  }));
  res.json({ ok: true, statuses: Object.fromEntries(icsFeedStatus) });
});

app.post('/api/ics-feeds', (req, res) => {
  const { name, color } = req.body;
  const url = normalizeFeedUrl(req.body.url);
  if (!String(name || '').trim() || !url) {
    return res.status(400).json({ error: 'A name and a calendar URL are required' });
  }
  if (!/^https?:\/\//i.test(url)) {
    return res.status(400).json({ error: 'URL must start with http://, https:// or webcal://' });
  }
  const data = readJSON(FILES.icsFeeds, { feeds: [] });
  data.feeds = data.feeds || [];
  const feed = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: String(name).trim(),
    url,
    color: color || ICS_FEED_COLORS[data.feeds.length % ICS_FEED_COLORS.length],
    enabled: true,
  };
  data.feeds.push(feed);
  writeJSON(FILES.icsFeeds, data);
  icsFeedCache.delete(feed.id);
  res.json({ ok: true, feed });
});

app.post('/api/ics-feeds/:id', (req, res) => {
  const data = readJSON(FILES.icsFeeds, { feeds: [] });
  const feed = (data.feeds || []).find(f => f.id === req.params.id);
  if (!feed) return res.status(404).json({ error: 'Feed not found' });
  const { name, color, enabled } = req.body;
  if (name !== undefined) feed.name = String(name).trim() || feed.name;
  if (color !== undefined) feed.color = color;
  if (enabled !== undefined) feed.enabled = !!enabled;
  if (req.body.url !== undefined) {
    const url = normalizeFeedUrl(req.body.url);
    if (!/^https?:\/\//i.test(url)) {
      return res.status(400).json({ error: 'URL must start with http://, https:// or webcal://' });
    }
    feed.url = url;
    icsFeedCache.delete(feed.id);
  }
  writeJSON(FILES.icsFeeds, data);
  res.json({ ok: true, feed });
});

app.delete('/api/ics-feeds/:id', (req, res) => {
  const data = readJSON(FILES.icsFeeds, { feeds: [] });
  const next = (data.feeds || []).filter(f => f.id !== req.params.id);
  writeJSON(FILES.icsFeeds, { ...data, feeds: next });
  icsFeedCache.delete(req.params.id);
  res.json({ ok: true });
});

// Weather (Open-Meteo, no API key needed)
function getWeatherLocation() {
  const stored = readJSON(FILES.weatherLocation, DEFAULT_WEATHER_LOCATION);
  return {
    lat: stored.lat ?? process.env.WEATHER_LAT ?? '40.7128',
    lon: stored.lon ?? process.env.WEATHER_LON ?? '-74.0060',
    label: stored.label || process.env.WEATHER_LOCATION_LABEL || '',
  };
}

app.get('/api/weather', async (req, res) => {
  try {
    const { lat, lon, label } = getWeatherLocation();
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weathercode,windspeed_10m,relative_humidity_2m&daily=temperature_2m_max,temperature_2m_min,weathercode,sunrise,sunset&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=6`;
    const r = await fetch(url);
    const data = await r.json();
    res.json({ ...data, location: label });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const US_STATE_ABBR = {
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA',
  Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE', Florida: 'FL', Georgia: 'GA',
  Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA',
  Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD',
  Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO',
  Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ',
  'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH',
  Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC',
  'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT',
  Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY',
  'District of Columbia': 'DC',
};

function geocodeLabel(place) {
  if (place.country === 'United States' && US_STATE_ABBR[place.admin1]) {
    return [place.name, US_STATE_ABBR[place.admin1]].filter(Boolean).join(', ');
  }
  return [place.name, place.admin1, place.country].filter(Boolean).join(', ');
}

app.get('/api/weather/geocode', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.status(400).json({ error: 'Missing search query' });
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=en&format=json`;
    const r = await fetch(url);
    const data = await r.json();
    const results = (data.results || []).map(place => ({
      label: geocodeLabel(place),
      lat: place.latitude,
      lon: place.longitude,
    }));
    res.json({ results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/settings/weather-location', (req, res) => {
  res.json(readJSON(FILES.weatherLocation, DEFAULT_WEATHER_LOCATION));
});

app.post('/api/settings/weather-location', (req, res) => {
  const { lat, lon, label } = req.body;
  const settings = {
    lat: typeof lat === 'number' ? lat : null,
    lon: typeof lon === 'number' ? lon : null,
    label: typeof label === 'string' ? label : '',
  };
  writeJSON(FILES.weatherLocation, settings);
  res.json({ ok: true, settings });
});

// Tides (NOAA CO-OPS, no API key needed). Configure your own beaches/stations
// via the TIDE_BEACHES env var (JSON array of { id, name, station }) — find
// station IDs at https://tidesandcurrents.noaa.gov/map/. Falls back to a
// couple of well-known public stations if unset.
function loadTideBeaches() {
  if (process.env.TIDE_BEACHES) {
    try { return JSON.parse(process.env.TIDE_BEACHES); } catch { /* fall through to default */ }
  }
  return [
    { id: 'battery-park', name: 'Battery Park, NY', station: '8518750' },
    { id: 'santa-monica', name: 'Santa Monica, CA', station: '9410840' },
  ];
}
const TIDE_BEACHES = loadTideBeaches();
const TIDE_CACHE_MS = 3 * 60 * 60 * 1000; // predictions don't change intraday
const tideCache = new Map(); // station -> { fetchedAt, events }

function noaaDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

async function getStationEvents(station) {
  const cached = tideCache.get(station);
  if (cached && Date.now() - cached.fetchedAt < TIDE_CACHE_MS) return cached.events;

  const begin = new Date(); begin.setDate(begin.getDate() - 1);
  const end = new Date(); end.setDate(end.getDate() + 3);
  const url = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&application=family-dashboard&begin_date=${noaaDateStr(begin)}&end_date=${noaaDateStr(end)}&datum=MLLW&station=${station}&time_zone=lst_ldt&units=english&interval=hilo&format=json`;
  const r = await fetch(url);
  const data = await r.json();
  if (data.error) throw new Error(data.error.message || 'NOAA tide fetch failed');

  const events = (data.predictions || []).map(p => ({
    time: p.t.replace(' ', 'T'),
    type: p.type === 'H' ? 'high' : 'low',
    height: parseFloat(p.v),
  }));
  tideCache.set(station, { fetchedAt: Date.now(), events });
  return events;
}

app.get('/api/tides', async (req, res) => {
  const now = new Date();
  const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const stations = [...new Set(TIDE_BEACHES.map(b => b.station))];

  const eventsByStation = {};
  await Promise.all(stations.map(async station => {
    try {
      eventsByStation[station] = await getStationEvents(station);
    } catch (err) {
      console.error(`Tide fetch failed for station ${station}:`, err.message);
      eventsByStation[station] = null;
    }
  }));

  const beaches = TIDE_BEACHES.map(b => {
    const events = eventsByStation[b.station];
    if (!events) return { id: b.id, name: b.name, station: b.station, error: 'Unavailable' };

    // All high/low events in the next 24 hours (not just the next 2).
    const next24h = events.filter(e => {
      const t = new Date(e.time);
      return t >= now && t <= in24h;
    });
    const state = next24h[0] ? (next24h[0].type === 'high' ? 'rising' : 'falling') : null;

    return { id: b.id, name: b.name, station: b.station, state, events: next24h };
  });

  res.json({ beaches });
});

// Chores
app.get('/api/chores', (req, res) => {
  const data = readJSON(FILES.chores, { people: [] });
  // Expire old waiting requests while the board is read, so their stars come
  // back and the kid sees a note even if no grown-up ever answers.
  if (expireRewardRequests(data).length) writeJSON(FILES.chores, data);
  const peopleData = readJSON(FILES.people, { people: [] });
  const metaById = {};
  (peopleData.people || []).forEach(p => { metaById[p.id] = { name: p.name, color: p.color, type: p.type || (p.id === 'family' ? 'group' : (p.id.startsWith('kid') ? 'child' : 'adult')), photoUrl: personPhotoUrl(p) }; });
  const people = (data.people || []).map(p => metaById[p.id] ? { ...p, ...metaById[p.id] } : p);
  // Each person carries the live streak the Achievements tab reads, so the board
  // can show a child how close they are to the next locked badge.
  const pause = readJSON(FILES.generalSettings, DEFAULT_GENERAL_SETTINGS).chorePause;
  const today = localDateKey(new Date());
  for (const person of people) person.currentStreak = liveChoreStreak(person, today, pause);
  res.json({ ...data, people });
});

app.post('/api/chores/toggle', (req, res) => {
  const { personId, choreId, period = 'morning' } = req.body;
  const validPeriods = ['morning', 'afternoon', 'nightly'];
  if (!validPeriods.includes(period)) return res.status(400).json({ error: 'Invalid chore period' });
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const chore = person.chores.find(c => c.id === choreId);
  if (!chore) return res.status(404).json({ error: 'Chore not found' });
  const periods = Array.isArray(chore.periods) && chore.periods.length
    ? chore.periods : ['morning'];
  chore.periods = periods;
  if (!chore.periodDone || typeof chore.periodDone !== 'object') {
    chore.periodDone = {};
    // Preserve a legacy once-a-day completion as a completed morning occurrence.
    if (chore.done) chore.periodDone.morning = true;
  }
  const wasDone = !!chore.periodDone[period];
  chore.periodDone[period] = !wasDone;
  chore.periodDoneAt = chore.periodDoneAt || {};
  chore.periodDoneAt[period] = wasDone ? null : new Date().toISOString();
  chore.done = periods.every(p => !!chore.periodDone[p]);
  chore.doneAt = chore.done ? new Date().toISOString() : null;

  // Finishing every daily chore they have earns one celebration a day — not one
  // per re-tick, not from a weekly chore, and not from an up-for-grabs claim
  // (that's a separate list). The date is kept on the person so a reload, or a
  // second display watching the same board, can't fire it twice.
  const dailyChores = person.chores.filter(c => c.reset === 'daily');
  // The card names the number of rows the board shows for daily chores — one
  // per period, so a chore in two periods counts twice. Counting bare chores
  // made the card disagree with the chart it just congratulated them on.
  const dailyTotal = dailyChores.reduce((total, c) => total + chorePeriods(c).length, 0);
  const today = localDateKey(new Date());
  const allDailyDone = dailyChores.length > 0
    && dailyChores.every(c => chorePeriods(c).every(p => !!c.periodDone[p]));
  // Manage → General can switch the card off; while it's off the day isn't
  // marked as celebrated, so switching it back on mid-day still works.
  const generalSettings = readJSON(FILES.generalSettings, DEFAULT_GENERAL_SETTINGS);
  const celebrateEnabled = generalSettings.showChoreCelebration !== false;
  // Nothing fires while the household is paused, and the day isn't recorded, so
  // the streak simply waits for them to come back.
  const pause = generalSettings.chorePause;
  const pausedToday = isPausedDay(today, pause);
  // Builds before the streak existed only kept the last celebrated day, so fold
  // that single date into the history rather than dropping it.
  const celebrated = Array.isArray(person.celebrationDates)
    ? person.celebrationDates
    : (person.celebrationOn ? [person.celebrationOn] : []);
  let celebrate = false;
  let streak = 0;
  let newBadge = null;
  if (!wasDone && chore.reset === 'daily' && allDailyDone && celebrateEnabled && !pausedToday
    && !celebrated.includes(today) && isChildPerson(personId)) {
    // Count the streak before trimming the history: a streak longer than the
    // window would otherwise be cut down to the window and never reach 100.
    const datesWithToday = [...celebrated, today];
    celebrate = true;
    streak = nextStreak(person, datesWithToday, today, pause);
    const previousStreak = person.choreStreak && Number.isFinite(person.choreStreak.count)
      ? person.choreStreak.count : 0;
    person.choreStreak = { count: streak, last: today };
    person.celebrationDates = datesWithToday.slice(-CELEBRATION_HISTORY_DAYS);
    delete person.celebrationOn;
    // Every badge counts the separate runs that reached its target. A run adds
    // one each time it crosses a target; a held badge with no stored count
    // (data from before counts were kept) starts at one, and a run that reaches
    // a target it never scored (data seeded mid-run) is owed one too.
    const badges = Array.isArray(person.choreBadges) ? [...person.choreBadges] : [];
    const counts = badgeCounts(person);
    for (const days of CHORE_BADGE_DAYS) {
      if (streak < days) continue;
      const crossed = previousStreak < days;
      const owed = !badges.includes(days);
      if (!crossed && !owed) continue;
      counts[days] += 1;
      newBadge = days;
      if (owed) badges.push(days);
    }
    // Prestige counts completed 100-day runs the same way: earned when the
    // streak crosses 100, not on every day past it, so a break costs the run
    // but not the star.
    if (streak >= CHORE_PRESTIGE_DAYS && previousStreak < CHORE_PRESTIGE_DAYS) {
      counts[CHORE_PRESTIGE_DAYS] += 1;
      newBadge = CHORE_PRESTIGE_DAYS;
      if (!badges.includes(CHORE_PRESTIGE_DAYS)) badges.push(CHORE_PRESTIGE_DAYS);
    }
    person.choreBadges = badges.sort((a, b) => a - b);
    person.choreBadgeCounts = Object.fromEntries(CHORE_BADGE_DAYS.map(days => [days, counts[days]]));
    person.chorePrestige = counts[CHORE_PRESTIGE_DAYS];
  }

  // Whole house: the last child with daily chores just finished. Decided here
  // rather than in the client so both displays agree, and kept separate from the
  // per-child card so each child still gets their own moment first.
  let houseCelebrate = false;
  let houseNames = [];
  if (celebrateEnabled && !pausedToday && data.houseCelebrationOn !== today) {
    const children = dailyChoreChildren(data, readJSON(FILES.people, { people: [] }));
    if (children.length > 1 && children.every(c => c.done)) {
      data.houseCelebrationOn = today;
      houseCelebrate = true;
      houseNames = children.map(c => c.name);
    }
  }

  const stars = chore.stars || 1;
  if (person.totalStars === undefined) person.totalStars = 0;
  person.totalStars = wasDone
    ? Math.max(0, person.totalStars - stars)
    : person.totalStars + stars;

  writeJSON(FILES.chores, data);
  res.json({ ok: true, done: !!chore.periodDone[period], periodDone: chore.periodDone, choreDone: chore.done, totalStars: person.totalStars, celebrate, streak, newBadge, prestige: person.chorePrestige || 0, badgeCounts: badgeCounts(person), choreBadges: person.choreBadges || [], dailyTotal, houseCelebrate, houseNames });
});

app.post('/api/chores/set-person-hidden', (req, res) => {
  const { personId, hidden } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  person.hidden = !!hidden;
  writeJSON(FILES.chores, data);
  res.json({ ok: true, hidden: person.hidden });
});

app.post('/api/chores/add', (req, res) => {
  const { personId, name, emoji, reset, periods } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const newChore = { id: `c${Date.now()}`, name, emoji: emoji || '✅', reset: reset || 'weekly', periods: Array.isArray(periods) && periods.length ? periods : ['morning'], periodDone: {}, periodDoneAt: {}, done: false, doneAt: null, stars: 1 };
  person.chores.push(newChore);
  writeJSON(FILES.chores, data);
  res.json({ ok: true, chore: newChore });
});

app.post('/api/chores/edit', (req, res) => {
  const { personId, choreId, name, emoji, reset, periods, randomPool } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const chore = person.chores.find(c => c.id === choreId);
  if (!chore) return res.status(404).json({ error: 'Chore not found' });
  if (name !== undefined) chore.name = name;
  if (emoji !== undefined) chore.emoji = emoji;
  if (reset !== undefined) chore.reset = reset;
  if (randomPool !== undefined) chore.randomPool = !!randomPool;
  if (periods !== undefined) {
    chore.periods = Array.isArray(periods) && periods.length ? periods : ['morning'];
    chore.periodDone = Object.fromEntries(chore.periods.filter(p => chore.periodDone?.[p]).map(p => [p, true]));
    chore.periodDoneAt = Object.fromEntries(chore.periods.filter(p => chore.periodDoneAt?.[p]).map(p => [p, chore.periodDoneAt[p]]));
    chore.done = chore.periods.every(p => !!chore.periodDone[p]);
    chore.doneAt = chore.done ? new Date().toISOString() : null;
  }
  writeJSON(FILES.chores, data);
  res.json({ ok: true, chore });
});

app.post('/api/chores/reorder', (req, res) => {
  const { personId, choreIds } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const byId = Object.fromEntries(person.chores.map(c => [c.id, c]));
  const reordered = choreIds.map(id => byId[id]).filter(Boolean);
  const missing = person.chores.filter(c => !choreIds.includes(c.id));
  person.chores = [...reordered, ...missing];
  writeJSON(FILES.chores, data);
  res.json({ ok: true, chores: person.chores });
});

// Up for grabs chores (registered before the generic :personId/:choreId route below,
// since Express matches routes in registration order and both shapes have 2 segments)
app.get('/api/chores/up-for-grabs', (req, res) => {
  const data = readJSON(FILES.chores, { people: [], upForGrabs: [] });
  res.json({ upForGrabs: data.upForGrabs || [] });
});

app.post('/api/chores/up-for-grabs/add', (req, res) => {
  const { name, emoji, stars, reset } = req.body;
  const data = readJSON(FILES.chores, { people: [], upForGrabs: [] });
  if (!data.upForGrabs) data.upForGrabs = [];
  const chore = {
    id: `u${Date.now()}`,
    name,
    emoji: emoji || '⭐',
    stars: Number(stars) || 1,
    reset: reset || 'weekly',
    done: false,
    doneAt: null,
    doneBy: null,
  };
  data.upForGrabs.push(chore);
  writeJSON(FILES.chores, data);
  res.json({ ok: true, chore });
});

app.post('/api/chores/up-for-grabs/edit', (req, res) => {
  const { choreId, name, emoji, reset } = req.body;
  const data = readJSON(FILES.chores, { people: [], upForGrabs: [] });
  const chore = (data.upForGrabs || []).find(c => c.id === choreId);
  if (!chore) return res.status(404).json({ error: 'Chore not found' });
  if (name !== undefined) chore.name = name;
  if (emoji !== undefined) chore.emoji = emoji;
  if (reset !== undefined) chore.reset = reset;
  writeJSON(FILES.chores, data);
  res.json({ ok: true, chore });
});

app.post('/api/chores/up-for-grabs/reorder', (req, res) => {
  const { choreIds } = req.body;
  const data = readJSON(FILES.chores, { people: [], upForGrabs: [] });
  const list = data.upForGrabs || [];
  const byId = Object.fromEntries(list.map(c => [c.id, c]));
  const reordered = choreIds.map(id => byId[id]).filter(Boolean);
  const missing = list.filter(c => !choreIds.includes(c.id));
  data.upForGrabs = [...reordered, ...missing];
  writeJSON(FILES.chores, data);
  res.json({ ok: true, upForGrabs: data.upForGrabs });
});

app.post('/api/chores/up-for-grabs/claim', (req, res) => {
  const { choreId, personId } = req.body;
  const data = readJSON(FILES.chores, { people: [], upForGrabs: [] });
  const chore = (data.upForGrabs || []).find(c => c.id === choreId);
  if (!chore) return res.status(404).json({ error: 'Chore not found' });
  if (chore.done) return res.status(400).json({ error: 'Already claimed' });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });

  chore.done = true;
  chore.doneAt = new Date().toISOString();
  chore.doneBy = personId;

  if (person.totalStars === undefined) person.totalStars = 0;
  person.totalStars += (chore.stars || 1);

  writeJSON(FILES.chores, data);
  res.json({ ok: true, chore, totalStars: person.totalStars });
});

app.post('/api/chores/up-for-grabs/unclaim', (req, res) => {
  const { choreId } = req.body;
  const data = readJSON(FILES.chores, { people: [], upForGrabs: [] });
  const chore = (data.upForGrabs || []).find(c => c.id === choreId);
  if (!chore) return res.status(404).json({ error: 'Chore not found' });
  if (!chore.done) return res.status(400).json({ error: 'Not claimed' });

  const person = data.people.find(p => p.id === chore.doneBy);
  if (person) {
    person.totalStars = Math.max(0, (person.totalStars || 0) - (chore.stars || 1));
  }

  chore.done = false;
  chore.doneAt = null;
  chore.doneBy = null;

  writeJSON(FILES.chores, data);
  res.json({ ok: true, chore, personId: person ? person.id : null, totalStars: person ? person.totalStars : null });
});

app.post('/api/chores/up-for-grabs/reset', (req, res) => {
  const data = readJSON(FILES.chores, { people: [], upForGrabs: [] });
  (data.upForGrabs || []).forEach(c => {
    if (c.done) { c.done = false; c.doneAt = null; c.doneBy = null; }
  });
  writeJSON(FILES.chores, data);
  res.json({ ok: true });
});

app.delete('/api/chores/up-for-grabs/:choreId', (req, res) => {
  const data = readJSON(FILES.chores, { people: [], upForGrabs: [] });
  data.upForGrabs = (data.upForGrabs || []).filter(c => c.id !== req.params.choreId);
  writeJSON(FILES.chores, data);
  res.json({ ok: true });
});

app.post('/api/chores/up-for-grabs/set-stars', (req, res) => {
  const { choreId, stars } = req.body;
  const data = readJSON(FILES.chores, { people: [], upForGrabs: [] });
  const chore = (data.upForGrabs || []).find(c => c.id === choreId);
  if (!chore) return res.status(404).json({ error: 'Chore not found' });
  chore.stars = stars;
  writeJSON(FILES.chores, data);
  res.json({ ok: true, chore });
});

// Answering a "needs a grown-up" request takes the household PIN, so a kid
// can't approve their own treat. Only a salted hash is stored, and it is never
// sent back to a client.
const PIN_MAX_ATTEMPTS = 5;
// A 4-digit code is only 10,000 guesses, so wrong tries are counted and five
// in a row lock the PIN for a few minutes. The lock is shortened for tests.
const PIN_LOCK_MS = Number(process.env.GROWN_UP_PIN_LOCK_MS) > 0
  ? Number(process.env.GROWN_UP_PIN_LOCK_MS)
  : 5 * 60 * 1000;

// Recovery codes leave out letters and digits that look alike when they are
// written down. Eight of them is far too many to guess, and only a hash is kept.
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function hashSecret(secret) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: scryptSync(secret, salt, 32).toString('hex') };
}

function matchesSecret(secret, record) {
  if (!record || !record.hash || !record.salt) return false;
  if (typeof secret !== 'string' || secret === '') return false;
  const attempt = scryptSync(secret, record.salt, 32);
  const stored = Buffer.from(record.hash, 'hex');
  return stored.length === attempt.length && timingSafeEqual(stored, attempt);
}

function makeRecoveryCode() {
  let code = '';
  for (let i = 0; i < 8; i += 1) {
    code += RECOVERY_ALPHABET[randomBytes(1)[0] % RECOVERY_ALPHABET.length];
  }
  return code;
}

// Written down as XXXX-XXXX; dashes, spaces and lower case don't matter.
function normalizeRecoveryCode(code) {
  return String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function formatRecoveryCode(code) {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

// A wrong try — PIN or recovery code — is counted in the same record, so one
// key can't be brute-forced by switching to the other.
function recordPinFailure(record) {
  const failed = (record.failed || 0) + 1;
  if (failed >= PIN_MAX_ATTEMPTS) {
    writeJSON(FILES.grownUpPin, { ...record, failed: 0, lockedUntil: Date.now() + PIN_LOCK_MS });
    return 'locked';
  }
  writeJSON(FILES.grownUpPin, { ...record, failed });
  return 'wrong';
}

// Returns 'ok', 'wrong', 'locked' or 'unset', and keeps the attempt count in
// the PIN file. A correct PIN clears it.
function checkGrownUpPin(pin) {
  const record = readJSON(FILES.grownUpPin, null);
  if (!record || !record.hash || !record.salt) return 'unset';
  if (record.lockedUntil && Date.now() < record.lockedUntil) return 'locked';
  if (!matchesSecret(pin, record)) return recordPinFailure(record);

  if (record.failed || record.lockedUntil) {
    writeJSON(FILES.grownUpPin, { ...record, failed: 0, lockedUntil: null });
  }
  return 'ok';
}

function sendPinRefusal(res, status) {
  if (status === 'unset') return res.status(409).json({ error: 'No grown-up PIN is set yet.' });
  if (status === 'locked') {
    return res.status(429).json({ error: 'Too many wrong tries. Wait a few minutes, then try again.' });
  }
  return res.status(403).json({ error: 'That PIN is not right.' });
}

// Reward redemption
app.post('/api/chores/redeem', (req, res) => {
  const { personId, rewardId } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.json({ ok: false, error: 'Person not found' });
  const reward = (person.rewards || []).find(r => r.id === rewardId);
  if (!reward) return res.json({ ok: false, error: 'Reward not found' });

  const totalStars = person.totalStars || 0;
  if (totalStars < reward.starsRequired) {
    return res.json({ ok: false, error: 'Not enough stars' });
  }

  person.totalStars = totalStars - reward.starsRequired;

  // A reward a grown-up has to approve holds its stars in a request instead of
  // becoming a redemption: the treat only lands (and only enters the history)
  // once someone approves, and a denial puts the stars back.
  if (reward.needsApproval === true) {
    const request = {
      id: `rq${randomUUID()}`,
      rewardId: reward.id,
      name: reward.name,
      emoji: reward.emoji || '🎁',
      stars: reward.starsRequired,
      at: new Date().toISOString(),
    };
    person.pendingRedemptions = [...(person.pendingRedemptions || []), request];
    writeJSON(FILES.chores, data);
    return res.json({ ok: true, pending: request, remainingStars: person.totalStars });
  }

  // The stars used to just disappear. Keep a short record of what was redeemed
  // and when, with the name and emoji copied in so deleting the reward later
  // can't erase where the stars went.
  const redeemed = {
    id: `rh${Date.now()}`,
    name: reward.name,
    emoji: reward.emoji || '🎁',
    stars: reward.starsRequired,
    at: new Date().toISOString(),
  };
  person.rewardHistory = [...(person.rewardHistory || []), redeemed].slice(-REWARD_HISTORY_LIMIT);
  writeJSON(FILES.chores, data);
  res.json({ ok: true, remainingStars: person.totalStars, redeemed, rewardHistory: person.rewardHistory });
});

// A mis-tap on Redeem is the one mistake that costs stars, so it can be taken
// back. Only the newest redemption can be undone: an old card replaying a
// treat that already happened must not claw those stars back.
app.post('/api/chores/redeem/undo', (req, res) => {
  const { personId, redemptionId } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const history = Array.isArray(person.rewardHistory) ? person.rewardHistory : [];
  const last = history[history.length - 1];
  if (!last || last.id !== redemptionId) {
    return res.status(409).json({ error: 'Only the newest redemption can be undone' });
  }
  person.rewardHistory = history.slice(0, -1);
  person.totalStars = (person.totalStars || 0) + (last.stars || 0);
  // Undoing the redemption also takes back its "Approved" note, so the board
  // doesn't keep showing a treat that was just taken back.
  person.rewardNotices = withoutRedemptionNotice(person.rewardNotices || [], last);
  writeJSON(FILES.chores, data);
  res.json({
    ok: true,
    totalStars: person.totalStars,
    rewardHistory: person.rewardHistory,
    rewardNotices: person.rewardNotices,
  });
});

// The answer a parent gives leaves a short note on that kid's board until it is
// dismissed, so an approved or denied request doesn't just vanish.
function addRewardNotice(person, request, status, redemptionId) {
  const notice = {
    id: `rn${randomUUID()}`,
    name: request.name,
    emoji: request.emoji || '🎁',
    stars: request.stars,
    status,
    at: new Date().toISOString(),
    ...(redemptionId ? { redemptionId } : {}),
  };
  person.rewardNotices = [...(person.rewardNotices || []), notice].slice(-REWARD_HISTORY_LIMIT);
  return person.rewardNotices;
}

// The notes an approval left, without the one for this redemption. New notes
// carry the redemption they belong to, but one saved before that was recorded
// is matched by what it copied — the treat, emoji and stars — and only if it
// was written at the approval that recorded the redemption, which leaves its
// note at or after the redemption's own time. A plain redemption leaves no
// note, so an older note for the same treat is a past trip's and stays.
function withoutRedemptionNotice(notices, redemption) {
  const linked = notices.findIndex(notice => notice.redemptionId === redemption.id);
  if (linked !== -1) return notices.filter((_, i) => i !== linked);
  const redeemedAt = Date.parse(redemption.at);
  if (!Number.isFinite(redeemedAt)) return notices;
  const legacy = notices.findLastIndex(notice =>
    notice.status === 'approved'
    && !notice.redemptionId
    && notice.name === redemption.name
    && (notice.emoji || '🎁') === (redemption.emoji || '🎁')
    && notice.stars === redemption.stars
    && Date.parse(notice.at) >= redeemedAt);
  return legacy === -1 ? notices : notices.filter((_, i) => i !== legacy);
}

// Expires waiting requests and gives their held stars back, leaving the kid a
// note saying so. Returns the ids it expired, so a plain read only rewrites the
// file when it has to, and an answer can tell its request already aged out.
function expireRewardRequests(data, now = Date.now()) {
  const expiredIds = [];
  (data.people || []).forEach(person => {
    const pending = Array.isArray(person.pendingRedemptions) ? person.pendingRedemptions : [];
    const kept = pending.filter(request => {
      const at = Date.parse(request.at);
      if (!Number.isFinite(at) || now - at < REWARD_REQUEST_TTL_MS) return true;
      person.totalStars = (person.totalStars || 0) + (request.stars || 0);
      addRewardNotice(person, request, 'expired');
      expiredIds.push(request.id);
      return false;
    });
    if (kept.length !== pending.length) person.pendingRedemptions = kept;
  });
  return expiredIds;
}

app.post('/api/chores/redeem/approve', (req, res) => {
  const { personId, requestId, pin } = req.body;
  const pinStatus = checkGrownUpPin(pin);
  if (pinStatus !== 'ok') return sendPinRefusal(res, pinStatus);
  const data = readJSON(FILES.chores, { people: [] });
  // Age requests out before answering, so a yes can't land on a request whose
  // stars already went back — even if nobody opened the board in between.
  const agedOut = expireRewardRequests(data);
  if (agedOut.length) writeJSON(FILES.chores, data);
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const pending = Array.isArray(person.pendingRedemptions) ? person.pendingRedemptions : [];
  const request = pending.find(r => r.id === requestId);
  if (!request) {
    return res.status(409).json({
      error: 'That request is no longer waiting',
      expired: agedOut.includes(requestId),
    });
  }

  person.pendingRedemptions = pending.filter(r => r.id !== requestId);
  // The stars were taken when the request was made, so approving only records
  // the treat — it must not charge a second time.
  const redeemed = {
    id: `rh${randomUUID()}`,
    name: request.name,
    emoji: request.emoji || '🎁',
    stars: request.stars,
    at: new Date().toISOString(),
  };
  person.rewardHistory = [...(person.rewardHistory || []), redeemed].slice(-REWARD_HISTORY_LIMIT);
  // Tie the note to the recorded redemption so undoing it can drop the note.
  addRewardNotice(person, request, 'approved', redeemed.id);
  writeJSON(FILES.chores, data);
  res.json({
    ok: true,
    totalStars: person.totalStars || 0,
    redeemed,
    rewardHistory: person.rewardHistory,
    rewardNotices: person.rewardNotices,
    pendingRedemptions: person.pendingRedemptions,
  });
});

app.post('/api/chores/redeem/deny', (req, res) => {
  const { personId, requestId, pin } = req.body;
  const pinStatus = checkGrownUpPin(pin);
  if (pinStatus !== 'ok') return sendPinRefusal(res, pinStatus);
  const data = readJSON(FILES.chores, { people: [] });
  // Age requests out before answering, so a no doesn't refund the same stars a
  // second time — even if nobody opened the board in between.
  const agedOut = expireRewardRequests(data);
  if (agedOut.length) writeJSON(FILES.chores, data);
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const pending = Array.isArray(person.pendingRedemptions) ? person.pendingRedemptions : [];
  const request = pending.find(r => r.id === requestId);
  if (!request) {
    return res.status(409).json({
      error: 'That request is no longer waiting',
      expired: agedOut.includes(requestId),
    });
  }

  person.pendingRedemptions = pending.filter(r => r.id !== requestId);
  person.totalStars = (person.totalStars || 0) + (request.stars || 0);
  addRewardNotice(person, request, 'denied');
  writeJSON(FILES.chores, data);
  res.json({
    ok: true,
    totalStars: person.totalStars,
    rewardNotices: person.rewardNotices,
    pendingRedemptions: person.pendingRedemptions,
  });
});

// A kid can take their own request back instead of waiting on an answer: the
// held stars return and the request leaves the queue. It needs no PIN because
// it can only give stars back — it can't approve a treat or spend them.
app.post('/api/chores/redeem/cancel', (req, res) => {
  const { personId, requestId } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const pending = Array.isArray(person.pendingRedemptions) ? person.pendingRedemptions : [];
  const request = pending.find(r => r.id === requestId);
  if (!request) return res.status(409).json({ error: 'That request is no longer waiting' });

  person.pendingRedemptions = pending.filter(r => r.id !== requestId);
  person.totalStars = (person.totalStars || 0) + (request.stars || 0);
  writeJSON(FILES.chores, data);
  res.json({
    ok: true,
    totalStars: person.totalStars,
    pendingRedemptions: person.pendingRedemptions,
  });
});

// Clearing a "yes" or "no" note only removes the message — never stars or
// history — so it needs no PIN, just like cancelling a waiting request.
app.post('/api/chores/rewards/notice-dismiss', (req, res) => {
  const { personId, noticeId } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  person.rewardNotices = (person.rewardNotices || []).filter(n => n.id !== noticeId);
  writeJSON(FILES.chores, data);
  res.json({ ok: true, rewardNotices: person.rewardNotices });
});

app.post('/api/chores/rewards/add', (req, res) => {
  const { personId, name, starsRequired, emoji, needsApproval } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  if (!person.rewards) person.rewards = [];
  const reward = {
    id: `r${Date.now()}`, name, starsRequired: Number(starsRequired) || 0, emoji: emoji || '🎁',
    ...(needsApproval === true ? { needsApproval: true } : {}),
  };
  person.rewards.push(reward);
  writeJSON(FILES.chores, data);
  res.json({ ok: true, reward });
});

app.post('/api/chores/rewards/emoji', (req, res) => {
  const { personId, rewardId, emoji } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const reward = (person.rewards || []).find(r => r.id === rewardId);
  if (!reward) return res.status(404).json({ error: 'Reward not found' });
  reward.emoji = emoji || '🎁';
  writeJSON(FILES.chores, data);
  res.json({ ok: true, reward });
});

app.post('/api/chores/rewards/needs-approval', (req, res) => {
  const { personId, rewardId, needsApproval } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const reward = (person.rewards || []).find(r => r.id === rewardId);
  if (!reward) return res.status(404).json({ error: 'Reward not found' });
  if (needsApproval === true) reward.needsApproval = true;
  else delete reward.needsApproval;
  writeJSON(FILES.chores, data);
  res.json({ ok: true, reward });
});

app.delete('/api/chores/rewards/:personId/:rewardId', (req, res) => {
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === req.params.personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  person.rewards = (person.rewards || []).filter(r => r.id !== req.params.rewardId);
  writeJSON(FILES.chores, data);
  res.json({ ok: true });
});

app.delete('/api/chores/:personId/:choreId', (req, res) => {
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === req.params.personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  person.chores = person.chores.filter(c => c.id !== req.params.choreId);
  writeJSON(FILES.chores, data);
  res.json({ ok: true });
});

app.post('/api/chores/set-reward', (req, res) => {
  const { personId, rewardName, rewardStars } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  person.rewardGoal = { name: rewardName, stars: rewardStars };
  writeJSON(FILES.chores, data);
  res.json({ ok: true, rewardGoal: person.rewardGoal });
});

app.post('/api/chores/set-stars', (req, res) => {
  const { personId, choreId, stars } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const chore = person.chores.find(c => c.id === choreId);
  if (!chore) return res.status(404).json({ error: 'Chore not found' });
  chore.stars = stars;
  writeJSON(FILES.chores, data);
  res.json({ ok: true, chore });
});

app.post('/api/chores/adjust-stars', (req, res) => {
  const { personId, amount } = req.body;
  const data = readJSON(FILES.chores, { people: [] });
  const person = data.people.find(p => p.id === personId);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  if (person.totalStars === undefined) person.totalStars = 0;
  person.totalStars = Math.max(0, person.totalStars + (Number(amount) || 0));
  writeJSON(FILES.chores, data);
  res.json({ ok: true, totalStars: person.totalStars });
});

// People config
function personPhotoUrl(person) {
  return person.photoVersion ? `/api/people/${person.id}/photo?v=${person.photoVersion}` : null;
}

app.get('/api/people', (req, res) => {
  const data = readJSON(FILES.people, { people: [] });
  const people = data.people.map(p => ({ ...p, type: p.type || (p.id === 'family' ? 'group' : (p.id.startsWith('kid') ? 'child' : 'adult')), photoUrl: personPhotoUrl(p) }));
  res.json({ people });
});

app.post('/api/people/add', (req, res) => {
  const { name, type, color } = req.body;
  const cleanName = String(name || '').trim();
  if (!cleanName) return res.status(400).json({ error: 'Name is required' });
  if (!['child', 'adult'].includes(type)) return res.status(400).json({ error: 'Type must be child or adult' });
  const peopleData = readJSON(FILES.people, { people: [] });
  const id = `person-${randomUUID()}`;
  const person = { id, name: cleanName, color: /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : '#64748b', type };
  peopleData.people.push(person);
  writeJSON(FILES.people, peopleData);

  // Keep the chores store in sync so new family members immediately appear
  // on the Chores page and can receive chores/stars like existing members.
  const choresData = readJSON(FILES.chores, { people: [], upForGrabs: [] });
  choresData.people = choresData.people || [];
  choresData.people.push({ id, name: cleanName, color: person.color, totalStars: 0, rewardGoal: { name: 'Choose a reward', stars: 20 }, rewards: [], rewardHistory: [], chores: [] });
  writeJSON(FILES.chores, choresData);

  res.json({ ok: true, person: { ...person, photoUrl: null } });
});

app.post('/api/people/update', (req, res) => {
  const { id, name, color, type } = req.body;
  const data = readJSON(FILES.people, { people: [] });
  const person = data.people.find(p => p.id === id);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  if (name !== undefined) person.name = name;
  if (color !== undefined) person.color = color;
  if (type !== undefined && ['child', 'adult'].includes(type) && person.id !== 'family') person.type = type;
  writeJSON(FILES.people, data);
  res.json({ ok: true, person: { ...person, photoUrl: personPhotoUrl(person) } });
});

// Photos are stored as <person id><ext>, so the file's own extension decides
// the Content-Type the GET route serves it with.
function personPhotoFile(personId) {
  for (const ext of PHOTO_EXTS) {
    const filePath = path.join(PEOPLE_PHOTOS_DIR, `${personId}${ext}`);
    if (fs.existsSync(filePath)) return filePath;
  }
  return null;
}

const personPhotoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: photoFileFilter,
});

app.post('/api/people/:id/photo', (req, res) => {
  personPhotoUpload.single('photo')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const data = readJSON(FILES.people, { people: [] });
    const person = data.people.find(p => p.id === req.params.id);
    if (!person) return res.status(404).json({ error: 'Person not found' });
    // Keep the format the file actually is: the route used to write every
    // upload out as .png, so a .jpg was served back as image/png.
    const ext = path.extname(req.file.originalname).toLowerCase();
    const existing = personPhotoFile(person.id);
    if (existing) fs.unlinkSync(existing);
    fs.writeFileSync(path.join(PEOPLE_PHOTOS_DIR, `${person.id}${ext}`), req.file.buffer);
    person.photoVersion = Date.now();
    writeJSON(FILES.people, data);
    res.json({ ok: true, person: { ...person, photoUrl: personPhotoUrl(person) } });
  });
});

app.delete('/api/people/:id/photo', (req, res) => {
  const data = readJSON(FILES.people, { people: [] });
  const person = data.people.find(p => p.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Person not found' });
  const filePath = personPhotoFile(person.id);
  if (filePath) fs.unlinkSync(filePath);
  delete person.photoVersion;
  writeJSON(FILES.people, data);
  res.json({ ok: true, person: { ...person, photoUrl: null } });
});

app.get('/api/people/:id/photo', (req, res) => {
  const filePath = personPhotoFile(path.basename(req.params.id));
  if (!filePath) return res.status(404).json({ error: 'No photo' });
  res.sendFile(filePath);
});

// Achievements: a read-only view over chores, workouts and people. No new
// file is kept — the list is worked out on every read from what is already
// saved, so an earned badge stays earned and a workout day counts as soon as
// its entry is ticked.
app.get('/api/achievements', (req, res) => {
  const people = (readJSON(FILES.people, { people: [] }).people || [])
    .map(p => ({ ...p, photoUrl: personPhotoUrl(p) }));
  const chores = readJSON(FILES.chores, { people: [] });
  const workouts = readJSON(FILES.workouts, { days: {} });
  const general = readJSON(FILES.generalSettings, DEFAULT_GENERAL_SETTINGS);
  res.json(buildAchievements({
    people,
    chores,
    workouts,
    todayKey: localDateKey(new Date()),
    pause: general.chorePause,
  }));
});

// Meals
//
// A day's meals come back in slot order (breakfast, lunch, dinner, snack, then
// anything unplaced) so every surface reads a day the same way. Slots are keyed
// by meal name, the same key mealData already uses, and a save that doesn't
// mention them keeps whatever the meals already had.
const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'];
const MEAL_SLOT_RANK = { breakfast: 0, lunch: 1, dinner: 2, snack: 3 };
const MEAL_UNPLACED_RANK = MEAL_SLOTS.length;

function mealSlotsFor(day) {
  const stored = (day && day.mealSlots) || {};
  const slots = {};
  for (const name of (day && day.meals) || []) {
    if (MEAL_SLOTS.includes(stored[name])) slots[name] = stored[name];
  }
  return slots;
}

// Stable, so dragging within a slot still decides that slot's own order.
function sortMealsBySlot(meals, slots) {
  const rank = name => (slots[name] === undefined ? MEAL_UNPLACED_RANK : MEAL_SLOT_RANK[slots[name]]);
  return [...meals].sort((a, b) => rank(a) - rank(b));
}

app.get('/api/meals', (req, res) => {
  const data = readJSON(FILES.meals, { days: {} });
  const { start, end } = req.query;

  let startDate, endDate;
  if (start && end) {
    startDate = parseDateStr(start);
    endDate = parseDateStr(end);
  } else {
    const bounds = getWeekBounds(new Date());
    startDate = new Date(bounds.start);
    startDate.setDate(startDate.getDate() - 7);
    endDate = new Date(bounds.end);
    endDate.setDate(endDate.getDate() + 7);
  }

  const days = {};
  for (const d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
    const key = toDateStr(d);
    const day = data.days[key] || { meals: [], mealData: {} };
    const mealSlots = mealSlotsFor(day);
    days[key] = { ...day, meals: sortMealsBySlot(day.meals || [], mealSlots), mealSlots };
  }

  res.json({ days });
});

// Write one day's names and slots into an already-read meals store.
function applyMealDayUpdate(data, { date, meals, mealSlots }) {
  if (!data.days[date]) data.days[date] = { meals: [], mealData: {}, mealSlots: {} };
  const day = data.days[date];
  const names = (Array.isArray(meals) ? meals : []).filter(name => typeof name === 'string' && name.trim());
  // Callers that only know the names (the Manage editor, a library add) keep
  // the slots those meals already had; names that left the day lose theirs.
  const previous = mealSlotsFor(day);
  const slots = {};
  for (const name of names) {
    const slot = mealSlots && mealSlots[name] !== undefined ? mealSlots[name] : previous[name];
    if (MEAL_SLOTS.includes(slot)) slots[name] = slot;
  }
  day.meals = names;
  day.mealSlots = slots;
  return { date, meals: names, mealSlots: slots };
}

app.post('/api/meals/update', (req, res) => {
  const { date, meals, mealSlots } = req.body;
  if (!date) return res.status(400).json({ error: 'Missing date' });
  const data = readJSON(FILES.meals, { days: {} });
  const saved = applyMealDayUpdate(data, { date, meals, mealSlots });
  writeJSON(FILES.meals, data);
  res.json({ ok: true, meals: saved.meals, mealSlots: saved.mealSlots });
});

// A move between two days changes both days together. They arrive in one
// request and go out in one atomic write, so a bad day or a failed write
// leaves both days as they were — never the meal on the old day only.
app.post('/api/meals/update-days', (req, res) => {
  const updates = req.body && req.body.days;
  if (!Array.isArray(updates) || updates.length === 0) {
    return res.status(400).json({ error: 'Missing days' });
  }
  for (const update of updates) {
    if (!update || typeof update.date !== 'string' || !update.date.trim()) {
      return res.status(400).json({ error: 'Missing date' });
    }
  }
  const data = readJSON(FILES.meals, { days: {} });
  const saved = updates.map(update => applyMealDayUpdate(data, update));
  writeJSON(FILES.meals, data);
  res.json({ ok: true, days: saved });
});

// Per-night flag: this dinner needs no shopping (leftovers, takeaway). It sits
// on the night's mealData, not the library record, because it describes that
// dinner — a name-only meal with no recipe can carry it too.
app.post('/api/meals/no-pantry', (req, res) => {
  const { date, mealName, noPantry } = req.body;
  if (!date || !mealName) return res.status(400).json({ error: 'Missing date or mealName' });
  const data = readJSON(FILES.meals, { days: {} });
  const day = data.days[date];
  if (!day) return res.status(404).json({ error: 'Day not found' });
  if (!day.mealData) day.mealData = {};
  const entry = day.mealData[mealName] || {};
  if (noPantry) entry.noPantry = true;
  else delete entry.noPantry;
  if (Object.keys(entry).length > 0) day.mealData[mealName] = entry;
  else delete day.mealData[mealName];
  writeJSON(FILES.meals, data);
  res.json({ ok: true, noPantry: !!noPantry });
});

app.post('/api/meals/rate-weekly', (req, res) => {
  const { date, mealName, stars, note, personId } = req.body;
  if (!mealName) return res.status(400).json({ error: 'Missing mealName' });
  if (stars === undefined || stars === null) return res.status(400).json({ error: 'Missing stars' });
  if (!date) return res.status(400).json({ error: 'Missing date' });

  // The rating record's own date is when it was actually submitted (today),
  // not the meal's planned date — those can differ by days when someone
  // rates late, or rates a meal copied/dragged from a past day.
  const meal = rateMealInLibrary(mealName, stars, note, toDateStr(new Date()), personId);

  const mealsData = readJSON(FILES.meals, { days: {} });
  if (!mealsData.days[date]) mealsData.days[date] = { meals: [], mealData: {} };
  const day = mealsData.days[date];
  if (!day.mealData) day.mealData = {};
  // Merge, so rating a night that's already marked noPantry keeps the flag.
  day.mealData[mealName] = { ...(day.mealData[mealName] || {}), rated: true, stars: Number(stars) };
  writeJSON(FILES.meals, mealsData);

  res.json({ ok: true, meal });
});

// Exercise library
app.get('/api/exercise-library', (req, res) => {
  res.json(readJSON(FILES.exerciseLibrary, { exercises: [] }));
});

app.post('/api/exercise-library/add', (req, res) => {
  const { name, equipment, type } = req.body;
  if (!name) return res.status(400).json({ error: 'Missing name' });
  if (!equipment) return res.status(400).json({ error: 'Missing equipment' });
  if (!['strength', 'cardio'].includes(type)) return res.status(400).json({ error: 'Invalid type' });

  const data = readJSON(FILES.exerciseLibrary, { exercises: [] });
  const exercise = { id: `ex${Date.now()}`, name, equipment, type };
  data.exercises.push(exercise);
  writeJSON(FILES.exerciseLibrary, data);
  res.json({ ok: true, exercise });
});

app.post('/api/exercise-library/update', (req, res) => {
  const { id, name, equipment, type } = req.body;
  if (!id) return res.status(400).json({ error: 'Missing id' });
  if (!name) return res.status(400).json({ error: 'Missing name' });
  if (!equipment) return res.status(400).json({ error: 'Missing equipment' });
  if (!['strength', 'cardio'].includes(type)) return res.status(400).json({ error: 'Invalid type' });

  const data = readJSON(FILES.exerciseLibrary, { exercises: [] });
  const exercise = data.exercises.find(e => e.id === id);
  if (!exercise) return res.status(404).json({ error: 'Exercise not found' });
  Object.assign(exercise, { name, equipment, type });
  writeJSON(FILES.exerciseLibrary, data);

  // Planned entries carry their own copy of the name and type, so a rename has
  // to reach them too or old entries keep showing the typo.
  const workouts = readJSON(FILES.workouts, { days: {} });
  for (const day of Object.values(workouts.days)) {
    for (const entries of Object.values(day)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (entry.exerciseId !== id) continue;
        entry.exerciseName = name;
        entry.type = type;
      }
    }
  }
  writeJSON(FILES.workouts, workouts);

  res.json({ ok: true, exercise });
});

app.delete('/api/exercise-library/:id', (req, res) => {
  const data = readJSON(FILES.exerciseLibrary, { exercises: [] });
  data.exercises = data.exercises.filter(e => e.id !== req.params.id);
  writeJSON(FILES.exerciseLibrary, data);
  res.json({ ok: true });
});

// Workouts
app.get('/api/workouts', (req, res) => {
  const data = readJSON(FILES.workouts, { days: {} });
  const { start, end } = req.query;

  let startDate, endDate;
  if (start && end) {
    startDate = parseDateStr(start);
    endDate = parseDateStr(end);
  } else {
    const bounds = getWeekBounds(new Date());
    startDate = new Date(bounds.start);
    startDate.setDate(startDate.getDate() - 7);
    endDate = new Date(bounds.end);
    endDate.setDate(endDate.getDate() + 7);
  }

  const days = {};
  for (const d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
    const key = toDateStr(d);
    days[key] = data.days[key] || {};
  }

  // Each person carries the same workout badge items the Achievements tab
  // lists, so the Workouts tab can show chips and the next badge to aim for.
  const today = localDateKey(new Date());
  const peopleData = readJSON(FILES.people, { people: [] });
  const badges = {};
  for (const person of peopleData.people || []) {
    if (person.type === 'group' || person.id === 'family') continue;
    badges[person.id] = workoutBadgesFor(data, person.id, today);
  }

  res.json({ days, badges });
});

app.post('/api/workouts/add-exercise', (req, res) => {
  const { date, personId, exerciseId, sets, reps, weight, duration, distance } = req.body;
  if (!date) return res.status(400).json({ error: 'Missing date' });
  if (!personId) return res.status(400).json({ error: 'Missing personId' });
  if (!exerciseId) return res.status(400).json({ error: 'Missing exerciseId' });

  const library = readJSON(FILES.exerciseLibrary, { exercises: [] });
  const exercise = library.exercises.find(e => e.id === exerciseId);
  if (!exercise) return res.status(404).json({ error: 'Exercise not found' });

  const data = readJSON(FILES.workouts, { days: {} });
  if (!data.days[date]) data.days[date] = {};
  if (!data.days[date][personId]) data.days[date][personId] = [];

  const entry = {
    id: `we${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
    exerciseId: exercise.id,
    exerciseName: exercise.name,
    type: exercise.type,
    sets: sets !== undefined ? Number(sets) : null,
    reps: reps !== undefined ? Number(reps) : null,
    weight: weight !== undefined ? Number(weight) : null,
    duration: duration !== undefined ? Number(duration) : null,
    distance: distance !== undefined && distance !== '' ? Number(distance) : null,
    done: false,
    doneAt: null,
  };
  data.days[date][personId].push(entry);
  writeJSON(FILES.workouts, data);
  res.json({ ok: true, entry });
});

app.post('/api/workouts/toggle', (req, res) => {
  const { date, personId, entryId } = req.body;
  const data = readJSON(FILES.workouts, { days: {} });
  const entry = (data.days[date]?.[personId] || []).find(e => e.id === entryId);
  if (!entry) return res.status(404).json({ error: 'Workout entry not found' });
  const today = localDateKey(new Date());
  const before = workoutSummary(data, personId, today);
  entry.done = !entry.done;
  entry.doneAt = entry.done ? new Date().toISOString() : null;
  const after = workoutSummary(data, personId, today);
  // A badge card fires on the tick that earns it, at most once a household day
  // per person, so an undo and a re-tick can't show the same card twice.
  let newBadge = null;
  const celebrated = data.badgeCelebratedOn || {};
  if (entry.done && celebrated[personId] !== today) {
    newBadge = newWorkoutBadge(before, after);
    if (newBadge) data.badgeCelebratedOn = { ...celebrated, [personId]: today };
  }
  writeJSON(FILES.workouts, data);
  res.json({ ok: true, done: entry.done, badges: workoutBadgesFor(data, personId, today), newBadge });
});

app.delete('/api/workouts/:date/:personId/:entryId', (req, res) => {
  const { date, personId, entryId } = req.params;
  const data = readJSON(FILES.workouts, { days: {} });
  if (data.days[date]?.[personId]) {
    data.days[date][personId] = data.days[date][personId].filter(e => e.id !== entryId);
  }
  writeJSON(FILES.workouts, data);
  res.json({ ok: true });
});

// Recipe search (Spoonacular when it has a key, then Mealie as the fallback)
app.get('/api/recipes/search', async (req, res) => {
  try {
    const { q } = req.query;
    if (!q) return res.status(400).json({ error: 'Missing query parameter q' });

    // Spoonacular is optional: with no key there is nothing to ask, so skip a
    // round trip whose only answer would be a 401 before falling back.
    const spoonacularKey = getSpoonacularApiKey();
    let results = [];
    if (spoonacularKey) {
      const url = `https://api.spoonacular.com/recipes/complexSearch?apiKey=${spoonacularKey}&query=${encodeURIComponent(q)}&number=5&addRecipeInformation=true&fillIngredients=true&analyzedInstructions=true`;
      const r = await fetch(url);
      const data = await r.json();
      results = (data.results || []).map(recipe => {
        let instructions = flattenAnalyzedInstructions(recipe.analyzedInstructions);
        if (instructions.length === 0 && recipe.instructions) {
          instructions = parseInstructionsFromText(recipe.instructions);
        }
        return {
          id: recipe.id,
          title: recipe.title,
          image: recipe.image,
          sourceUrl: recipe.sourceUrl,
          sourceName: recipe.sourceName || recipe.creditsText || '',
          ingredients: (recipe.extendedIngredients || recipe.missedIngredients || []).map(ing => ({
            name: ing.nameClean || ing.name || ing.originalName,
            amount: ing.amount,
            unit: ing.unit,
          })),
          instructions,
        };
      });
    }

    // Mealie is only asked when Spoonacular found nothing. A failure there must
    // not read as "no recipes match" — a rejected token or a wrong URL looks
    // identical otherwise — so the reason rides back with the results and the
    // search panel shows it instead.
    let sourceError = null;
    if (results.length === 0) {
      if (mealieConfigured()) {
        try {
          results = await mealieSearch(q);
        } catch (err) {
          console.error('Mealie search fallback failed:', err.message);
          sourceError = /^Mealie/.test(err.message) ? err.message : `Mealie search failed: ${err.message}`;
        }
      } else if (!spoonacularKey) {
        sourceError = 'No recipe source is configured — add a Mealie URL and API token in Edit → Connected Accounts.';
      }
    }

    res.json({ results, sourceError });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Recipe details (Mealie recipe — used when a search result came from the Mealie fallback)
app.get('/api/recipes/mealie/:slug/details', async (req, res) => {
  try {
    if (!mealieConfigured()) return res.status(400).json({ error: 'Mealie is not configured' });
    const { slug } = req.params;
    const recipe = await mealieFetch(`/api/recipes/${encodeURIComponent(slug)}`);
    res.json(await mealieRecipeToResult(recipe));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Mealie connection settings — url + long-lived API token, generated in the
// user's Mealie instance under /user/profile/api-tokens. The token is never
// echoed back to the client once saved.
app.get('/api/mealie/settings', (req, res) => {
  const { url, apiToken } = getMealieConfig();
  res.json({ url, hasToken: !!apiToken });
});

app.post('/api/mealie/settings', (req, res) => {
  const { url, apiToken } = req.body;
  const current = readJSON(FILES.mealieSettings, { url: '', apiToken: '' });
  const next = {
    url: typeof url === 'string' ? url.trim() : current.url,
    apiToken: typeof apiToken === 'string' && apiToken.trim() ? apiToken.trim() : current.apiToken,
  };
  writeJSON(FILES.mealieSettings, next);
  res.json({ ok: true, url: next.url, hasToken: !!next.apiToken });
});

// Spoonacular API key — same masked-token pattern as Mealie's settings above.
app.get('/api/spoonacular/settings', (req, res) => {
  res.json({ hasKey: !!getSpoonacularApiKey() });
});

app.post('/api/spoonacular/settings', (req, res) => {
  const { apiKey } = req.body;
  const current = readJSON(FILES.spoonacularSettings, { apiKey: '' });
  const next = {
    apiKey: typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : current.apiKey,
  };
  writeJSON(FILES.spoonacularSettings, next);
  res.json({ ok: true, hasKey: !!(next.apiKey || process.env.SPOONACULAR_API_KEY) });
});

// Recipe details (Spoonacular per-recipe information — includes real instructions)
app.get('/api/recipes/:id/details', async (req, res) => {
  try {
    const { id } = req.params;
    const url = `https://api.spoonacular.com/recipes/${encodeURIComponent(id)}/information?apiKey=${getSpoonacularApiKey()}`;
    const r = await fetch(url);
    const recipe = await r.json();
    if (!r.ok || !recipe || recipe.status === 'failure') {
      return res.status(r.status === 200 ? 502 : r.status).json({ error: recipe?.message || 'Failed to fetch recipe details' });
    }

    let instructions = flattenAnalyzedInstructions(recipe.analyzedInstructions);
    if (instructions.length === 0 && recipe.instructions) {
      instructions = parseInstructionsFromText(recipe.instructions);
    }

    res.json({
      title: recipe.title,
      image: recipe.image,
      sourceUrl: recipe.sourceUrl,
      sourceName: recipe.sourceName || recipe.creditsText || '',
      ingredients: (recipe.extendedIngredients || []).map(ing => ({
        name: ing.nameClean || ing.name || ing.originalName,
        amount: ing.amount,
        unit: ing.unit,
      })),
      instructions,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Recipe scrape (JSON-LD, with a Mealie fallback when the site has no usable schema)
// schema.org's `image` field varies by publisher: a plain URL string, an array
// of URL strings, an ImageObject ({ url: ... }), or an array of those.
function extractImageUrl(image) {
  if (!image) return '';
  if (typeof image === 'string') return image;
  if (Array.isArray(image)) return extractImageUrl(image[0]);
  if (typeof image === 'object' && image.url) return image.url;
  return '';
}

app.get('/api/recipes/scrape', async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).json({ error: 'Missing url parameter' });

  let title = 'Recipe';
  let ingredients = [];
  let instructions = [];
  let image = '';

  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FamilyDashboard/1.0)' } });
    const html = await r.text();

    const scriptMatches = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];

    for (const block of scriptMatches) {
      const jsonText = block.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '').trim();
      let parsed;
      try { parsed = JSON.parse(jsonText); } catch { continue; }

      const candidates = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);
      for (const item of candidates) {
        if (!item || !item['@type']) continue;
        const types = Array.isArray(item['@type']) ? item['@type'] : [item['@type']];
        if (!types.includes('Recipe')) continue;

        if (item.name) title = item.name;
        if (Array.isArray(item.recipeIngredient)) ingredients = item.recipeIngredient;
        else if (Array.isArray(item.ingredients)) ingredients = item.ingredients;
        try { instructions = parseSchemaInstructions(item.recipeInstructions); } catch { instructions = []; }
        if (item.image) image = extractImageUrl(item.image);
        break;
      }
      if (ingredients.length || instructions.length) break;
    }
  } catch (err) {
    console.error('Scrape error:', err.message);
  }

  if (ingredients.length === 0 && instructions.length === 0 && mealieConfigured()) {
    try {
      const mealieResult = await mealieImportFromUrl(url);
      if (mealieResult.ingredients.length || mealieResult.instructions.length) {
        return res.json(mealieResult);
      }
    } catch (err) {
      console.error('Mealie import fallback failed:', err.message);
    }
  }

  if (ingredients.length === 0 && instructions.length === 0) {
    return res.status(422).json({
      error: mealieConfigured()
        ? 'Could not find recipe data at that URL, even with the Mealie fallback.'
        : 'Could not find recipe data at that URL. Adding a Mealie API token in Connected Accounts may help.',
    });
  }

  res.json({ title, ingredients, instructions, image });
});

// Meal library
app.get('/api/meal-library', (req, res) => {
  const data = readJSON(FILES.mealLibrary, { meals: [] });
  const mealsData = readJSON(FILES.meals, { days: {} });

  // Most recent date each meal name appears in the plan (any date the file
  // has an entry for, past or future) — not the same as when it was rated.
  const lastPlannedByName = {};
  for (const [dateKey, day] of Object.entries(mealsData.days || {})) {
    for (const mealName of day.meals || []) {
      const key = mealName.toLowerCase();
      if (!lastPlannedByName[key] || dateKey > lastPlannedByName[key]) {
        lastPlannedByName[key] = dateKey;
      }
    }
  }

  const meals = data.meals.map(m => ({ ...m, lastPlanned: lastPlannedByName[m.name.toLowerCase()] || null }));
  res.json({ meals });
});

app.post('/api/meal-library/save', (req, res) => {
  const { name, image, sourceUrl, sourceName, ingredients, instructions } = req.body;
  if (!name) return res.status(400).json({ error: 'Missing name' });

  const data = readJSON(FILES.mealLibrary, { meals: [] });
  const existing = data.meals.find(m => m.name.toLowerCase() === name.toLowerCase());
  const meal = {
    id: existing ? existing.id : `m${Date.now()}`,
    name,
    // Keep whatever image is already saved if this particular save (e.g. a
    // Mealie result, which doesn't expose one) doesn't carry one.
    image: image || (existing ? existing.image || '' : ''),
    sourceUrl: sourceUrl || '',
    sourceName: sourceName || '',
    ingredients: ingredients || [],
    instructions: instructions || [],
    ratings: existing ? existing.ratings || [] : [],
    averageRating: existing ? existing.averageRating ?? null : null,
  };

  if (existing) Object.assign(existing, meal);
  else data.meals.push(meal);

  writeJSON(FILES.mealLibrary, data);
  res.json({ ok: true, meal });
});

app.post('/api/meal-library/rate', (req, res) => {
  const { mealName, stars, note, date, personId } = req.body;
  if (!mealName) return res.status(400).json({ error: 'Missing mealName' });
  if (stars === undefined || stars === null) return res.status(400).json({ error: 'Missing stars' });

  const meal = rateMealInLibrary(mealName, stars, note, date, personId);
  res.json({ ok: true, meal });
});

app.delete('/api/meal-library/:name', (req, res) => {
  const data = readJSON(FILES.mealLibrary, { meals: [] });
  const before = data.meals.length;
  data.meals = data.meals.filter(m => m.name.toLowerCase() !== req.params.name.toLowerCase());
  if (data.meals.length === before) return res.status(404).json({ error: 'Meal not found' });
  writeJSON(FILES.mealLibrary, data);
  res.json({ ok: true });
});

app.get('/api/meal-library/:name/full', (req, res) => {
  const data = readJSON(FILES.mealLibrary, { meals: [] });
  const meal = data.meals.find(m => m.name.toLowerCase() === req.params.name.toLowerCase());
  if (!meal) return res.status(404).json({ error: 'Meal not found' });
  res.json(meal);
});

app.get('/api/meal-library/:name/notes', (req, res) => {
  const data = readJSON(FILES.mealLibrary, { meals: [] });
  const meal = data.meals.find(m => m.name.toLowerCase() === req.params.name.toLowerCase());
  if (!meal) return res.status(404).json({ error: 'Meal not found' });

  const notes = (meal.ratings || [])
    .filter(r => r.note && r.note.trim())
    .map(r => ({ date: r.date, stars: r.stars, note: r.note, personId: r.personId || null }))
    // Reverse first so same-day ratings come out most-recently-submitted
    // first too (ratings are pushed in submission order); the stable sort
    // that follows then only needs to break ties across different dates.
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date));

  res.json({ notes });
});

// Shopping list
app.get('/api/shopping-list', (req, res) => res.json(readJSON(FILES.shoppingList, { items: [] })));

app.post('/api/shopping-list/add', (req, res) => {
  const { ingredients, mealSource } = req.body;
  const data = readJSON(FILES.shoppingList, { items: [] });

  const added = (ingredients || []).map((ing, i) => ({
    id: `i${Date.now()}${i}${Math.random().toString(36).slice(2, 6)}`,
    name: ing.name,
    amount: ing.amount ?? null,
    unit: ing.unit || '',
    size: String(ing.size || '').trim().replace(/\s+/g, ' '),
    checked: false,
    mealSource: mealSource || 'General',
  }));

  data.items.push(...added);
  writeJSON(FILES.shoppingList, data);
  res.json({ ok: true, items: added });
});

// A list row is free text all the way down: name, how many, the unit and the
// package size a recipe is likely calling for ("12 oz"). Blank fields clear.
app.post('/api/shopping-list/update', (req, res) => {
  const { id, name, amount, unit, size } = req.body;
  const data = readJSON(FILES.shoppingList, { items: [] });
  const item = data.items.find(i => i.id === id);
  if (!item) return res.status(404).json({ error: 'Item not found' });

  const label = String(name || '').trim().replace(/\s+/g, ' ');
  if (!label) return res.status(400).json({ error: 'Give the item a name.' });

  const trimmedAmount = amount === null || amount === undefined ? '' : String(amount).trim();
  item.name = label;
  item.amount = trimmedAmount || null;
  item.unit = String(unit || '').trim();
  item.size = String(size || '').trim().replace(/\s+/g, ' ');
  writeJSON(FILES.shoppingList, data);
  res.json({ ok: true, item });
});

app.post('/api/shopping-list/toggle', (req, res) => {
  const { id } = req.body;
  const data = readJSON(FILES.shoppingList, { items: [] });
  const item = data.items.find(i => i.id === id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  item.checked = !item.checked;
  writeJSON(FILES.shoppingList, data);
  res.json({ ok: true, checked: item.checked });
});

app.post('/api/shopping-list/clear', (req, res) => {
  const data = readJSON(FILES.shoppingList, { items: [] });
  data.items = data.items.filter(i => !i.checked);
  writeJSON(FILES.shoppingList, data);
  res.json({ ok: true });
});

// Undo for "Add all": take back the rows that were just added, by id, so a
// stray tap doesn't leave a dozen items on the list. Only those ids go — a row
// added earlier was never in the set.
app.post('/api/shopping-list/remove', (req, res) => {
  const ids = new Set((Array.isArray(req.body.ids) ? req.body.ids : []).filter(Boolean).map(String));
  const data = readJSON(FILES.shoppingList, { items: [] });
  const before = data.items.length;
  data.items = data.items.filter(item => !ids.has(item.id));
  writeJSON(FILES.shoppingList, data);
  res.json({ ok: true, removed: before - data.items.length });
});

// ── Pantry ───────────────────────────────────────────────────────────────────
// What's already at home, so the plan can stop asking for it. A count is stored
// only to tell "some left" from "none left": recipe amounts arrive from two
// scrapers as free text, so adding them up would be a guess. Matching ignores
// case, extra spaces and one trailing "s" — keep this in step with
// normalizeName() in frontend/src/utils/pantryNeeds.mjs, which compares the
// pantry against the plan.
function pantryKey(name) {
  let key = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (key.length > 3 && key.endsWith('oes')) key = key.slice(0, -2);                 // tomatoes → tomato
  else if (key.length > 4 && key.endsWith('ies')) key = `${key.slice(0, -3)}y`;     // berries → berry
  else if (key.length > 4 && /(?:ch|sh|x|z)es$/.test(key)) key = key.slice(0, -2);  // boxes, dishes
  else if (key.length > 3 && key.endsWith('s') && !/(?:ss|us)$/.test(key)) key = key.slice(0, -1);
  return key;
}

// A count is a whole number on the shelf, or nothing when the household only
// knows there is some: blank, missing and junk all mean "not counted".
function pantryQuantity(raw) {
  if (raw === null || raw === undefined || raw === '' || !Number.isFinite(Number(raw))) return null;
  return Math.max(0, Math.round(Number(raw)));
}

// Adds a name unless something matching is already there, so the same thing
// bought twice doesn't become two entries. A count is optional per item:
// "2 cans" for things that can be counted, nothing for spices and oils, where
// there is no honest number to store. A supplied count always wins, because
// the household is stating what's on the shelf now.
function pantryAdd(data, entry) {
  const given = typeof entry === 'string' ? { name: entry } : (entry || {});
  const label = String(given.name || '').trim().replace(/\s+/g, ' ');
  if (!label) return null;

  const key = pantryKey(label);
  const unit = String(given.unit || '').trim();
  // How big one package is ("12 oz", "1 L"), so a later shop can compare it
  // with what a recipe asks for. Free text for the same reason amounts are.
  const size = String(given.size || '').trim().replace(/\s+/g, ' ');
  const quantity = pantryQuantity(given.quantity);

  const existing = data.items.find(item => pantryKey(item.name) === key);
  if (existing) {
    const sizeChanged = !!(size && existing.size !== size);
    // Nothing counted: the row still only knows "some", but the pack size the
    // shop just recorded (or the household typed) is new information.
    if (quantity === null) {
      if (!sizeChanged) return { item: existing, created: false, updated: false };
      existing.size = size;
      return { item: existing, created: false, updated: true };
    }
    const updated = existing.quantity !== quantity
      || !!(unit && existing.unit !== unit)
      || sizeChanged;
    existing.quantity = quantity;
    if (unit) existing.unit = unit;
    if (size) existing.size = size;
    return { item: existing, created: false, updated };
  }

  const item = { id: `p${Date.now()}${Math.random().toString(36).slice(2, 6)}`, name: label, quantity, unit, size, addedAt: toDateStr(new Date()) };
  data.items.push(item);
  return { item, created: true, updated: false };
}

app.get('/api/pantry', (req, res) => res.json(readJSON(FILES.pantry, { items: [] })));

app.post('/api/pantry/add', (req, res) => {
  const { names } = req.body;
  // The single form is the whole body, so a count and unit sent with it survive.
  const requested = Array.isArray(names) ? names : [req.body];
  const data = readJSON(FILES.pantry, { items: [] });
  const added = [];
  const updated = [];
  const skipped = [];
  for (const candidate of requested) {
    const result = pantryAdd(data, candidate);
    if (!result) continue;
    if (result.created) added.push(result.item);
    else if (result.updated) updated.push(result.item);
    else skipped.push(result.item.name);
  }
  writeJSON(FILES.pantry, data);
  res.json({ ok: true, added, updated, skipped });
});

// Editing an existing row is its own route: a rename has to re-key the list,
// and a name that is already there is a mistake worth saying out loud rather
// than silently merging the two rows.
app.post('/api/pantry/update', (req, res) => {
  const { id, name, quantity, unit, size } = req.body;
  const data = readJSON(FILES.pantry, { items: [] });
  const item = data.items.find(entry => entry.id === id);
  if (!item) return res.status(404).json({ error: 'Item not found' });

  const label = String(name || '').trim().replace(/\s+/g, ' ');
  if (!label) return res.status(400).json({ error: 'Give the item a name.' });

  const key = pantryKey(label);
  if (data.items.some(entry => entry !== item && pantryKey(entry.name) === key)) {
    return res.status(409).json({ error: `${label} is already in the pantry.` });
  }

  item.name = label;
  item.quantity = pantryQuantity(quantity);
  item.unit = String(unit || '').trim();
  item.size = String(size || '').trim().replace(/\s+/g, ' ');
  writeJSON(FILES.pantry, data);
  res.json({ ok: true, item });
});

app.post('/api/pantry/remove', (req, res) => {
  const { id } = req.body;
  const data = readJSON(FILES.pantry, { items: [] });
  const before = data.items.length;
  data.items = data.items.filter(item => item.id !== id);
  if (data.items.length === before) return res.status(404).json({ error: 'Item not found' });
  writeJSON(FILES.pantry, data);
  res.json({ ok: true });
});

// "Cooked": one of each counted ingredient comes off the pantry. Uncounted
// items are left alone on purpose — cooking the chili uses cumin, it doesn't
// finish the jar. `taken` carries the count each item had before, which is
// what cook-undone needs to put it back.
app.post('/api/pantry/consume', (req, res) => {
  const requested = (Array.isArray(req.body.names) ? req.body.names : [])
    .map(name => String(typeof name === 'string' ? name : (name && name.name) || '').trim())
    .filter(Boolean);
  const keys = new Set(requested.map(pantryKey));
  const data = readJSON(FILES.pantry, { items: [] });
  const taken = [];
  const kept = [];
  const stocked = new Set();
  for (const item of data.items) {
    if (!keys.has(pantryKey(item.name))) continue;
    const count = item.quantity;
    // A row already at zero is not stock, so it falls through to `missing`.
    if (typeof count === 'number' && (!Number.isFinite(count) || count <= 0)) continue;
    stocked.add(pantryKey(item.name));
    // No count means "some in the cupboard" — cooking uses cumin, it doesn't
    // finish the jar, so it stays.
    if (typeof count !== 'number') {
      kept.push(item.name);
      continue;
    }
    taken.push({ name: item.name, quantity: count, unit: item.unit || '' });
    item.quantity = count - 1;
  }

  // A recipe can list the same thing twice, so report each missing name once.
  const missing = [];
  for (const name of requested) {
    const key = pantryKey(name);
    if (stocked.has(key) || missing.some(seen => pantryKey(seen) === key)) continue;
    missing.push(name);
  }

  writeJSON(FILES.pantry, data);
  res.json({ ok: true, taken, kept, missing });
});

// Buy → pantry: checked shopping items become pantry stock and leave the list.
app.post('/api/shopping-list/to-pantry', (req, res) => {
  const list = readJSON(FILES.shoppingList, { items: [] });
  const pantry = readJSON(FILES.pantry, { items: [] });
  const moved = [];
  const alreadyHad = [];
  for (const entry of list.items.filter(item => item.checked)) {
    // Bought items are stock, not a count: the list's amount is free text. The
    // package size is worth keeping, though — that is what the shelf holds.
    const result = pantryAdd(pantry, { name: entry.name, size: entry.size });
    if (!result) continue;
    if (result.created) moved.push(result.item.name);
    else alreadyHad.push(result.item.name);
  }
  list.items = list.items.filter(item => !item.checked);
  writeJSON(FILES.shoppingList, list);
  writeJSON(FILES.pantry, pantry);
  res.json({ ok: true, moved, alreadyHad, items: pantry.items });
});

// Tasks
app.get('/api/tasks', (req, res) => res.json(readJSON(FILES.tasks, { lists: [] })));

app.post('/api/tasks/list/add', (req, res) => {
  const { name, color } = req.body;
  const data = readJSON(FILES.tasks, { lists: [] });
  const list = { id: `l${Date.now()}`, name: name || 'New List', color: color || '#2563eb', tasks: [] };
  data.lists.push(list);
  writeJSON(FILES.tasks, data);
  res.json({ ok: true, list });
});

app.post('/api/tasks/list/delete', (req, res) => {
  const { listId } = req.body;
  const data = readJSON(FILES.tasks, { lists: [] });
  data.lists = data.lists.filter(l => l.id !== listId);
  writeJSON(FILES.tasks, data);
  res.json({ ok: true });
});

app.post('/api/tasks/add', (req, res) => {
  const { listId, text } = req.body;
  const data = readJSON(FILES.tasks, { lists: [] });
  const list = data.lists.find(l => l.id === listId);
  if (!list) return res.status(404).json({ error: 'List not found' });
  const task = { id: `t${Date.now()}${Math.random().toString(36).slice(2, 6)}`, text, done: false };
  list.tasks.push(task);
  writeJSON(FILES.tasks, data);
  res.json({ ok: true, task });
});

app.post('/api/tasks/toggle', (req, res) => {
  const { listId, taskId } = req.body;
  const data = readJSON(FILES.tasks, { lists: [] });
  const list = data.lists.find(l => l.id === listId);
  const task = list && list.tasks.find(t => t.id === taskId);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  task.done = !task.done;
  writeJSON(FILES.tasks, data);
  res.json({ ok: true, done: task.done });
});

app.post('/api/tasks/delete', (req, res) => {
  const { listId, taskId } = req.body;
  const data = readJSON(FILES.tasks, { lists: [] });
  const list = data.lists.find(l => l.id === listId);
  if (!list) return res.status(404).json({ error: 'List not found' });
  list.tasks = list.tasks.filter(t => t.id !== taskId);
  writeJSON(FILES.tasks, data);
  res.json({ ok: true });
});

// Routines
app.get('/api/routines', (req, res) => {
  const data = readJSON(FILES.routines, { routines: [] });
  const sorted = [...data.routines].sort((a, b) => {
    const oa = TIME_OF_DAY_ORDER.indexOf(a.timeOfDay);
    const ob = TIME_OF_DAY_ORDER.indexOf(b.timeOfDay);
    return (oa === -1 ? TIME_OF_DAY_ORDER.length : oa) - (ob === -1 ? TIME_OF_DAY_ORDER.length : ob);
  });
  res.json({ routines: sorted });
});

app.post('/api/routines/add', (req, res) => {
  const { title, timeOfDay, people, steps } = req.body;
  if (!title) return res.status(400).json({ error: 'Missing title' });
  const data = readJSON(FILES.routines, { routines: [] });
  const routine = {
    id: `rt${Date.now()}`,
    title,
    timeOfDay: timeOfDay || 'morning',
    people: people || [],
    steps: (steps || []).filter(Boolean).map((name, i) => ({
      id: `rs${Date.now()}${i}${Math.random().toString(36).slice(2, 6)}`,
      name,
      done: false,
      doneAt: null,
    })),
  };
  data.routines.push(routine);
  writeJSON(FILES.routines, data);
  res.json({ ok: true, routine });
});

app.post('/api/routines/toggle-step', (req, res) => {
  const { routineId, stepId } = req.body;
  const data = readJSON(FILES.routines, { routines: [] });
  const routine = data.routines.find(r => r.id === routineId);
  if (!routine) return res.status(404).json({ error: 'Routine not found' });
  const step = routine.steps.find(s => s.id === stepId);
  if (!step) return res.status(404).json({ error: 'Step not found' });
  step.done = !step.done;
  step.doneAt = step.done ? new Date().toISOString() : null;
  writeJSON(FILES.routines, data);
  res.json({ ok: true, done: step.done });
});

app.post('/api/routines/add-step', (req, res) => {
  const { routineId, name } = req.body;
  if (!name) return res.status(400).json({ error: 'Missing name' });
  const data = readJSON(FILES.routines, { routines: [] });
  const routine = data.routines.find(r => r.id === routineId);
  if (!routine) return res.status(404).json({ error: 'Routine not found' });
  const step = { id: `rs${Date.now()}${Math.random().toString(36).slice(2, 6)}`, name, done: false, doneAt: null };
  routine.steps.push(step);
  writeJSON(FILES.routines, data);
  res.json({ ok: true, step });
});

app.post('/api/routines/update', (req, res) => {
  const { id, title, timeOfDay, people } = req.body;
  const data = readJSON(FILES.routines, { routines: [] });
  const routine = data.routines.find(r => r.id === id);
  if (!routine) return res.status(404).json({ error: 'Routine not found' });
  if (title !== undefined) routine.title = title;
  if (timeOfDay !== undefined) routine.timeOfDay = timeOfDay;
  if (people !== undefined) routine.people = people;
  writeJSON(FILES.routines, data);
  res.json({ ok: true, routine });
});

app.delete('/api/routines/:routineId/steps/:stepId', (req, res) => {
  const data = readJSON(FILES.routines, { routines: [] });
  const routine = data.routines.find(r => r.id === req.params.routineId);
  if (!routine) return res.status(404).json({ error: 'Routine not found' });
  routine.steps = routine.steps.filter(s => s.id !== req.params.stepId);
  writeJSON(FILES.routines, data);
  res.json({ ok: true });
});

app.delete('/api/routines/:id', (req, res) => {
  const data = readJSON(FILES.routines, { routines: [] });
  data.routines = data.routines.filter(r => r.id !== req.params.id);
  writeJSON(FILES.routines, data);
  res.json({ ok: true });
});

// ── Homeschool ────────────────────────────────────────────────────────────────

function readHomeschool() {
  const data = readJSON(FILES.homeschool, homeschoolDefault());
  // Ensure a full theme set (fall back to defaults for any missing day).
  data.dayThemes = { ...DEFAULT_DAY_THEMES, ...(data.dayThemes || {}) };
  data.schedules = data.schedules || {};
  data.recentActivities = data.recentActivities || [];
  // Templates are per person, per weekday, and sparse: a weekday is present only
  // while it has shapes. That gives "no template" one representation, keeps a
  // stray Saturday key from ever becoming a column, and cleans up empty days.
  data.templates = data.templates || {};
  for (const [personId, days] of Object.entries(data.templates)) {
    const kept = HOMESCHOOL_DAYS.filter(d => Array.isArray(days && days[d]) && days[d].length > 0);
    if (kept.length) data.templates[personId] = Object.fromEntries(kept.map(d => [d, days[d]]));
    else delete data.templates[personId];
  }
  return data;
}

app.get('/api/homeschool', (req, res) => {
  const data = readHomeschool();
  const { start, end } = req.query;

  let startDate, endDate;
  if (start && end) {
    startDate = parseDateStr(start);
    endDate = parseDateStr(end);
  } else {
    const bounds = getWeekBounds(new Date());
    startDate = new Date(bounds.start);
    endDate = new Date(bounds.end);
    endDate.setDate(endDate.getDate() + 14);
  }

  const schedules = {};
  for (const [personId, personSchedule] of Object.entries(data.schedules)) {
    schedules[personId] = {};
    for (const d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
      const key = toDateStr(d);
      schedules[personId][key] = (personSchedule && personSchedule[key]) || [];
    }
  }

  res.json({ dayThemes: data.dayThemes, schedules, templates: data.templates, recentActivities: data.recentActivities });
});

app.post('/api/homeschool/theme', (req, res) => {
  const { day, theme } = req.body;
  if (!HOMESCHOOL_DAYS.includes(day)) return res.status(400).json({ error: 'Invalid day' });
  if (typeof theme !== 'string' || !theme.trim()) return res.status(400).json({ error: 'Missing theme' });
  const data = readHomeschool();
  data.dayThemes[day] = theme.trim();
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, dayThemes: data.dayThemes });
});

// ── Homeschool weekly templates ───────────────────────────────────────────────
// A template is a weekday-shaped plan — `templates[personId].Mon = [shape]` —
// where a shape is an activity minus its id and done flag. It is what activities
// get created from, never a set of activities, so applying one always produces
// fresh, unchecked instances. Seeded from a real week so nobody has to describe
// their typical week from scratch.

// One inverted copy of HOMESCHOOL_DOW_OFFSET, so weekday spelling lives once.
const HOMESCHOOL_DAY_BY_DOW = Object.fromEntries(
  Object.entries(HOMESCHOOL_DOW_OFFSET).map(([day, offset]) => [offset, day])
);

const TEMPLATE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function templateShape(activity) {
  return {
    title: activity.title,
    type: activity.type || 'anytime',
    time: activity.time || '',
    url: activity.url || '',
  };
}

function nextHomeschoolId() {
  return `hs${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
}

function parseWeekStart(value) {
  return typeof value === 'string' && TEMPLATE_DATE_RE.test(value) ? parseDateStr(value) : null;
}

function weekdayDate(start, offset) {
  return toDateStr(new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset));
}

// Write one weekday's shapes, or drop it — and drop the person with their last
// weekday — so an empty template never sits in the store looking like a plan.
function setTemplateDay(data, personId, day, shapes) {
  const person = data.templates[personId] || {};
  if (shapes.length) person[day] = shapes;
  else delete person[day];
  if (Object.keys(person).length) data.templates[personId] = person;
  else delete data.templates[personId];
}

// Snapshot one date's activities as that weekday's template. The weekday is
// derived from the date server-side, so a client can't file a Monday under Tue.
app.post('/api/homeschool/template/save-day', (req, res) => {
  const { personId, date } = req.body;
  const start = personId && TEMPLATE_DATE_RE.test(date || '') ? parseDateStr(date) : null;
  if (!start) return res.status(400).json({ error: 'personId and a date are required' });
  const day = HOMESCHOOL_DAY_BY_DOW[start.getDay()];
  if (!day) return res.status(400).json({ error: 'Weekends have no template' });

  const data = readHomeschool();
  const source = (data.schedules[personId] && data.schedules[personId][date]) || [];
  setTemplateDay(data, personId, day, source.map(templateShape));
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, count: source.length, templates: data.templates });
});

// Removing a weekday is its own action: emptying that day in the real week would
// throw away what actually happened there.
app.post('/api/homeschool/template/clear-day', (req, res) => {
  const { personId, day } = req.body;
  if (!personId || !HOMESCHOOL_DAYS.includes(day)) {
    return res.status(400).json({ error: 'personId and a weekday are required' });
  }
  const data = readHomeschool();
  setTemplateDay(data, personId, day, []);
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, templates: data.templates });
});

// Snapshot Mon–Fri of one week. Weekdays with nothing planned drop out of the
// template, so saving a week also clears the days you emptied.
app.post('/api/homeschool/template/save-week', (req, res) => {
  const { personId, weekStart } = req.body;
  const start = personId && parseWeekStart(weekStart);
  if (!start) return res.status(400).json({ error: 'personId and a week start date are required' });

  const data = readHomeschool();
  for (const [day, offset] of Object.entries(HOMESCHOOL_DOW_OFFSET)) {
    const date = weekdayDate(start, offset);
    const list = (data.schedules[personId] && data.schedules[personId][date]) || [];
    setTemplateDay(data, personId, day, list.map(templateShape));
  }
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, templates: data.templates });
});

// Copy one person's template onto one week inside an already-read store. The
// default only fills days with nothing planned yet; `replace` rebuilds each
// templated day from scratch, which also drops that day's checkmarks.
function applyTemplateToWeek(data, personId, start, replace) {
  const template = data.templates[personId] || {};
  const schedule = (data.schedules[personId] = data.schedules[personId] || {});
  const week = {};
  let applied = 0;
  let skipped = 0;

  for (const [day, offset] of Object.entries(HOMESCHOOL_DOW_OFFSET)) {
    const date = weekdayDate(start, offset);
    const existing = schedule[date] || [];
    const shapes = template[day];
    if (!shapes) {
      week[date] = existing;
      continue;
    }
    if (!replace && existing.length) {
      skipped += existing.length;
      week[date] = existing;
      continue;
    }
    week[date] = shapes.map(shape => ({ id: nextHomeschoolId(), ...shape, done: false }));
    schedule[date] = week[date];
    applied += week[date].length;
  }

  return { applied, skipped, week };
}

app.post('/api/homeschool/template/apply', (req, res) => {
  const { personId, weekStart, mode } = req.body;
  const start = personId && parseWeekStart(weekStart);
  if (!start) return res.status(400).json({ error: 'personId and a week start date are required' });

  const data = readHomeschool();
  const { applied, skipped, week } = applyTemplateToWeek(data, personId, start, mode === 'replace');
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, applied, skipped, schedules: { [personId]: week }, templates: data.templates });
});

// Every child at once, scoped by template ownership: only someone with template
// days can be written to, so an adult — or a child who was never set up — is
// untouched by construction.
app.post('/api/homeschool/template/apply-all', (req, res) => {
  const { weekStart, mode } = req.body;
  const start = parseWeekStart(weekStart);
  if (!start) return res.status(400).json({ error: 'A week start date is required' });

  const data = readHomeschool();
  const schedules = {};
  let applied = 0;
  let skipped = 0;
  let children = 0;
  for (const personId of Object.keys(data.templates)) {
    const result = applyTemplateToWeek(data, personId, start, mode === 'replace');
    schedules[personId] = result.week;
    applied += result.applied;
    skipped += result.skipped;
    children += 1;
  }
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, applied, skipped, children, schedules, templates: data.templates });
});

app.post('/api/homeschool/activity/add', (req, res) => {
  const { personId, date, title, type, time, url } = req.body;
  if (!personId) return res.status(400).json({ error: 'Missing personId' });
  if (!date) return res.status(400).json({ error: 'Missing date' });
  if (typeof title !== 'string' || !title.trim()) return res.status(400).json({ error: 'Missing title' });

  const data = readHomeschool();
  if (!data.schedules[personId]) data.schedules[personId] = {};
  if (!data.schedules[personId][date]) data.schedules[personId][date] = [];

  const activity = {
    id: nextHomeschoolId(),
    title: title.trim(),
    type: type || 'anytime',
    time: type === 'scheduled' ? (time || '') : '',
    url: (url || '').trim(),
    done: false,
  };
  data.schedules[personId][date].push(activity);

  // Update shared recent-activities list: case-insensitive dedupe, most recent
  // first, capped at 12.
  const t = activity.title;
  data.recentActivities = [
    t,
    ...data.recentActivities.filter(r => r.toLowerCase() !== t.toLowerCase()),
  ].slice(0, 12);

  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, activity, recentActivities: data.recentActivities });
});

app.post('/api/homeschool/activity/toggle', (req, res) => {
  const { personId, date, activityId } = req.body;
  const data = readHomeschool();
  const list = data.schedules[personId] && data.schedules[personId][date];
  if (!list) return res.status(404).json({ error: 'Not found' });
  const activity = list.find(a => a.id === activityId);
  if (!activity) return res.status(404).json({ error: 'Activity not found' });
  activity.done = !activity.done;
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, done: activity.done });
});

app.delete('/api/homeschool/activity/:personId/:date/:activityId', (req, res) => {
  const { personId, date, activityId } = req.params;
  const data = readHomeschool();
  const list = data.schedules[personId] && data.schedules[personId][date];
  if (!list) return res.status(404).json({ error: 'Not found' });
  data.schedules[personId][date] = list.filter(a => a.id !== activityId);
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true });
});

// ── Reminders ─────────────────────────────────────────────────────────────────

app.get('/api/reminders', (req, res) => {
  res.json(readJSON(FILES.reminders, { reminders: [] }));
});

function parseDisplayHours(value, fallback) {
  const n = Number(value);
  return value !== undefined && value !== null && value !== '' && Number.isFinite(n) ? n : fallback;
}

app.post('/api/reminders/add', (req, res) => {
  const { message, dayOfWeek, recurrence, startDate, displayHours } = req.body;
  if (!message) return res.status(400).json({ error: 'Missing message' });
  const dow = Number(dayOfWeek);
  if (Number.isNaN(dow) || dow < 0 || dow > 6) return res.status(400).json({ error: 'Invalid dayOfWeek' });

  const data = readJSON(FILES.reminders, { reminders: [] });
  const reminder = {
    id: `rem${Date.now()}`,
    message,
    dayOfWeek: dow,
    recurrence: recurrence === 'biweekly' ? 'biweekly' : 'weekly',
    startDate: startDate || toDateStr(new Date()),
    displayHours: parseDisplayHours(displayHours, 24),
  };
  data.reminders.push(reminder);
  writeJSON(FILES.reminders, data);
  res.json({ ok: true, reminder });
});

app.post('/api/reminders/update', (req, res) => {
  const { id, message, dayOfWeek, recurrence, startDate, displayHours } = req.body;
  const data = readJSON(FILES.reminders, { reminders: [] });
  const reminder = data.reminders.find(r => r.id === id);
  if (!reminder) return res.status(404).json({ error: 'Reminder not found' });

  if (message !== undefined) reminder.message = message;
  if (dayOfWeek !== undefined) reminder.dayOfWeek = Number(dayOfWeek);
  if (recurrence !== undefined) reminder.recurrence = recurrence === 'biweekly' ? 'biweekly' : 'weekly';
  if (startDate !== undefined) reminder.startDate = startDate;
  if (displayHours !== undefined) reminder.displayHours = parseDisplayHours(displayHours, reminder.displayHours);

  writeJSON(FILES.reminders, data);
  res.json({ ok: true, reminder });
});

app.delete('/api/reminders/:id', (req, res) => {
  const data = readJSON(FILES.reminders, { reminders: [] });
  data.reminders = data.reminders.filter(r => r.id !== req.params.id);
  writeJSON(FILES.reminders, data);
  res.json({ ok: true });
});

app.get('/api/reminders/active', (req, res) => {
  const data = readJSON(FILES.reminders, { reminders: [] });
  const now = new Date();
  const active = data.reminders.filter(r => isReminderActiveNow(r, now));
  res.json({ reminders: active });
});

// ── Photos / Screensaver ─────────────────────────────────────────────────────

const photoStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, PHOTOS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `photo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
  },
});

const photoUpload = multer({
  storage: photoStorage,
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: photoFileFilter,
});

function listPhotos() {
  return fs.readdirSync(PHOTOS_DIR)
    .filter(f => PHOTO_EXTS.includes(path.extname(f).toLowerCase()))
    .map(filename => ({ filename, url: `/api/photos/file/${filename}` }));
}

app.get('/api/photos', (req, res) => {
  res.json(listPhotos());
});

app.get('/api/photos/file/:filename', (req, res) => {
  const filename = path.basename(req.params.filename);
  const filePath = path.join(PHOTOS_DIR, filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Photo not found' });
  res.sendFile(filePath);
});

app.get('/api/photos/settings', (req, res) => {
  res.json(readJSON(FILES.photosSettings, DEFAULT_PHOTO_SETTINGS));
});

app.post('/api/photos/settings', (req, res) => {
  const { inactivityMinutes, transitionSeconds, brightness } = req.body;
  const settings = {
    inactivityMinutes: Number(inactivityMinutes) || DEFAULT_PHOTO_SETTINGS.inactivityMinutes,
    transitionSeconds: Number(transitionSeconds) || DEFAULT_PHOTO_SETTINGS.transitionSeconds,
    brightness: Number(brightness) || DEFAULT_PHOTO_SETTINGS.brightness,
  };
  writeJSON(FILES.photosSettings, settings);
  res.json({ ok: true, settings });
});

app.get('/api/settings/grown-up-pin', (req, res) => {
  const record = readJSON(FILES.grownUpPin, null);
  res.json({ isSet: !!(record && record.hash) });
});

// Setting the first PIN is open; changing or clearing it takes the current
// PIN, so a kid can't simply reset the gate from Manage.
app.post('/api/settings/grown-up-pin', (req, res) => {
  const { pin, currentPin } = req.body;
  const record = readJSON(FILES.grownUpPin, null);
  if (record && record.hash) {
    const status = checkGrownUpPin(currentPin);
    if (status !== 'ok') return sendPinRefusal(res, status);
  }

  const next = String(pin ?? '');
  if (next === '') {
    clearGrownUpTokens();
    writeJSON(FILES.grownUpPin, null);
    return res.json({ ok: true, isSet: false });
  }
  if (!/^\d{4,8}$/.test(next)) {
    return res.status(400).json({ error: 'Use 4 to 8 digits.' });
  }
  // Every PIN comes with a one-time recovery code for the day it is forgotten.
  // It is shown once to be written down, stored only as a hash, and replaced
  // whenever the PIN changes.
  const recoveryCode = formatRecoveryCode(makeRecoveryCode());
  writeJSON(FILES.grownUpPin, {
    ...hashSecret(next),
    recovery: hashSecret(normalizeRecoveryCode(recoveryCode)),
  });
  clearGrownUpTokens();
  res.json({ ok: true, isSet: true, recoveryCode, token: issueGrownUpToken() });
});

// A forgotten PIN is recovered with that code and replaced in one step. A wrong
// code shares the PIN's tries and lock, and a used code is gone, so recovery is
// no easier to guess than the PIN itself.
app.post('/api/settings/grown-up-pin/recover', (req, res) => {
  const record = readJSON(FILES.grownUpPin, null);
  if (!record || !record.hash) return sendPinRefusal(res, 'unset');
  if (record.lockedUntil && Date.now() < record.lockedUntil) return sendPinRefusal(res, 'locked');

  const next = String(req.body.pin ?? '');
  if (!/^\d{4,8}$/.test(next)) {
    return res.status(400).json({ error: 'Use 4 to 8 digits.' });
  }
  if (!record.recovery) {
    return res.status(409).json({
      error: 'This PIN has no recovery code. Delete grown-up-pin.json in the dashboard data folder to start again.',
    });
  }
  if (!matchesSecret(normalizeRecoveryCode(req.body.code), record.recovery)) {
    return sendPinRefusal(res, recordPinFailure(record) === 'locked' ? 'locked' : 'wrong');
  }

  const recoveryCode = formatRecoveryCode(makeRecoveryCode());
  writeJSON(FILES.grownUpPin, {
    ...hashSecret(next),
    recovery: hashSecret(normalizeRecoveryCode(recoveryCode)),
  });
  clearGrownUpTokens();
  res.json({ ok: true, isSet: true, recoveryCode, token: issueGrownUpToken() });
});

// A PIN set before recovery codes existed has none to unlock with, so every
// correct unlock of it shows a candidate code — but stores nothing. Only the
// code the parent saves below counts, so a reload costs nothing but a fresh
// code instead of leaving the PIN unrecoverable.
app.post('/api/settings/grown-up-pin/verify', (req, res) => {
  const status = checkGrownUpPin(req.body.pin);
  if (status !== 'ok') return sendPinRefusal(res, status);
  const token = issueGrownUpToken();
  const record = readJSON(FILES.grownUpPin, null);
  if (record && !record.recovery) {
    return res.json({ ok: true, token, recoveryCode: formatRecoveryCode(makeRecoveryCode()) });
  }
  res.json({ ok: true, token });
});

// Saving takes the PIN again, so a kid who somehow saw a code can't make it
// the way back in, and a wrong PIN is counted like any other wrong try.
app.post('/api/settings/grown-up-pin/recovery', (req, res) => {
  const status = checkGrownUpPin(req.body.pin);
  if (status !== 'ok') return sendPinRefusal(res, status);
  const record = readJSON(FILES.grownUpPin, null);
  if (!record) return sendPinRefusal(res, 'unset');
  // Never replace a code that is already saved — that one still works.
  if (record.recovery) return res.json({ ok: true, isSet: true });
  const code = normalizeRecoveryCode(req.body.code);
  if (!/^[A-Z0-9]{8}$/.test(code)) {
    return res.status(400).json({ error: 'Enter the 8-character recovery code.' });
  }
  writeJSON(FILES.grownUpPin, { ...record, recovery: hashSecret(code) });
  res.json({ ok: true, isSet: true });
});

app.get('/api/settings/general', (req, res) => {
  res.json(readJSON(FILES.generalSettings, DEFAULT_GENERAL_SETTINGS));
});

app.post('/api/settings/general', (req, res) => {
  const current = readJSON(FILES.generalSettings, DEFAULT_GENERAL_SETTINGS);
  const { hiddenNavItems, hiddenHomePanels, navLabels, countdownHideAfterDays, routineTimeCutoffs, homeCalendarView, hideRecipeSourceLinks, showMealsOnHome, showChoreCelebration, chorePause } = req.body;
  // Refuse a backwards range instead of quietly clearing the pause that's set.
  if (chorePause !== undefined && chorePause !== null && !parseChorePause(chorePause)) {
    return res.status(400).json({ error: 'The pause must end on or after the day it starts.' });
  }
  const parsedHideAfterDays = Number(countdownHideAfterDays);
  const settings = {
    hiddenNavItems: Array.isArray(hiddenNavItems)
      ? hiddenNavItems.filter(id => TOGGLEABLE_NAV_ITEMS.includes(id))
      : current.hiddenNavItems,
    hiddenHomePanels: Array.isArray(hiddenHomePanels)
      ? hiddenHomePanels.filter(id => HOME_PANEL_IDS.includes(id))
      : (current.hiddenHomePanels || []),
    navLabels: navLabels !== undefined
      ? sanitizeNavLabels(navLabels, current.navLabels)
      : (current.navLabels || {}),
    countdownHideAfterDays: Number.isFinite(parsedHideAfterDays) && parsedHideAfterDays >= 0
      ? parsedHideAfterDays
      : current.countdownHideAfterDays,
    routineTimeCutoffs: parseRoutineTimeCutoffs(routineTimeCutoffs, current.routineTimeCutoffs || DEFAULT_ROUTINE_TIME_CUTOFFS),
    homeCalendarView: VALID_CALENDAR_VIEWS.includes(homeCalendarView)
      ? homeCalendarView
      : (current.homeCalendarView || 'month'),
    hideRecipeSourceLinks: hideRecipeSourceLinks !== undefined
      ? !!hideRecipeSourceLinks
      : (current.hideRecipeSourceLinks || false),
    showMealsOnHome: showMealsOnHome !== undefined
      ? !!showMealsOnHome
      : (current.showMealsOnHome || false),
    showChoreCelebration: showChoreCelebration !== undefined
      ? !!showChoreCelebration
      : (current.showChoreCelebration !== false),
    chorePause: chorePause !== undefined
      ? parseChorePause(chorePause)
      : parseChorePause(current.chorePause),
  };
  writeJSON(FILES.generalSettings, settings);
  res.json({ ok: true, settings });
});

app.get('/api/photos/fetch-url', async (req, res) => {
  try {
    const { url } = req.query;
    if (!url) return res.status(400).json({ error: 'Missing url parameter' });

    const r = await fetch(url);
    if (!r.ok) return res.status(400).json({ error: `Failed to fetch image: ${r.status}` });

    const contentType = (r.headers.get('content-type') || '').split(';')[0].trim();
    const ext = PHOTO_EXT_BY_MIME[contentType];
    if (!ext) return res.status(400).json({ error: 'URL does not point to a supported image type' });

    const buffer = Buffer.from(await r.arrayBuffer());
    const filename = `url_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`;
    fs.writeFileSync(path.join(PHOTOS_DIR, filename), buffer);
    res.json({ ok: true, filename });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/photos/upload', (req, res) => {
  photoUpload.single('photo')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    res.json({ ok: true, filename: req.file.filename });
  });
});

app.delete('/api/photos/:filename', (req, res) => {
  const filename = path.basename(req.params.filename);
  const filePath = path.join(PHOTOS_DIR, filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Photo not found' });
  fs.unlinkSync(filePath);
  res.json({ ok: true });
});

// ── Countdowns ────────────────────────────────────────────────────────────────

app.get('/api/countdowns', (req, res) => {
  const data = readJSON(FILES.countdowns, { countdowns: [] });
  const sorted = [...data.countdowns].sort((a, b) => a.date.localeCompare(b.date));
  res.json({ countdowns: sorted });
});

app.post('/api/countdowns/add', (req, res) => {
  const { name, emoji, date, color } = req.body;
  const data = readJSON(FILES.countdowns, { countdowns: [] });
  const countdown = {
    id: `cd${Date.now()}`,
    name,
    emoji: emoji || '📅',
    date,
    color: color || '#3b82f6',
  };
  data.countdowns.push(countdown);
  writeJSON(FILES.countdowns, data);
  res.json({ ok: true, countdown });
});

app.post('/api/countdowns/update', (req, res) => {
  const { id, name, emoji, date, color } = req.body;
  const data = readJSON(FILES.countdowns, { countdowns: [] });
  const countdown = data.countdowns.find(c => c.id === id);
  if (!countdown) return res.status(404).json({ error: 'Countdown not found' });
  if (name !== undefined) countdown.name = name;
  if (emoji !== undefined) countdown.emoji = emoji;
  if (date !== undefined) countdown.date = date;
  if (color !== undefined) countdown.color = color;
  writeJSON(FILES.countdowns, data);
  res.json({ ok: true, countdown });
});

app.delete('/api/countdowns/:id', (req, res) => {
  const data = readJSON(FILES.countdowns, { countdowns: [] });
  data.countdowns = data.countdowns.filter(c => c.id !== req.params.id);
  writeJSON(FILES.countdowns, data);
  res.json({ ok: true });
});

// ── Start ─────────────────────────────────────────────────────────────────────

checkDataDirWritable(DATA_DIR);
initDefaults();
migrateChoreRewards();
migrateMealsToDays();
migrateMealLibrary();
migrateHomeschoolToDates();
resetChores();
randomizeWeeklyChores();

const PORT = process.env.PORT || 3001;
console.log(`[startup] using timezone "${APP_TIMEZONE}" — local time now: ${new Date().toLocaleString('en-US', { timeZone: APP_TIMEZONE })}`);

app.listen(PORT, () => console.log(`Family Dashboard backend running on port ${PORT}`));
