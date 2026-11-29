# Homeschool Weekly Templates — Implementation Plan

> **For agentic workers:** implement task by task in order. Each task ends with a checkable result. Steps use `- [ ]`.
> No test runner exists in this repo (backend has no test deps, frontend has none). Verification is a throwaway node script against a temp data dir plus a frontend build — described once in *Verification harness* and reused by every task.

**Goal:** Stop re-typing the whole homeschool week. Each child gets a "typical week" template that can be seeded from a real week and applied to future weeks — for one child or all of them — without losing hand-entered changes.

**Architecture:** One new `templates` map inside the existing `data/homeschool.json`, keyed by `personId` then weekday (`Mon`…`Fri`), holding activity *shapes* (`title`, `type`, `time`, `url`) with no `id` and no `done`. It is **sparse** — a weekday exists only while it has shapes — so "no template for Tuesday" has exactly one representation. Five endpoints in the existing homeschool section of `backend/server.js` seed, clear and apply templates; `GET /api/homeschool` returns `templates`. The frontend gets one modal, in its own file, on the Homeschool tab; nothing else changes shape.

**Tech Stack:** Express 4 + Node, flat JSON on disk (`readJSON`/`writeJSON`), React 18 + Vite, inline style objects, no new dependencies.

**Spec:** this plan argues from the approved approach in the conversation — *weekly template, per child, seeded from a real week, filling empty days only by default, applicable to all children at once*. There is no separate design document.

## As shipped

The tasks below are the plan that was followed; this section is the contract that actually shipped after the post-implementation review. Where a task's snippet disagrees with this table, this table wins.

| Endpoint | Request | Response |
| --- | --- | --- |
| `GET /api/homeschool?start&end` | — | `{ dayThemes, schedules, templates, recentActivities }` |
| `POST /api/homeschool/template/save-day` | `{ personId, date }` | `{ ok, count, templates }` |
| `POST /api/homeschool/template/clear-day` | `{ personId, day }` | `{ ok, templates }` |
| `POST /api/homeschool/template/save-week` | `{ personId, weekStart }` | `{ ok, templates }` |
| `POST /api/homeschool/template/apply` | `{ personId, weekStart, mode? }` | `{ ok, applied, skipped, schedules: { [personId]: { date: Activity[] } }, templates }` |
| `POST /api/homeschool/template/apply-all` | `{ weekStart, mode? }` | `{ ok, applied, skipped, children, schedules: { [personId]: { date: Activity[] } }, templates }` |

Shapes and rules as shipped:

- **`templates` is sparse.** `templates[personId][day]` exists only when that weekday has at least one shape; there are no empty arrays and no empty person objects. `readHomeschool()` prunes legacy `[]` days, stray `Sat`/`Sun` keys and template-less people on every read, so old files self-heal.
- **`applied` and `skipped` are totals** (numbers), not per-weekday maps. `apply` returns one schedule keyed by `personId` — the same shape `apply-all` returns — so the client merges both responses through one code path.
- **`schedules` covers the target week only**, all five weekdays, including days the apply left alone.
- `mode` is `fill-empty` unless it is exactly `replace`; anything else (including absent) is the safe default.
- `save-day` derives the weekday from `date` server-side and answers `400 {"error":"Weekends have no template"}` for a Saturday or Sunday.
- `save-day` on a day with no activities, and `clear-day`, both remove that weekday — the difference is only where the data came from.
- Shared helpers in `server.js`: `HOMESCHOOL_DAY_BY_DOW`, `TEMPLATE_DATE_RE`, `templateShape`, `nextHomeschoolId`, `parseWeekStart`, `weekdayDate`, `setTemplateDay`, `applyTemplateToWeek`.
- The modal lives in `frontend/src/components/HomeschoolTemplateModal.jsx` with its own style object; `Homeschool.jsx` keeps the header button (`Icon name="clipboard-list"`). Target buttons come from the three week ranges' own labels.

## Global Constraints

