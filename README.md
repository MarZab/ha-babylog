# Junior Baby Log for Home Assistant

[![HACS Custom](https://img.shields.io/badge/HACS-Custom-41BDF5.svg)](https://hacs.xyz/docs/faq/custom_repositories)
[![CI](https://github.com/MarZab/ha-babylog/actions/workflows/ci.yaml/badge.svg)](https://github.com/MarZab/ha-babylog/actions/workflows/ci.yaml)

Brings the feeds, sleeps and diaper changes logged in the **Junior** iOS baby
log into Home Assistant: live sensors for automations, a sidebar panel with
statistics and a 16-hour prediction, and a dashboard card.

- **Sync from the app** over a pairing link (QR code) that only allows baby-log
  sync — no Home Assistant access token on the phone. Away from home the phone
  syncs over a VPN to your instance; there is no cloud link.
- **Sensors** per baby: feeding now (bottle / left / right) and time since the
  last feed, asleep / awake since, last diaper, today's milk and sleep compared
  with a usual day.
- **Predictions** of the next nap, bedtime, wake-up and feed as time windows,
  learned from the last days of logs.
- **Junior panel** in the sidebar: the day with its forecast and journal, the
  whole rhythm history, the journal and statistics.
- **Stored in SQLite** (`/config/.storage/babylog/babylog.db`), included in Home
  Assistant backups; nothing is ever deleted (soft deletes with full version
  history). Import and export in the app's backup format.
- Several babies, each with their own device.

All data stays in your Home Assistant (`/config/.storage/babylog/`).

## Installation

### HACS

1. HACS → ⋮ → **Custom repositories** → add `https://github.com/MarZab/ha-babylog`
   with category **Integration**.
2. Install **Junior Baby Log** and restart Home Assistant.

### Manual

Copy `custom_components/babylog` into your `config/custom_components/` folder
and restart Home Assistant.

Requires Home Assistant 2026.12 or newer.

## Setup

1. **Settings → Devices & services → Add integration → Junior Baby Log.**
2. **Configure → Pair a phone** shows a QR code. Scan it with the iPhone camera
   (it opens Junior and pairs), or copy the link into Junior → Settings → Home
   Assistant.
   - The link uses your instance's external (or internal) URL, so set one under
     Settings → System → Network; away from home the phone reaches it over a VPN.
   - Treat the link like a password: it can read and write the baby log (and
     nothing else). **Configure → Reset pairing** revokes it for all phones.
3. Set the baby's name in the app before the first sync: entity ids are built
   from it (`sensor.<name>_feeding`, …).

Babies, devices and entities appear as soon as the app syncs.

## Entities

Five per baby. The state says what's happening (or what the last event was)
and `since` says from when; everything else is an attribute.

| Entity | State | Attributes |
|---|---|---|
| `sensor.<baby>_feeding` | none / bottle / left / right (`breast` without a single side) | since, last_feed, last_feed_started_at, last_feed_minutes, last_amount_ml, milk_today_ml, milk_today_pct, feeds_today, next_feed_*, last_sync |
| `binary_sensor.<baby>_sleeping` | on / off | since, last_sleep_minutes, sleep_today_min, sleep_today_pct, next_sleep_* / wake_*, bedtime, morning_wake |
| `sensor.<baby>_diaper` | last change: wet / poopy / both | since, last_poop |
| `binary_sensor.<baby>_feed_window` | on while now is inside the predicted next-feed window | next_feed_* |
| `sensor.<baby>_next_event` | time (timestamp) of the next predicted event: the next feed or sleep change, whichever is first | event (feed / wake / nap / bedtime / back_to_sleep), next_feed_* and next_sleep_change_* (at, earliest, latest, basis), last_feed_at (start), last_nap_at (woke), last_night_at (morning wake) and their details |

- `since`: when feeding / sleep started, or when the last one ended (so "time
  since the last feed" and wake windows come straight from it).
- `*_today_pct`: today so far as a percentage of the average day over the
  previous 14 days (days without entries are skipped). Milk counts bottles.
- `next_*` / `wake_*`: predictions, see below.
- `next_event`'s last feed, nap and night are the predictor's view: a feed and
  its top-up are one feed, sleeps a few minutes apart are one sleep, and a
  night counts once it is over (the baby is up for good), so early in the
  morning `last_night_*` is still the night before.

Sensors recompute when a record changes (and at local midnight); there is no
polling. `feed_window` also flips on its own at the window's edges.

### Example automation

```yaml
triggers:
  - trigger: state
    entity_id: binary_sensor.baby_feed_window
    to: "on"
actions:
  - action: notify.mobile_app_phone
    data:
      message: "Next feed is due soon"
```

### Recorder

History comes from the integration's own records, so the sensors have no
long-term statistics and their attributes aren't recorded. To keep their
states out of the recorder entirely:

```yaml
recorder:
  exclude:
    entity_globs:
      - sensor.*_feeding
      - binary_sensor.*_sleeping
      - sensor.*_diaper
      - binary_sensor.*_feed_window
```

## Junior panel

A **Junior** entry in the sidebar. With several babies it opens on a list of
them; with one it goes straight to that baby. Baby, tab and day are in the
URL (`/junior/<baby>/<tab>[/<YYYY-MM-DD>]`, `<baby>` a slug of the name such as
`leon`), so links, reloads and Back work. It updates by itself when the app syncs.

- **Day**: one row each for feeds, sleep and diapers: how long ago the last one
  was (or how long the running one lasts), what is expected next, the day's
  totals (sleep also as a % of a usual day, the last 14 days), and on today
  the buttons to log it. A tap starts a feed or sleep and the next one stops
  it; Wet and Poopy log a diaper, and within 10 minutes add to it or clear it.
  Below them the day's timeline (sleeps as bars, feeds and diapers as dots)
  with, on today, the predictions until 16 hours from now, pale or hollow.
  Then the day's journal. Past days show their totals.
- **Rhythm**: every day, newest first, a card per week: a 24-hour strip of
  sleep, feeds and diapers with the day's totals; scroll down for older days,
  tap a day to open it.
- **Journal**: every entry (notes, photos, sleeps, breast feeds, bottles,
  diapers), newest first by day, with filters. Tap an entry to edit it (times,
  duration, amount, sides, wet / poopy, note or caption) or to delete it.
- **Statistics**: one chart per day, week or month (per day on average, or
  totals) for milk, sleep, feeds, wet, poopy and diapers, with the chosen bar's
  value and the average above it and everything else about it below; partial
  periods are paler and say so.

**Add**, on the Day and Journal tabs, adds a note, photos, a bottle, a breast
feed, a sleep or a diaper with its times and details (a duration fills in the
end and the other way round). Photos can also be dropped on the list.

The ⚙ in the panel's header holds a baby's settings: **Breastfeeding** (on by
default) offers breast feeds when adding entries; turned off, only bottles
(breast feeds already logged stay as they are). **Large text** (on by default)
makes the times bigger, and on phones all text of the tabs.

What you add, edit or delete in the panel reaches the app on its next sync
(as a new version; nothing is lost; a delete is a soft delete). A sleep or
feed without an end is running. Times are stored in UTC; everything shown,
typed and counted per day (totals, statistics, predictions) is in Home
Assistant's time zone, whatever the browser's is.

### Photos

A photo is an entry of its own (with an optional caption), dated by the
photo's EXIF time, else the time given, else now. The files are kept next to
the database by date, `/config/.storage/babylog/<YYYY>/<MM>/<DD>/<id>.<ext>`, with a
480 px JPEG thumbnail `<id>.thumb.jpg`, so Home Assistant backups include
them. JPEG, PNG, WebP, GIF and HEIC (no thumbnail) up to 10 MB. Deleting a
photo entry keeps its file.

- Upload: `POST /api/babylog/photo` (Home Assistant token): the image as the
  body (`Content-Type: image/…`) or as multipart `file`; optional `baby_id`,
  `caption`, `at`, `default_at` (used when the photo has no EXIF time), `id`
  (an upper-case UUID; sending it again returns the stored photo). Returns the
  entry.
- Download: `GET /api/babylog/photo/<id>` (`?size=thumb` for the thumbnail).
- From the phone over the pairing link: `{"action": "photo_upload",
  "content_type", "data" (base64), "id"?, "baby_id"?, "caption"?, "at"?}` and
  `{"action": "photo", "id", "size"?: "thumb"}` (returns the image).

Photo entries are left out of the app's sync (`list`) and of backup files
unless asked for (`include_photos`; the whole-log export), so an app version
that doesn't know photos keeps working.

## Predictions

The next sleep and feed are predicted as a **window** (15th–85th percentile of
recent intervals, anchored on the last event), because a single time is
usually 30–60 minutes off at this age:

- Breast + bottle top-up within 30 minutes is one feed; sleeps split by less
  than 10 minutes are one sleep; daytime wake windows over 6 hours are treated
  as unlogged naps.
- Night hours are learned from the last 7 nights (bedtime and morning wake).
  The night ends at the first wake-up after 04:30 followed by 45 minutes or
  more awake (earlier in the night, 2.5 hours); the nap after it is a day nap.
- Awake by day → next nap from recent wake windows, switching to the usual
  bedtime in the evening. Asleep → wake-up from nap length or night stretch,
  capped by the usual morning wake.
- Feeds follow day / night intervals of the last 3 days; at night the next feed
  is expected when the baby wakes.
- The 16-hour forecast chains these: each event is assumed at its most likely
  time and the next one is predicted from there, so windows widen along the
  chain.

On several months of real logs the real time fell inside the window about two
times in three, with windows around 1.5 hours wide. `scripts/backtest.py`
replays the predictor over a backup file.

## Data and backups

Everything (babies, records, every older version of a record) is in one SQLite
database, `/config/.storage/babylog/babylog.db`, with photos in dated folders next to
it. The folder is part of every Home
Assistant backup (Settings → System → Backups); restoring a backup brings the
log back as it was. While a backup runs, babylog holds new writes (a sync
from the phone waits) so the backup copies a complete file; you can also open
a copy with any SQLite tool.

Removing the integration keeps the database; adding it again picks the records
up. To start over, remove the integration and delete `/config/.storage/babylog/`
yourself.

### Moving from 0.1 (JSON storage) to 0.3

0.1 kept the log in `.storage/babylog.<entry id>`. 0.3 doesn't read that file;
move the data with an export and an import (version history is not carried
over, soft-deleted entries are):

1. On 0.1, for each baby: `babylog.export` with `include_deleted: true` (or
   `GET /api/babylog/backup?baby_id=…&include_deleted=1`) and save the file.
2. Update to 0.3 and restart Home Assistant.
3. For each file: Configure → **Import backup**, *Merge* (or
   `babylog.import` with `mode: merge`). Deleted entries arrive deleted.

The old `.storage/babylog.*` file is left alone.

### App backup files

- **Import**: Configure → **Import backup** takes a file saved by the app (or
  exported here). *Merge* adds entries Home Assistant doesn't have; *Replace*
  makes that baby match the file (missing entries are soft-deleted).
- **Export**: the `babylog.export` action (Developer tools → Actions), or
  `GET /api/babylog/backup?baby_id=…` with a Home Assistant token. The file can
  be imported by the app. By default it holds the current version of each live
  entry; `include_deleted` adds the deleted entries; `all_versions` is the
  whole log, for moving it to another Home Assistant: deleted entries too, and
  each entry's older versions under `history` (*Import* keeps them; the app
  ignores them).

Nothing is ever deleted: a delete is a new version with `deleted_at`, and every
replaced or out-of-date version is kept in the record's history.

## Actions

| Action | Purpose |
|---|---|
| `babylog.upsert` | Write records (last write wins on `modified_at`) |
| `babylog.delete` | Soft-delete records by id |
| `babylog.list` | Records changed since a time, optionally with history |
| `babylog.export` / `babylog.import` | Backup files in the app's format |
| `babylog.stats` | Per-day totals, timeline, prediction and 16-hour forecast (powers the panel) |

<details>
<summary>Sync protocol (for app developers)</summary>

The pairing webhook accepts `POST {"action": "upsert" | "delete" | "list", ...}`
with the same fields as the actions and answers with the same JSON. Errors are
400 `{"error": …}`; Home Assistant answers an empty 200 for unknown webhook ids
(i.e. after a pairing reset).

Record:

```json
{
  "id": "6F1C…",
  "baby_id": "A1B2…",
  "kind": "feeding|sleep|bottle|diaper|comment",
  "started_at": "2026-09-26T03:10:00Z",
  "ended_at": "2026-09-26T03:35:00Z",
  "wet": false, "pooped": false,
  "left_breast": true, "right_breast": false,
  "amount_ml": null, "amount_confirmed": false,
  "comment": null,
  "modified_at": "2026-09-26T03:35:01Z",
  "deleted_at": null
}
```

- `upsert` → `{"accepted": [...], "stale": [...]}`. Re-sending the current
  version is accepted; an older one is `stale` (kept in history, not applied).
  Both count as synced. `babies: [{"id", "name"}]` registers or renames babies.
- `delete` → `{"deleted", "already_deleted", "missing", "stale"}`; never fails
  per id.
- `list` (`since`, `summary`, `baby_id`, `include_history`, `include_photos`) →
  current versions including soft-deleted ones; `count` is live records only.
  Photo entries (`kind: photo`) only with `include_photos`.
- `photo_upload` / `photo`: see Photos above.
- Backup files: `GET/POST /api/babylog/backup` (token auth, POST needs admin).
  Dates have no fractional seconds; `syncedAt == modifiedAt` so importing on
  the phone doesn't re-upload.

</details>

## Development

Made from [ha-integration-kit](https://github.com/MarZab/ha-integration-kit): its tooling
and shared code (`tools/kit/`, `custom_components/babylog/_kit/`, `tests/kit/`, the frontend
kit) come from there and are updated with `mise run kit:update`. Babylog's own tooling is
in the rest of `tools/` (see `tools/README.md`).

```sh
mise install && mise run setup       # Python, uv, node, dev dependencies
mise run check                       # lint, types, tests (what CI runs); mise run test for pytest
mise run hassfest                    # Home Assistant's validation
mise run dev:up                      # Home Assistant on http://localhost:8124 (DEV_PORT), dev/dev
mise run dev:install                 # restart it with the integration and add it
mise run dev:panel -- junior junior-panel   # the panel in a headless browser, screenshots
mise run e2e [-- --restart]          # the end-to-end checks against it (tools/tasks/e2e.py)
python3 tools/scripts/seed.py        # a few weeks of demo data for a "Demo" baby
mise run dev:down                    # stop it; delete .dev/ to start over
```

The panel is Lit + TypeScript in `frontend/src/` (`junior-panel.ts` and `babylog/`), tested with
Vitest in `frontend/test/` (`mise run frontend:test`); `mise run frontend:build` (and `install`,
`test`) builds it into `custom_components/babylog/frontend/`, which is not in git. The integration
folder is mounted read-only; `mise run dev:install` (or `dev:restart`) picks up changes. A backup
restore can't run on those mounts, so `mise run e2e -- --backup` runs Home Assistant with
`/config` as a plain volume (`tools/compose.restore.yaml`); a later `dev:up` goes back. CI runs
every `ci:*` task as a job of its own: the kit's check, oldest Home Assistant and hassfest, and
both end-to-end runs (`tools/tasks/ci/`); `mise run --jobs 1 "ci:*"` runs them here.

Releases: versions follow Home Assistant (`2026.12.3`, then `2026.12.3.1`). A branch
`release-<version>` holds everything for the release and ends with a commit `Release v<version>`:
the version in `manifest.json` and its section in `CHANGELOG.md`. Merging its pull request, with a
merge commit, tags `v<version>` and publishes the GitHub release with `babylog.zip` (the integration
with its built panel), which HACS installs.

## License

MIT — see [LICENSE](LICENSE).
