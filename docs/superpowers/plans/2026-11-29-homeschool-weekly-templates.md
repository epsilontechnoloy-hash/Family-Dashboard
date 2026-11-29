# Homeschool Weekly Templates — Implementation Plan

> **For agentic workers:** implement task by task in order. Each task ends with a checkable result. Steps use `- [ ]`.
> No test runner exists in this repo (backend has no test deps, frontend has none). Verification is a throwaway node script against a temp data dir plus a frontend build — described once in *Verification harness* and reused by every task.

**Goal:** Stop re-typing the whole homeschool week. Each child gets a "typical week" template that can be seeded from a real week and applied to future weeks — for one child or all of them — without losing hand-entered changes.

**Architecture:** One new `templates` map inside the existing `data/homeschool.json`, keyed by `personId` then weekday (`Mon`…`Fri`), holding activity *shapes* (`title`, `type`, `time`, `url`) with no `id` and no `done`. Five new endpoints in the existing homeschool section of `backend/server.js` seed, clear and apply templates; `GET /api/homeschool` starts returning `templates`. The frontend gets one modal on the Homeschool tab; nothing else changes shape.

**Tech Stack:** Express 4 + Node, flat JSON on disk (`readJSON`/`writeJSON`), React 18 + Vite, inline style objects, no new dependencies.

**Spec:** this plan argues from the approved approach in the conversation — *weekly template, per child, seeded from a real week, filling empty days only by default, applicable to all children at once*. There is no separate design document.

## Global Constraints

- **Mon–Fri only.** Saturday and Sunday are never template keys and never receive applied activities.
- **Plain JavaScript.** No TypeScript, no new npm dependencies on either side.
- **Dates are local date strings** (`YYYY-MM-DD`) built with the existing `toDateStr` / `getWeekBounds` helpers, never `toISOString()`. The container's `TZ` decides what "today" means.
- **Applied activities are fresh instances:** new `id` (`hs…` format), `done: false`.
- **Nothing is applied implicitly.** Every write to a week's schedule comes from an explicit button press, and `replace` mode must be visibly distinct from the default.
- **Storage stays in `data/homeschool.json`.** No new files under `FILES`, no change to `docker-compose.yml`, no data migration for existing installs (missing `templates` reads as `{}`).
- **Apply-all is scoped by the templates themselves**, not by a children list: only people who actually have template days can be touched, so an adult who never seeded one cannot be affected.
- **Do not stage `.claude/` or `skills-lock.json`.** They are untracked leftovers from an earlier tooling install and are not part of this work.
- **Match the surrounding code:** section-header comments in `server.js`, inline style objects and the existing `s.*` naming in `Homeschool.jsx`, `isMobile` branches preserved.

## Review Focus

The failure modes most likely to bite a household using this:

1. **A day with hand-entered activities gets wiped by the default apply.** `fill-empty` must skip any day that already has *any* activity — not just a matching one.
2. **Completed checkmarks survive a replace.** Replaced days must come back unchecked; a stale `done: true` would tell a kid they finished work they never did.
3. **A template lands on the wrong weekday.** Deriving the weekday from a date (not from a client string), and rejecting Saturday/Sunday with a 400, keeps `templates.Mon` meaning Monday.
4. **A second child inherits the first child's template.** Every endpoint keys on `personId`; applying for the selected child must never touch another child's dates.
5. **Apply-all reaches a person it shouldn't.** It iterates template owners only, and a person with an all-empty template produces no writes.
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
  data.templates[personId] = Object.fromEntries(
    HOMESCHOOL_DAYS.filter(d => Array.isArray(days && days[d])).map(d => [d, days[d]])
  );
}
```

That filter is what keeps stray `Sat`/`Sun` keys (from an old file or a bad client) out of the model.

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
- `POST /api/homeschool/template/save-day` `{ personId, date }` → `{ ok, day, count, templates }`
- `POST /api/homeschool/template/clear-day` `{ personId, day }` → `{ ok, templates }`

- [ ] **Step 1: Write both routes**

```js
// One inverted copy of the existing HOMESCHOOL_DOW_OFFSET map, so weekday
// spelling lives in exactly one place.
const HOMESCHOOL_DAY_BY_DOW = Object.fromEntries(
  Object.entries(HOMESCHOOL_DOW_OFFSET).map(([day, offset]) => [offset, day])
);