- **Mon–Fri only.** Saturday and Sunday are never template keys and never receive applied activities.
- **Plain JavaScript.** No TypeScript, no new npm dependencies on either side.
- **Dates are local date strings** (`YYYY-MM-DD`) built with the existing `toDateStr` / `getWeekBounds` helpers, never `toISOString()`. The container's `TZ` decides what "today" means.
- **Applied activities are fresh instances:** new `id` (`hs…` format), `done: false`.
- **Nothing is applied implicitly.** Every write to a week's schedule comes from an explicit button press, and `replace` mode must be visibly distinct from the default.
- **Storage stays in `data/homeschool.json`.** No new files under `FILES`, no change to `docker-compose.yml`, no data migration for existing installs (missing `templates` reads as `{}`).
- **Apply-all is scoped by the templates themselves**, not by a children list: only people who actually have template days can be touched, so an adult who never seeded one cannot be affected.
- **Do not stage `.claude/` or `skills-lock.json`.** They are untracked leftovers from an earlier tooling install and are not part of this work.
- **Match the surrounding code:** section-header comments in `server.js`, inline style objects — `s.*` in `Homeschool.jsx`, `m.*` inside the modal's own file.

## Review Focus

The failure modes most likely to bite a household using this:

1. **A day with hand-entered activities gets wiped by the default apply.** `fill-empty` must skip any day that already has *any* activity — not just a matching one.
2. **Completed checkmarks survive a replace.** Replaced days must come back unchecked; a stale `done: true` would tell a kid they finished work they never did.
3. **A template lands on the wrong weekday.** Deriving the weekday from a date (not from a client string), and rejecting Saturday/Sunday with a 400, keeps `templates.Mon` meaning Monday.
4. **A second child inherits the first child's template.** Every endpoint keys on `personId`; applying for the selected child must never touch another child's dates.
5. **Apply-all reaches a person it shouldn't.** It iterates template owners only; because storage is sparse, having a key in `templates` already means having a templated weekday.
6. **The tablet and the container disagree about which week "this week" is.** The client sends explicit `weekStart` / `date` strings; the server must not re-derive "today" on its own when the client already answered.

---

## Verification harness

Run the backend outside Docker against a scratch directory (Task 0 makes this possible):

```bash
mkdir -p /tmp/hs-data
DATA_DIR=/tmp/hs-data PORT=3999 node backend/server.js &
```

Seed a child and a week, then exercise the endpoints with `curl`. The script is throwaway (`/tmp/verify-hs.sh`), not committed — the repo has no test harness to put it in:

```bash
B=http://localhost:3999/api
curl -s -XPOST $B/people/add -H 'Content-Type: application/json' \
  -d '{"name":"Kid Test","type":"child","color":"#0d9488"}'   # note the returned id
curl -s -XPOST $B/homeschool/activity/add -H 'Content-Type: application/json' \
  -d '{"personId":"<id>","date":"2026-12-02","title":"Math","type":"morning"}'
```

Each task's checks say what to assert. Frontend verification is `cd frontend && npm install && npm run build`.

---

## Task 0: Let the data directory be overridden

**Why:** `DATA_DIR` is the literal `/app/data`, which only exists inside the container, so the backend cannot run (or be checked) anywhere else. One line, no behaviour change when the variable is unset.

**Files:**
- Modify: `backend/server.js:15`

- [ ] **Step 1: Change the constant**

```js
// Default matches the container's bind mount; DATA_DIR lets the backend run
// against a scratch directory outside Docker for checks.
const DATA_DIR = process.env.DATA_DIR || '/app/data';
```

- [ ] **Step 2: Check it boots and seeds**

Run: `DATA_DIR=/tmp/hs-data PORT=3999 node backend/server.js &` then `curl -s localhost:3999/api/health`
Expected: `{"ok":true}` and `/tmp/hs-data/homeschool.json` now exists with `dayThemes`, `schedules`, `recentActivities`.

- [ ] **Step 3: Commit** (hold until the work is approved as a whole, if preferred)

```bash
git add backend/server.js
git commit -m "Allow DATA_DIR to be overridden for local runs"
```

---

## Task 1: Add `templates` to the store and the GET response

**Files:**
- Modify: `backend/server.js` — `homeschoolDefault()` (~line 55), `readHomeschool()` (~2699), `GET /api/homeschool` (~2708)

**Interfaces:**
- Produces: `templates: { [personId]: { Mon?: Activity[], … } }` on `GET /api/homeschool`, where `Activity = { title, type, time, url }`.

- [ ] **Step 1: Extend the default and the reader**

```js
function homeschoolDefault() {
  return { dayThemes: { ...DEFAULT_DAY_THEMES }, schedules: {}, templates: {}, recentActivities: [] };
}
```

