// Calendar-week helpers. This is the backend's copy of the frontend's
// frontend/src/utils/weekDates.js getWeekBounds — the two can't share a module
// because each image builds from its own directory. Each side has a test that
// pins the same hardcoded weeks (test/weekDates.test.mjs here,
// frontend/test/weekDates.test.mjs there), so the copies can't drift.

function toDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseDateStr(str) {
  const [y, m, d] = str.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// Returns { start, end } Date objects (midnight, local time) for the
// Sunday-starting week that contains `date`.
function getWeekBounds(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const start = new Date(d);
  start.setDate(d.getDate() - d.getDay());
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return { start, end };
}

// Sunday-starting week-bounds, mirroring getWeekBounds() but for reminder date keys.
function weekStartFromDateKey(dateKey) {
  return getWeekBounds(parseDateStr(dateKey)).start;
}

module.exports = { toDateStr, parseDateStr, getWeekBounds, weekStartFromDateKey };