// Snapshot one date's activities as that weekday's template. The weekday is
// derived from the date server-side so a client can't file a Monday under Tue.
app.post('/api/homeschool/template/save-day', (req, res) => {
  const { personId, date } = req.body;
  if (!personId) return res.status(400).json({ error: 'Missing personId' });
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date' });
  const day = HOMESCHOOL_DAY_BY_DOW[parseDateStr(date).getDay()];
  if (!day) return res.status(400).json({ error: 'Weekends have no template' });

  const data = readHomeschool();
  const source = (data.schedules[personId] && data.schedules[personId][date]) || [];
  data.templates[personId] = data.templates[personId] || {};
  data.templates[personId][day] = source.map(a => ({
    title: a.title, type: a.type || 'anytime', time: a.time || '', url: a.url || '',
  }));
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, day, count: source.length, templates: data.templates });
});
```

Note `save-day` records the day even when it is empty — that is how you say "this weekday has nothing in the typical week". `clear-day` is the separate "no opinion" operation:

```js
app.post('/api/homeschool/template/clear-day', (req, res) => {
  const { personId, day } = req.body;
  if (!HOMESCHOOL_DAYS.includes(day)) return res.status(400).json({ error: 'Invalid day' });
  const data = readHomeschool();
  if (data.templates[personId]) delete data.templates[personId][day];
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, templates: data.templates });
});
```

- [ ] **Step 2: Check**

Seed two activities on `2026-12-02` (a Wednesday), then:
`curl -s -XPOST $B/homeschool/template/save-day -d '{"personId":"<id>","date":"2026-12-02"}' -H 'Content-Type: application/json'`
Expected: `"day":"Wed"`, `"count":2`, and `templates.<id>.Wed` holding both titles in insertion order.
Then `save-day` with `2026-12-05` (Saturday) → `400 {"error":"Weekends have no template"}`.
Then `clear-day` with `{"personId":"<id>","day":"Wed"}` → `Wed` gone from `templates`.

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
// Snapshot Mon–Fri of one week as the template. Days with no activities are
// recorded as empty, so saving a week also clears weekdays you emptied.
app.post('/api/homeschool/template/save-week', (req, res) => {
  const { personId, weekStart } = req.body;
  if (!personId) return res.status(400).json({ error: 'Missing personId' });
  if (!weekStart || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return res.status(400).json({ error: 'Invalid weekStart' });

  const start = parseDateStr(weekStart);
  const data = readHomeschool();
  data.templates[personId] = data.templates[personId] || {};
  for (const [day, offset] of Object.entries(HOMESCHOOL_DOW_OFFSET)) {
    const date = toDateStr(new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset));
    const list = (data.schedules[personId] && data.schedules[personId][date]) || [];
    data.templates[personId][day] = list.map(a => ({
      title: a.title, type: a.type || 'anytime', time: a.time || '', url: a.url || '',
    }));
  }
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, templates: data.templates });
});
```

Reuse the existing `HOMESCHOOL_DOW_OFFSET` (`{Mon:1,…Fri:5}`) — and the `HOMESCHOOL_DAY_BY_DOW` inverse from Task 2 for reverse lookups — rather than declaring another map.

- [ ] **Step 2: Check**

With activities on two weekdays of `2026-11-30`'s week:
`curl -s -XPOST $B/homeschool/template/save-week -d '{"personId":"<id>","weekStart":"2026-11-29"}' -H 'Content-Type: application/json'`
Expected: `templates.<id>` has exactly the five Mon–Fri keys; the populated days carry the right titles; the other three are `[]`.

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
- `POST /api/homeschool/template/apply` `{ personId, weekStart, mode? }` → `{ ok, applied, skipped, schedules, templates }`, where `schedules` is that child's `dateString → Activity[]` for the target week only.
- `POST /api/homeschool/template/apply-all` `{ weekStart, mode? }` → `{ ok, results: { [personId]: { applied, skipped } }, schedules: { [personId]: { dateString: Activity[] } }, templates }`.

Both routes call one helper, so the two modes and the fill-empty guard exist in exactly one place.

- [ ] **Step 1: The shared helper**

```js
// Copy one person's template days onto one week, inside an already-read store.
// fill-empty (default) never touches a day that already has activities;
// replace rebuilds the day from the template, which also drops its completion
// state. Applied items are always fresh instances with done: false.
function applyTemplateToWeek(data, personId, start, applyMode) {
  const template = data.templates[personId] || {};
  data.schedules[personId] = data.schedules[personId] || {};

  const applied = {}, skipped = {}, schedules = {};
  for (const [day, offset] of Object.entries(HOMESCHOOL_DOW_OFFSET)) {
    const date = toDateStr(new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset));
    const existing = data.schedules[personId][date] || [];
    const items = template[day];
    if (!Array.isArray(items) || items.length === 0) { schedules[date] = existing; continue; }
    if (applyMode === 'fill-empty' && existing.length > 0) {
      skipped[day] = existing.length;
      schedules[date] = existing;
      continue;
    }
    schedules[date] = items.map(t => ({
      id: `hs${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
      title: t.title, type: t.type || 'anytime', time: t.time || '',
      url: t.url || '', done: false,
    }));
    data.schedules[personId][date] = schedules[date];
    applied[day] = schedules[date].length;
  }
  return { applied, skipped, schedules };
}
```

- [ ] **Step 2: The two routes**

```js
app.post('/api/homeschool/template/apply', (req, res) => {
  const { personId, weekStart, mode } = req.body;
  if (!personId) return res.status(400).json({ error: 'Missing personId' });
  if (!weekStart || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return res.status(400).json({ error: 'Invalid weekStart' });

  const data = readHomeschool();
  const result = applyTemplateToWeek(data, personId, parseDateStr(weekStart), mode === 'replace' ? 'replace' : 'fill-empty');
  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, ...result, templates: data.templates });
});

