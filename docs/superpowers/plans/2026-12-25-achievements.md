# Achievements — Implementation Plan

**Goal:** Add an Achievements tab where the household can see every item available to earn and what each person has earned so far: chore streak badges and workout streaks and totals.

**Architecture:** `backend/achievements.js` (CommonJS, pure functions) turns existing files into a read-only list per person: `chores.json` (`choreStreak`, `choreBadges`, `chorePrestige`), `workouts.json` (days with at least one done entry), `people.json` (names, colors, photos, type), and `general-settings.json` (`chorePause`). `GET /api/achievements` calls it with today's household date. No data file or saved field is added. The frontend gets one new tab (`Achievements.jsx`), one icon (`trophy`), and one small text helper (`achievementText.mjs`).

**Tech Stack:** Express 4 + Node, flat JSON on disk (`readJSON`), React 18 + Vite, inline style objects, no new dependencies.

## Approaches considered

- **New tab, computed from existing data (picked):** separate screen, per-person cards, no new saved state. Chore streaks reuse the badges the Chores screen already awards. Workouts are worked out from the done entries already stored.
- Chores only, inside the Chores screen: smallest, but leaves out workouts and gives no single place to view everything.
- Also track routines and tasks: needs new per-day records on every tick because those files keep no history. Deferred.

## What counts

- **Chore streaks (children only, same rule as the Chores board):** 7-day, 30-day, and 100-day badges. A badge stays earned after the streak breaks. The 100-day badge is repeatable and shows how many times it was earned (`chorePrestige`). Progress toward the next badge is the live streak; a missed day resets it to 0 unless that day is inside the household chore pause.
- **Workout streaks (everyone except the `family` group):** 3, 7, and 30 days in a row. A workout day is a day with at least one done exercise entry. Earned when the best run reaches the target, so a broken streak keeps the badge. The current run stays alive while it ends today or yesterday.
- **Workout totals:** 10, 25, and 50 workout days.

## API (as shipped after review)

`GET /api/achievements` → `{ people: [{ id, name, color, photoUrl, type, streaks: { chores, workouts: { current, best } }, achievements: [{ id, category, emoji, title, target, earned, earnedTimes, progress }] }] }` (earned repeatable items also carry `nextProgress`)

Review changes: `today`, `kind`, `unit`, `description` and the per-person counts (`earnedCount`, `totalCount`) were removed; the frontend counts earned items itself and shows `Earned ×N` on every earned tile. Workout days stop at today, separate workout runs add one `earnedTimes` each, and workout totals stay one-time. Chore badges count every separate run that crosses their target: 7- and 30-day counts live in `choreBadgeCounts` (a held badge with no stored count still counts as one), and the 100-day count lives in `chorePrestige`. The Chores board reads the same counts through `badgeCounts(record)` in `backend/choreStreak.js`. Chore thresholds and pause/date helpers moved to `backend/choreStreak.js`, shared with the Chores board. The Chores badge chips and celebration card show the count on every badge.

## Next-badge progress (added after)

Earned repeatable items (chore badges, workout streaks) also carry `nextProgress`: how many days of the current live run count toward earning the same target again. A run that already reached the target sits at `0`, because one run earns a target once. Workout day totals and locked items have no `nextProgress`. The Achievements tile shows this line under `Earned ×N` (`5 of 7 days to the next`). `GET /api/chores` now includes `currentStreak` for every person, worked out by `liveChoreStreak` in `backend/choreStreak.js`; the Chores board shows it only for children, beside the next locked badge (`Next: 🏅 30-day streak · 8 of 30 days`). A tick needs no extra field: only the celebration block writes the streak, so the board uses the tick answer's `streak` when the card fires and keeps its current value otherwise.

## Workout badges on the Workouts tab (added after)

The workout rules moved to `backend/workoutStreak.js` (`workoutSummary`, `newWorkoutBadge`), shared by `achievements.js` and the server. `GET /api/workouts` adds `badges` per person, using the same badge items the Achievements tab lists (`workoutBadgesFor`); the Workouts tab shows earned items as chips with their counts and the first locked item as `Next: 🔥 7-day streak · 2 of 7 days`. A tick compares the runs before and after: `POST /api/workouts/toggle` returns the updated `badges` and a `newBadge` (`{ kind: 'streak' | 'days', target, times }`) for the highest target just crossed. The card fires at most once per household day per person, recorded in `workouts.json` under `badgeCelebratedOn`, so an undo and re-tick cannot repeat it. The celebration frame moved to `frontend/src/components/CelebrationShell.jsx` so the Chores board and the Workouts tab use the same dialog, confetti, focus trap and auto-dismiss. Workout cards use their own cheer lines (`WORKOUT_CHEERS` in `celebration.mjs`).

## Files

- Create `backend/achievements.js` — catalog and calculation.
- Modify `backend/server.js` — require the module, add the route, add `achievements` to the toggleable/label nav ids.
- Modify `frontend/src/navTabs.js` — tab entry and toggleable id.
- Modify `frontend/src/App.jsx` — render the tab.
- Modify `frontend/src/api.js` — `api.achievements()`.
- Modify `frontend/src/components/Icon.jsx` — `trophy` icon.
- Create `frontend/src/utils/achievementText.mjs` — status text for a tile.
- Create `frontend/src/components/Achievements.jsx` — screen.
- Tests: `backend/test/achievements.test.mjs`, one route test in `backend/test/api-routes.test.mjs`, `frontend/test/achievement-text.test.mjs`.

## Checks

- `cd backend && npm test`
- `cd frontend && npm test && npm run build`
- Browser check with preview data.