In `readHomeschool()`, after the existing normalisation:

```js
data.templates = data.templates || {};
for (const [personId, days] of Object.entries(data.templates)) {
  const kept = HOMESCHOOL_DAYS.filter(d => Array.isArray(days && days[d]) && days[d].length > 0);
  if (kept.length) data.templates[personId] = Object.fromEntries(kept.map(d => [d, days[d]]));
  else delete data.templates[personId];
}
```

That filter keeps stray `Sat`/`Sun` keys (from an old file or a bad client) out of the model, and the `length > 0` half keeps empty weekdays and template-less people out of it too — so a reader never has to distinguish "absent" from "empty".

- [ ] **Step 2: Return it**

Add `templates: data.templates` to the `res.json({...})` in `GET /api/homeschool`.

- [ ] **Step 3: Check**

Run: `curl -s localhost:3999/api/homeschool | head -c 400`
Expected: JSON containing `"templates":{}` for an install with no templates, and every requested date present as an array under `schedules`.

- [ ] **Step 4: Commit**

```bash
git add backend/server.js
git commit -m "Add templates to the homeschool store and response"
```

---

## Task 2: Seed and clear a single weekday

**Files:**
- Modify: `backend/server.js` — homeschool section, after `POST /api/homeschool/theme`

**Interfaces:**
- `POST /api/homeschool/template/save-day` `{ personId, date }` → `{ ok, count, templates }`
- `POST /api/homeschool/template/clear-day` `{ personId, day }` → `{ ok, templates }`

- [ ] **Step 1: Write both routes**

```js
// One inverted copy of the existing HOMESCHOOL_DOW_OFFSET map, so weekday
// spelling lives in exactly one place.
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
// derived from the date server-side so a client can't file a Monday under Tue.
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
```

Because storage is sparse, `save-day` against a day with no activities removes that weekday — which is the same outcome as `clear-day`. The two stay separate because `clear-day` is the only way to drop a templated weekday whose real-world day still has activities you want to keep.

- [ ] **Step 2: Check**

Seed two activities on `2026-12-02` (a Wednesday), then:
`curl -s -XPOST $B/homeschool/template/save-day -d '{"personId":"<id>","date":"2026-12-02"}' -H 'Content-Type: application/json'`
Expected: `"count":2` and `templates.<id>.Wed` holding both titles in insertion order, with no `id` or `done` on the shapes.
Then `save-day` with `2026-12-05` (Saturday) → `400 {"error":"Weekends have no template"}`.
Then `save-day` with a weekday that has no activities → `Wed` (or that weekday) gone from `templates`, not stored as `[]`.
Then `clear-day` with `{"personId":"<id>","day":"Wed"}` → `Wed` gone; if it was the last weekday, `templates.<id>` is gone too.

- [ ] **Step 3: Commit**

```bash
git add backend/server.js
git commit -m "Add homeschool template save-day and clear-day endpoints"
```

---

## Task 3: Seed a whole week at once

**Files:**
- Modify: `backend/server.js` — homeschool section

**Interfaces:**
- `POST /api/homeschool/template/save-week` `{ personId, weekStart }` → `{ ok, templates }`. `weekStart` is the Sunday date string the client already computes (`getWeekBounds(...).start`).

- [ ] **Step 1: Write the route**

```js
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
```

Reuse the existing `HOMESCHOOL_DOW_OFFSET` (`{Mon:1,…Fri:5}`) — and the `HOMESCHOOL_DAY_BY_DOW` inverse from Task 2 for reverse lookups — rather than declaring another map. Two more helpers sit with this block and are shared by every template route:

```js
// Accepts any date in the target week; the weekday rows follow from it.
function parseWeekStart(value) {
  return typeof value === 'string' && TEMPLATE_DATE_RE.test(value) ? parseDateStr(value) : null;
}

function weekdayDate(start, offset) {
  return toDateStr(new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset));
}
```

- [ ] **Step 2: Check**

With activities on two weekdays of `2026-11-30`'s week:
`curl -s -XPOST $B/homeschool/template/save-week -d '{"personId":"<id>","weekStart":"2026-11-29"}' -H 'Content-Type: application/json'`
Expected: `templates.<id>` has only the populated weekdays, carrying the right titles — the empty weekdays are absent rather than `[]`.

- [ ] **Step 3: Commit**

