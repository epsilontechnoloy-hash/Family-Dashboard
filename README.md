# Family Dashboard

A self-hosted family calendar, chores, meals, and tasks dashboard — built as a PWA for a wall-mounted tablet, but works fine in any browser.

Everything runs in two small Docker containers (React frontend + Express backend) with a JSON-file "database" on disk. No cloud account, subscription, or database server required — bring your own calendar and, optionally, a couple of free API keys.

## Features

- **Calendar** — CalDAV sync (e.g. Google via app password) and/or Google OAuth, multiple accounts, with automatic dedupe between the two
- **Chores** — per-person chore lists with a star-reward system, "up for grabs" shared chores, and configurable reward goals
- **Meals** — weekly meal planner, recipe search (Spoonacular) with a self-hosted [Mealie](https://mealie.io/) fallback, recipe URL scraping, a saved meal library with ratings
- **Shopping list** — generated from planned meals' ingredients
- **Tasks & routines** — multiple task lists, daily routines with steps, morning/evening checklists
- **Homeschool planner** — per-kid, per-day activity schedules with themed days. Save a real week as that child's "typical week" once, then apply it to the weeks ahead for one child or all of them — the default only fills days that are still empty, leaving anything you hand-entered alone
- **Workouts** — exercise library and per-person workout logging
- **Extras** — weather, NOAA tide/beach conditions, countdown timers, recurring reminders, and a photo screensaver for idle time

## Screenshots

| | |
|---|---|
| **Home** — weather, month calendar, routines | **Chores** — star rewards and up-for-grabs |
| ![Home tab](docs/screenshots/home.png) | ![Chores tab](docs/screenshots/chores.png) |
| **Meals** — weekly planner | **Tasks** — multiple lists |
| ![Meals tab](docs/screenshots/meals.png) | ![Tasks tab](docs/screenshots/tasks.png) |
| **Calendar** — day/week/2-week/month views | **Shopping** — grouped by source meal |
| ![Calendar tab](docs/screenshots/calendar.png) | ![Shopping tab](docs/screenshots/shopping.png) |

_Shown with a fresh install's default placeholder data — no calendars connected, so the calendar view is empty in these shots._

All shots above are in dark mode; the dashboard also has a light theme (auto-switches with local sunrise/sunset, or can be pinned via the Edit tab):

![Home tab in light mode](docs/screenshots/home-light.png)

## Tech stack

| Layer    | Stack |
|----------|-------|
| Frontend | React 18, Vite, `vite-plugin-pwa` — no CSS framework, plain inline styles |
| Backend  | Node.js, Express, flat JSON files on disk (no database) |
| Sync     | CalDAV (raw REPORT requests), Google Calendar API (OAuth2), NOAA CO-OPS, Open-Meteo, Spoonacular, Mealie |
| Deploy   | Docker Compose, two containers (`frontend` on nginx, `backend` on Node) |

## Setup

### 1. Configure your environment

```bash
cp .env.example .env
```

Edit `.env` and fill in whatever's relevant to you — everything is optional except `TZ`. Leaving a section blank just disables that integration (e.g. no `CALDAV_*` means no CalDAV calendar; no `SPOONACULAR_API_KEY` means recipe search falls back to Mealie or is skipped).

| Variable | Required | Purpose |
|----------|----------|---------|
| `TZ` | Recommended | Timezone for chore/routine resets and "today" logic |
| `CALDAV_URL` / `CALDAV_USERNAME` / `CALDAV_PASSWORD` | No | CalDAV calendar sync — for Google, use an [app password](https://myaccount.google.com/apppasswords) |
| `WEATHER_LAT` / `WEATHER_LON` / `WEATHER_LOCATION_LABEL` | No | Location for the weather widget (defaults to NYC coordinates with no label shown) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | No | Google OAuth calendar sync — create credentials in the [Google Cloud Console](https://console.cloud.google.com/apis/credentials) |
| `DASHBOARD_URL` | No | Public URL to redirect to after Google OAuth completes |
| `SPOONACULAR_API_KEY` | No | Primary recipe search/import source — free key from [spoonacular.com/food-api](https://spoonacular.com/food-api) (can also be set per-install from the UI's Meals screen) |
| `TIDE_BEACHES` | No | JSON array of `{ id, name, station }` — find NOAA station IDs at [tidesandcurrents.noaa.gov/map](https://tidesandcurrents.noaa.gov/map/) |
| `MEALIE_URL` / `MEALIE_API_TOKEN` | No | Fallback recipe source — a self-hosted [Mealie](https://mealie.io/) instance (can also be set per-install from the UI's Meals screen) |

### 2. Deploy

The backend runs as the unprivileged `node` user (uid 1000) inside its image, so the two host folders it writes must belong to that uid. Create them first, then bring the stack up:

```bash
mkdir -p data backups
sudo chown -R 1000:1000 data backups   # skip sudo if you own them already
docker compose up -d --build
```

If you set the stack up before this change, run the `chown` once on the existing `./data` — otherwise the backend cannot write the files it already owns as root. `docker compose ps` reports the backend as `healthy` once `/api/health` answers.

Or via Portainer: Stacks → Add Stack → paste `docker-compose.yml`, then add the same variables under the stack's environment section (or upload `.env` alongside it).

### 3. Access

- `http://<server-ip>:3000`
- Install as a PWA: open in Chrome on a tablet → browser menu → "Add to Home Screen"

## Adding more calendars

Beyond the one configured via `CALDAV_*`, add more from the UI (Edit tab → Connected Accounts) or directly:

```bash
curl -X POST http://<server>:3001/api/calendars \
  -H 'Content-Type: application/json' \
  -d '{
    "id": "partner",
    "name": "Partner",
    "color": "#7c3aed",
    "url": "https://www.google.com/calendar/dav/partner@gmail.com/events",
    "username": "partner@gmail.com",
    "password": "app_password_here"
  }'
```

## Customizing tabs

The sidebar's tab list lives in `frontend/src/navTabs.js` (the `TABS` array) with each tab's content wired up in `frontend/src/App.jsx`. Order in the array is display order, and `TOGGLEABLE_TAB_IDS` in the same file lists the nav items a household can hide from Manage → General; anything not listed there always shows. A few tabs worth knowing about:

**Workouts** — on by default: `navTabs.js` carries the tab entry and `App.jsx` already imports and renders `Workouts`. If you don't need it, remove it the same way as the tabs below:

1. In `frontend/src/navTabs.js`, delete the `{ id: 'workouts', ... }` line from `TABS`.
2. In `frontend/src/App.jsx`, remove the `import Workouts from './components/Workouts';` line and the `{tab === 'workouts' && (...)}` render block.
3. Rebuild the frontend (`docker compose up -d --build frontend`, or `npm run dev` locally).

The `dumbbell` icon is already defined in `Icon.jsx`, and the backend's `/api/exercise-library` and `/api/workouts` routes are always active — no backend changes needed.

**Beach / tides** — on by default, backed by NOAA tide predictions (see `TIDE_BEACHES` in `.env.example`). If it's not useful to you, remove it:

1. In `frontend/src/navTabs.js`, delete the `{ id: 'beach', ... }` line from `TABS`.
2. In `frontend/src/App.jsx`, remove the `import Beach from './components/Beach';` line and the `{tab === 'beach' && (...)}` render block.
3. Rebuild the frontend.

Leaving the backend's `/api/tides` route in place is harmless (it just won't be called), so no backend changes are required either way.

**Homeschool** — also on by default. If you don't need it, remove it the same way:

1. In `frontend/src/navTabs.js`, delete the `{ id: 'homeschool', ... }` line from `TABS`.
2. In `frontend/src/App.jsx`, remove the `import Homeschool from './components/Homeschool';` line and the `{tab === 'homeschool' && (...)}` render block.
3. Rebuild the frontend.

As with tides, the backend's `/api/homeschool*` routes and `data/homeschool.json` are harmless to leave in place unused.

## Project structure

```
backend/
  server.js          Express app — all API routes, CalDAV/Google/weather/tide fetchers, JSON persistence
  jsonStore.js       Atomic JSON writes, `.bak` last-good copies, daily snapshots, quarantine
  restore.js         `npm run restore` — put a `.bak`, a snapshot or a damaged copy back
  backup.js          `npm run backup` — timestamped tarballs of `./data`, kept outside the container, mirrored to `BACKUP_REMOTE`
  weekDates.js       Week/date helpers shared by the routes and their tests
  achievements.js    Read-only streak and milestone list from saved chores/workouts
  choreStreak.js     Chore badge thresholds and paused-day helpers shared by both
  grown-up-routes.js The Manage saves the grown-up PIN gates
  google-event-colors.js  Google Calendar event colour ids
frontend/
  src/
    App.jsx           Tab navigation shell
    navTabs.js        Sidebar tab registry (TABS, TOGGLEABLE_TAB_IDS)
    components/       One component per dashboard tab/widget
    hooks/            Screen-size and day/night detection
    utils/            Date helpers
data/                 Runtime JSON "database" — created on first run, git-ignored
```

## Data & privacy

All state lives in `./data/*.json` on the host, created automatically on first run with generic placeholder content (people named "Parent 1/2", "Kid 1/2", a sample chore list, etc.) — customize it through the UI. This folder, along with `.env`, is git-ignored: it's where any calendar passwords, OAuth tokens, and Mealie API tokens end up once you configure them, and none of that belongs in version control.

### Who can call the API

The PIN gates the Manage saves, not the read routes — the dashboard itself is open on the LAN. So the backend also checks who is asking: a browser sends an `Origin` header on writes, and a request is served only when

- it has no `Origin` at all (curl, the healthcheck, server-to-server);
- its hostname is the host the request arrived on — the dashboard's own origin, whether that is nginx on `:3003` in the container or vite on `:5173` in dev;
- it is `DASHBOARD_URL`, or one of the comma-separated `CORS_ORIGINS`.

Everything else gets a `403` before a route handler runs, and the refused origin is logged with the fix. That is what stops a page open on another site — or on another box on the same Wi-Fi — from reading chores, photos and calendar events, or posting a chore as done. If your reverse proxy rewrites the `Host` header (a tunnel that proxies to `frontend:80`, for instance), add the dashboard's public origin to `CORS_ORIGINS`.

### Backing up `./data`

The `.bak` copies, the daily snapshots and `restore` all live inside `./data`, on the same disk as the data they protect. They save you from a bad save; they do not save you from a dead disk, a wiped volume or a deleted folder. The backend therefore writes a tarball of the whole folder — JSON, photos, Google tokens — to `BACKUP_DIR`, which `docker-compose.yml` mounts from the host at `./backups`, outside the container:

- one archive per calendar day, named `data-YYYY-MM-DD_HH-MM-SS.tar.gz` from the local clock, so the names sort;
- checked hourly in the background, so a container that was down at the scheduled minute still gets that day's copy;
- the newest **30** are kept (`BACKUP_KEEP` in `.env`), and each pruned name is logged as it is deleted;
- the archive runs as a child process, so the dashboard keeps answering while `./data` is compressed, and a backup is not lost because a save landed while it was being read.

```bash
docker compose exec backend npm run backup -- --list   # what is there, newest first
docker compose exec backend npm run backup             # take one now
```

`./backups` is still on the same disk as `./data`, so on its own it dies with the box. Set `BACKUP_REMOTE` in `.env` and every run that writes an archive also mirrors the archives off the box:

```ini
# over SSH to a NAS
BACKUP_REMOTE=parent@nas.local:/volume1/backups/family-dashboard
# or an rsync daemon
# BACKUP_REMOTE=nas::backup/family-dashboard
# or a folder already mounted on the host
# BACKUP_REMOTE=/mnt/nas/family-dashboard
```

- it is an rsync destination, so the NAS only needs rsync and ssh (or an rsync module); the image ships both;
- over SSH (or a daemon) is the safer of the three for a NAS: when a mounted NAS folder is offline, the mountpoint is just an empty directory on the container's own disk, so the copy would land there and vanish with the container — over the network the push fails loudly and the hourly check retries it;
- only `data-*.tar.gz` is copied, and the same `--delete` pass drops our archives there once local retention has dropped them, so the NAS holds the same 30 and no more. Other files in that folder are left alone, but point it at a folder of its own anyway;
- over SSH it uses your key, never a prompt (`BatchMode`), so mount one:

  ```ini
  BACKUP_SSH_KEY=/app/ssh/id_backup
  # BACKUP_SSH_PORT=2222
  ```

  adding the volume to `docker-compose.yml` (the line is already there, commented out), and on the host `chown 1000:1000 ssh/id_backup && chmod 600 ssh/id_backup` — ssh refuses a key anyone else can read. The first connection trusts the NAS's host key (`StrictHostKeyChecking=accept-new`) and remembers it;
- a failed push fails loudly and leaves the archive on this disk; the hourly check retries the mirror without writing a second archive for the day, so a NAS that was off overnight catches up when it comes back;
- with `BACKUP_REMOTE` empty nothing leaves the box.

To restore, name the archive:

```bash
docker compose exec backend npm run backup -- --restore /app/backups/data-2026-12-08_03-15-00.tar.gz
```

It archives the current `./data` to `data-pre-restore-<timestamp>.tar.gz` first, then puts every file in the archive back in place; files added since the archive are left alone. Restart the backend afterwards (`docker compose restart backend`) so it stops serving what it read before the restore.

**From the remote copy**, on a fresh box whose `./backups` is empty, the same command takes the archive where it lives and fetches it first — one step:

```bash
docker compose exec backend npm run backup -- --restore nas.local:/volume1/backups/family-dashboard/data-2026-12-08_03-15-00.tar.gz
```

### Restoring a damaged data file

Each save rewrites a whole file, so a crash or a full disk could leave one half-written. The backend guards against that: writes are atomic (temp file, `fsync`, rename), the file being replaced is kept as `<name>.bak`, and a file that will not parse is moved aside as `<name>.corrupt-<timestamp>` instead of being quietly replaced with defaults. While `grown-up-pin.json` is in that state the grown-up gate stays locked rather than turning itself off.

`.bak` only holds one version and is replaced on every save, so a save that is valid but wrong (a chore list cleared by mistake, stars reset) would take the last good contents with it. The first save of each day therefore also keeps that day's starting contents as `<name>.<YYYY-MM-DD>`, one file per day per data file, which later saves that day never replace. Only the day's first save writes one, so a day with no saves adds nothing.

To put a file back, run the restore command inside the backend container. With just the file name it uses the last-good `.bak`, which holds the real contents from before the last save:

```bash
docker compose exec backend npm run restore -- chores.json
```

| Command | What it does |
|---------|--------------|
| `npm run restore -- chores.json --list` | List the copies to choose from, newest first, and whether each one parses |
| `npm run restore -- chores.json --from chores.json.2026-12-01` | Restore that specific copy instead of the last-good one — the way to undo a save that was valid but wrong, using the day before's snapshot |
| `npm run restore -- chores.json --from chores.json.corrupt-2026-12-01T09-15-00-000Z` | Restore a copy that was moved aside for not parsing |
| `npm run restore -- chores.json --force` | Restore a copy that does not parse (after repairing it by hand, or to look at it in place) |
| `npm run restore -- grown-up-pin.json --discard` | Move the live file, its `.bak`, its snapshots and every damaged copy into `<name>.discarded-<timestamp>/` and leave nothing behind — the way out when no copy can be trusted. For `grown-up-pin.json` that means no PIN is set |

Without `--from`, a restore takes the `.bak` if it parses, then the newest daily snapshot, then any other copy that parses.

A restore deletes nothing: the file it replaces is kept as `<name>.replaced-<timestamp>`, and `--discard` moves files into a folder rather than removing them. All of these live next to the originals in `./data`, so include them in whatever backs that folder up. The daily snapshots have a retention window of **30 days per data file**: when a day's first snapshot is written, older ones are deleted, so at most 30 `<name>.<YYYY-MM-DD>` files exist per file and `./data` does not grow forever.

### When the backend says the data folder is not writable

At boot the backend writes and removes a temporary probe file in `./data`. If that write fails, it logs:

```
[startup] DATA FOLDER IS NOT WRITABLE: /app/data
[startup] Write failed: EACCES: permission denied, open '/app/data/.write-check-…'
```

The page can still show data, because reads work. Saves fail with HTTP 500, so checkboxes and other changes do nothing. There are two usual causes:

- **The mount is read-only.** A `:ro` suffix in `docker-compose.yml` makes the folder read-only inside the container:

  ```yaml
  volumes:
    - ./data:/app/data:ro
  ```

  Remove `:ro`, then run `docker compose up -d`.
- **The host folder belongs to another user.** The container runs as uid 1000 (`node`), so that user must own `./data`:

  ```bash
  sudo chown -R 1000:1000 data
  docker compose restart backend
  ```

Check the mount from inside the container:

```bash
docker compose exec backend sh -c 'touch /app/data/.write-test && rm /app/data/.write-test && echo writable'
```

## Ports

| Service  | Port |
|----------|------|
| Frontend | 3000 |
| Backend  | 3001 |

## License

[MIT](LICENSE)
