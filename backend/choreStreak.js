// Chore-streak rules shared by the Chores board (server.js) and the
// Achievements tab (achievements.js), so badge thresholds and paused-day
// handling can't drift apart.

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

// Streak badges, in days. The first time each is earned it joins choreBadges
// and stays, so it outlives the rolling celebrated-day history;
// choreBadgeCounts keeps how many runs reached each target.
const CHORE_BADGE_DAYS = [7, 30];

// The 100-day badge is repeatable: every completed 100-day run adds a prestige
// star, so there's still something to chase once the one-off badges are done.
const CHORE_PRESTIGE_DAYS = 100;
const CHORE_STREAK_DAYS = [...CHORE_BADGE_DAYS, CHORE_PRESTIGE_DAYS];

// A pause is one inclusive run of household-local dates — a holiday, say. No
// celebration cards fire on those days, and they don't break a streak.
function isPausedDay(dateKey, pause) {
  if (!pause || !DATE_KEY_RE.test(pause.start || '')) return false;
  return dateKey >= pause.start && dateKey <= (pause.end || pause.start);
}

// Step a YYYY-MM-DD key by whole days on a UTC-noon anchor, so DST can't turn
// a step into 23 or 25 hours.
function shiftDayKey(key, days) {
  return new Date(new Date(`${key}T12:00:00Z`).getTime() + days * DAY_MS)
    .toISOString().slice(0, 10);
}

// The chore run as it stands today. It stays alive while every day between the
// last celebrated day and today is a paused day; a real missed day ends it.
// Mirrors nextStreak() in server.js, but without writing anything. Shared by
// the Achievements tab and the Chores board's next-badge hint.
function liveChoreStreak(person, todayKey, pause) {
  const stored = person && person.choreStreak;
  if (!stored || !Number.isFinite(stored.count) || stored.count <= 0) return 0;
  if (!DATE_KEY_RE.test(stored.last || '') || stored.last > todayKey) return 0;
  if (stored.last === todayKey) return stored.count;
  for (let day = shiftDayKey(stored.last, 1); day < todayKey; day = shiftDayKey(day, 1)) {
    if (!isPausedDay(day, pause)) return 0;
  }
  return stored.count;
}

// How many times each badge has been earned. The 7- and 30-day counts live in
// choreBadgeCounts, and the 100-day count lives in chorePrestige. A held badge
// with no stored count (data from before counts were kept) still counts as one.
function badgeCounts(record) {
  const badges = Array.isArray(record && record.choreBadges) ? record.choreBadges : [];
  const stored = record && record.choreBadgeCounts && typeof record.choreBadgeCounts === 'object'
    ? record.choreBadgeCounts
    : {};
  const count = (days, n) => Math.max(Number.isInteger(n) && n > 0 ? n : 0, badges.includes(days) ? 1 : 0);
  const counts = {};
  for (const days of CHORE_BADGE_DAYS) counts[days] = count(days, stored[days]);
  counts[CHORE_PRESTIGE_DAYS] = count(CHORE_PRESTIGE_DAYS, record && record.chorePrestige);
  return counts;
}

module.exports = {
  DATE_KEY_RE,
  CHORE_BADGE_DAYS,
  CHORE_PRESTIGE_DAYS,
  CHORE_STREAK_DAYS,
  badgeCounts,
  isPausedDay,
  liveChoreStreak,
  shiftDayKey,
};