```bash
git add backend/server.js
git commit -m "Add homeschool template save-week endpoint"
```

---

## Task 4: Apply a template — one child, or every child

**Files:**
- Modify: `backend/server.js` — homeschool section

**Interfaces:**
- `POST /api/homeschool/template/apply` `{ personId, weekStart, mode? }` → `{ ok, applied, skipped, schedules: { [personId]: { dateString: Activity[] } }, templates }`
- `POST /api/homeschool/template/apply-all` `{ weekStart, mode? }` → `{ ok, applied, skipped, children, schedules: { [personId]: { dateString: Activity[] } }, templates }`

`applied` and `skipped` are **totals**, and both routes return `schedules` keyed by `personId` so the client merges either response with one code path. `schedules` always covers all five weekdays of the target week, including days the apply left alone. Both routes call one helper, so the two modes and the fill-empty guard exist in exactly one place.

- [ ] **Step 1: The shared helper**

```js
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
```

`nextHomeschoolId()` is the `hs…` formula the add-activity route already used; it now lives next to the template helpers so both call one copy. `template[day]` being absent is the whole "this weekday has no template" test — no length checks.

- [ ] **Step 2: The two routes**

```js
app.post('/api/homeschool/template/apply', (req, res) => {
  const { personId, weekStart, mode } = req.body;
  const start = personId && parseWeekStart(weekStart);
  if (!start) return res.status(400).json({ error: 'personId and a week start date are required' });

  const data = readHomeschool();
  const { applied, skipped, week } = applyTemplateToWeek(data, personId, start, mode === 'replace');
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, applied, skipped, schedules: { [personId]: week }, templates: data.templates });
});

// Every child at once. Scoped by template ownership rather than a people list:
// only someone who has template days can be written to, so an adult (or a kid
// who was never set up) is untouched by construction.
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
```

Because `templates` is sparse, every key in it is a person with at least one templated weekday — so `apply-all` needs no `hasAny` guard, and iterating `Object.keys(data.templates)` is already the "who has a template" list.

- [ ] **Step 3: Check**

1. Fill-empty onto a week where Wednesday already has one activity → `skipped` is `1`, Wednesday's list unchanged, and `schedules.<id>.Wed` is that untouched list.
2. Fill-empty onto the same week again → `applied` is `0` (idempotent).
3. Replace onto that week → `applied` equals the week's template total, and every item has `done:false` even though the old ones were checked.
4. Apply against a child with no template → `applied` and `skipped` both `0`, no writes, 200.
5. `apply-all` with two kids templated and a third not: `children` is `2`, `schedules` has no key for the third, and the third child's dates are byte-identical before and after.
6. An adult never appears in `schedules` or `children`.

- [ ] **Step 4: Commit**

```bash
git add backend/server.js
git commit -m "Add homeschool template apply and apply-all endpoints"
```

---

## Task 5: Frontend API methods

**Files:**
- Modify: `frontend/src/api.js` — beside the existing `getHomeschool*` methods

**Interfaces:**
- `saveHomeschoolTemplateDay(personId, date)`, `clearHomeschoolTemplateDay(personId, day)`, `saveHomeschoolTemplateWeek(personId, weekStart)`, `applyHomeschoolTemplate(personId, weekStart, mode)`, `applyHomeschoolTemplateAll(weekStart, mode)`

- [ ] **Step 1: Add the five methods**

```js
saveHomeschoolTemplateDay: (personId, date) => post('/homeschool/template/save-day', { personId, date }),
clearHomeschoolTemplateDay: (personId, day) => post('/homeschool/template/clear-day', { personId, day }),
saveHomeschoolTemplateWeek: (personId, weekStart) => post('/homeschool/template/save-week', { personId, weekStart }),
applyHomeschoolTemplate: (personId, weekStart, mode) => post('/homeschool/template/apply', { personId, weekStart, mode }),
applyHomeschoolTemplateAll: (weekStart, mode) => post('/homeschool/template/apply-all', { weekStart, mode }),
```

- [ ] **Step 2: Check**