// Every child at once. Scoped by template ownership rather than a people list:
// only someone who has template days can be written to, so an adult (or a kid
// who was never set up) is untouched by construction.
app.post('/api/homeschool/template/apply-all', (req, res) => {
  const { weekStart, mode } = req.body;
  if (!weekStart || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return res.status(400).json({ error: 'Invalid weekStart' });

  const data = readHomeschool();
  const start = parseDateStr(weekStart);
  const applyMode = mode === 'replace' ? 'replace' : 'fill-empty';
  const results = {}, schedules = {};

  for (const [personId, days] of Object.entries(data.templates)) {
    const hasAny = HOMESCHOOL_DAYS.some(d => Array.isArray(days[d]) && days[d].length > 0);
    if (!hasAny) continue;
    const result = applyTemplateToWeek(data, personId, start, applyMode);
    results[personId] = { applied: result.applied, skipped: result.skipped };
    schedules[personId] = result.schedules;
  }

  writeJSON(FILES.homeschool, data);
  res.json({ ok: true, results, schedules, templates: data.templates });
});
```

- [ ] **Step 3: Check**

1. Fill-empty onto a week where Wednesday already has one activity → `skipped` contains `Wed: 1`, Wednesday's list unchanged.
2. Fill-empty onto the same week again → `applied` is `{}` (idempotent).
3. Replace onto that week → `applied.Wed` equals the template count, and every item has `done:false` even though the old ones were checked.
4. Apply against a child with no template → `applied` `{}`, no writes, 200.
5. `apply-all` with two kids templated and a third not: `results` has exactly the two, `schedules` has no key for the third, and the third child's dates are byte-identical before and after.
6. `apply-all` against a store where one person's template is all empty arrays → that person is absent from `results`, nothing written.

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

**Interfaces:**
- Consumes: `data.templates[selectedId]`, `people` (already filtered to children), the five api methods, `weeks[]` (already computed), `getList(personId, dateKey)`.
- Produces: header "Typical week" button; a `TemplateModal` component in the same file.

- [ ] **Step 1: Header button and state**

Next to `<div style={s.title}>…`:

```jsx
<button style={s.templateBtn} onClick={() => setShowTemplate(true)}>
  <Icon name="copy" size={16} /> Typical week
</button>
```

Add `const [showTemplate, setShowTemplate] = useState(false);`. Confirm `Icon` has `copy`; if not, use `clipboard-list` (already used by the Tasks tab).

- [ ] **Step 2: Modal — per-day seeding rows**

For each `DAYS` entry: theme + weekday, the template's titles as truncating chips (or "No template"), and two buttons — **Save from this week** (`saveHomeschoolTemplateDay(selectedId, toDateStr(addDays(weeks[0].start, day.offset)))`) and **Clear** (`clearHomeschoolTemplateDay`). Both replace `data.templates` from the response.

- [ ] **Step 3: Modal — save-week and apply controls**

- **Save whole week** → `saveHomeschoolTemplateWeek(selectedId, toDateStr(weeks[0].start))`.
- **Scope:** `This child` / `All children` (default **All children**; hide the choice when only one child exists). "All children" applies to every child who has a template — say so in one muted line so the scope is never a surprise.
- **Target week:** This week / Next week / Week after → `weeks[0|1|2].start`.
- **Mode:** **Only fill empty days** (default) / **Replace the day's activities**. When replace is chosen, show *"Replaces what's already planned on those days and clears the checkmarks."* and label the button **Replace & apply**.
- **Apply** → `applyHomeschoolTemplate(selectedId, toDateStr(target.start), mode)` for one child, or `applyHomeschoolTemplateAll(toDateStr(target.start), mode)` for all. On success merge the returned `schedules` map into `data.schedules` (per `personId` for apply-all) and close the modal. Disabled when the selected child (or, for all, every child) has no template days.

- [ ] **Step 4: Styles**

Add `s.templateBtn`, `s.templateRow`, `s.templateChip`, `s.modeRow` to the `s` object using existing tokens (`var(--surface2)`, `var(--border)`, `var(--text-3)`, `var(--accent-blue)`). Rows stack via `isMobile`.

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