`cd frontend && npm install && npm run build` → exit 0.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/api.js
git commit -m "Add homeschool template API client methods"
```

---

## Task 6: The template modal

**Files:**
- Modify: `frontend/src/components/Homeschool.jsx`
- Create: `frontend/src/components/HomeschoolTemplateModal.jsx`

**Interfaces:**
- Consumes: `data.templates[selectedId]`, `people` (already filtered to children), `DAYS`, the five api methods, `weeks[]` (already computed).
- Produces: header "Typical week" button; a `HomeschoolTemplateModal` component in its own file, taking `person`, `people`, `days`, `weeks`, `templates`, `onClose`, `onTemplatesChanged`, `onSchedulesApplied`.

It started inside `Homeschool.jsx`, which was already ~1000 lines of grid; the review moved it out so the grid stays a plain view and the modal owns its state and styles.

- [ ] **Step 1: Header button and state**

Next to `<div style={s.title}>…`:

```jsx
<button style={s.templateBtn} onClick={() => setShowTemplate(true)} title={`Set up ${selectedPerson.name}'s typical week`}>
  <Icon name="clipboard-list" size={16} /> Typical week
</button>
```

Add `const [showTemplate, setShowTemplate] = useState(false);`. The icon set has no `copy`, so use `clipboard-list` (already used by the Tasks tab).

- [ ] **Step 2: Modal — per-day seeding rows**

For each `DAYS` entry: theme + weekday, the template's titles as truncating chips (or "No template"), and two buttons — **Save from this week** (`saveHomeschoolTemplateDay(selectedId, toDateStr(addDays(weeks[0].start, day.offset)))`) and **Clear** (`clearHomeschoolTemplateDay`). Both replace `data.templates` from the response.

- [ ] **Step 3: Modal — save-week and apply controls**

- **Save whole week** → `saveHomeschoolTemplateWeek(selectedId, toDateStr(weeks[0].start))`.
- **Scope:** `This child` / `All children` (default **All children**; hide the choice when only one child exists). "All children" applies to every child who has a template — say so in one muted line so the scope is never a surprise.
- **Target week:** This week / Next week / Week after → `weeks[0|1|2].start`.
- **Mode:** **Only fill empty days** (default) / **Replace the day's activities**. When replace is chosen, show *"Replaces what's already planned on those days and clears the checkmarks."* and label the button **Replace & apply**.
- **Apply** → `applyHomeschoolTemplate(selectedId, toDateStr(target.start), mode)` for one child, or `applyHomeschoolTemplateAll(toDateStr(target.start), mode)` for all. Both return `schedules` keyed by `personId`, so one merge into `data.schedules` handles either. Report the result in a single status line ("11 activities added across 2 children; 3 activities were already planned.") and leave the modal open so the counts stay visible. Disabled when the selected child — or, for all, every child — has no template days.
- **Target buttons** come from the week ranges themselves (`weeks[].label`), not a parallel label list.

- [ ] **Step 4: Styles**

Only `s.templateBtn` belongs in `Homeschool.jsx`'s `s` object (it styles the header button). The modal's styles live in its own `m` object in its file, using existing tokens (`var(--surface2)`, `var(--border)`, `var(--text-3)`, `var(--accent-blue)`, `var(--red)`). Set the border with the `border` **shorthand** in the selected variants as well as the base style: mixing shorthand and `borderColor` across states leaves React's inline styles with `currentColor` borders, so a deselected option keeps an accent-coloured outline.

- [ ] **Step 5: Check**

`cd frontend && npm run build` → exit 0. Then against the scratch backend confirm: seed a week → save whole week → apply fill-empty to next week → five columns fill; a day already edited keeps its activity; replace updates it and clears checks; with two children, "All children" fills both.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/components/Homeschool.jsx
git commit -m "Add typical-week template modal to the homeschool tab"
```

---

## Task 7: README

**Files:**
- Modify: `README.md` — the Homeschool bullet in *Features*

- [ ] **Step 1:** Extend the bullet to mention per-child weekly templates seeded from a real week, applied to one child or all, filling empty days only by default. One sentence; do not restructure the file.

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "Document homeschool weekly templates"
```

---

## Not in this plan

- **Holiday/skip exceptions** (a co-op week that breaks the pattern) — that is the recurrence-rules design, not this one; today you handle it by editing that week after applying.
- **A committed test harness** — worth adding if this area grows, but the repo has none, and introducing a runner belongs in its own change.
- **Template editing outside a week** (a standalone editor) — seeding from a week covers it for now, and per-day save/clear covers the rest.
- **Per-child template divergence warnings** (e.g. "Kid 2 has no template yet") beyond the modal's counts — nice, not needed yet.
