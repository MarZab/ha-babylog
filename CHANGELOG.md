# Changelog

All notable changes to Junior Baby Log are listed here. Since 2026.12.3 versions follow Home Assistant: a release has the version of the Home Assistant it is built and tested with, and a further number for the next one on the same Home Assistant (`2026.12.3.1`). A version's section here becomes the GitHub release text.

## 2026.12.4

- **The log, with its photos and videos, moved to `/config/.storage/babylog/`**, where Home Assistant
  keeps its own data; it was in `/config/babylog/`. The first start moves the whole folder. If it cannot,
  the integration says why and does not start, and nothing is changed. Make a backup yourself before updating: an older version refuses
  to start after the move, so the way back is that backup.
- **New look of the Junior panel**, still in Home Assistant's own colours, light and dark:
  - Day: a row each for feeds, sleep and diapers, with the time since the last one, what is expected
    next, the totals and the buttons to log it. The journal below shows all entries of the day.
  - Rhythm: a card per week; on phones each day's strip takes the whole width. The number of feeds
    and the legend are shown on wide screens only.
  - Journal: tap an entry to edit or delete it. The Edit and Delete in the list are gone.
  - **Add** (Day and Journal) asks what to add. It replaces the row of kinds and the note field.
  - Statistics: the chosen bar's value is large above the chart, next to the average.
  - Entry sheet: a big amount with − and + buttons, the usual amounts always visible, and an entry's
    note shown at once.
- **Large text**: a new setting next to Breastfeeding, on by default. It makes the Day tab's times
  bigger, and on phones all text of the tabs and the entry sheet.
- On phones the entry sheet and the settings close by swiping down and stay above the keyboard, so
  you see the value you are typing. On a computer they are a dialog.
- Photos picked in the entry sheet are added when you save, with the text as their caption.
- Closing the entry sheet asks first when a note or picked photos would be lost. If saving fails after
  you closed it, it opens again with the reason.
- When a photo or video cannot be added, the message says why.
- Videos play sharper: up to 960 pixels on the long edge instead of 480, so they are larger to load.
  Each is prepared again the first time it is played.
- Fixed: just after midnight the Day tab did not say how long ago the last feed, sleep and diaper
  were, and the quick log buttons forgot what was going on: a feed started before midnight could not
  be stopped after it.
- Fixed: a new bottle or breast feed saved right after opening could be left running.
- Fixed: editing a bottle logged without an amount gave it one.
- Fixed: just after switching to another baby or day, what you logged or dropped could go to the wrong
  one.
- Fixed: Statistics showed an average day's feeds next to the bottles of all days.
- Fixed: Safari on an iPhone could zoom in when you typed a note.
- Fixed: leaving the panel while it was loading could change the address of the page you went to.
- Fixed: Junior stayed in the sidebar when the integration was disabled while its setup was failing.
- Built on ha-integration-kit 2026.12.4 and tested on Home Assistant 2026.12.4.

## 2026.12.3

- **Undo says when it fails**: undoing a deleted entry failed without a word before. Undo also
  restores the entry to its own baby when you have opened another one since, and works while another
  quick log button is still saving.
- Undo restores a deleted entry as it was: a running sleep or feed is running again, and a bottle
  without an amount has none. Undoing a cleared diaper keeps its note.
- Deleting a photo or video no longer offers an Undo: it never worked.
- The Undo message is at the top on phones, where it covers neither Save nor the quick log.
- Fixed: two reads of the database at the same time could get each other's rows, such as an empty
  list or a missing value.
- Fixed: the pictures of videos with an odd size came out a pixel too small, and those of some
  widescreen videos stretched. They are made again once, on first use.
- The picture of a video smaller than the full view is now scaled up to it.
- Built on ha-integration-kit 2026.12.3.1 and tested on Home Assistant 2026.12.3.

## 0.7.2

- **Type values in the entry sheet**: tap the amount, a start or end time, or the duration to type
  it (Enter or leaving the field applies it, Escape keeps the old value). Dragging still adjusts it
  in steps.
- **Sessions started late**: stopping a feed or sleep less than a minute after starting it now asks
  for the duration (the usual one preselected), so the start time comes out right.
- **Fix: the Home Assistant Mac app no longer crashes** when you edit a time in the entry sheet.
  Times are typed into a plain text field ("7:05", "705", "1330") instead of the time picker the
  Mac app cannot show.
- Built on ha-integration-kit's coming 2026.12.2.2 (4865132). Fixed: a database upgrade that
  kept failing made a new copy of the database on every retry of the setup; the retries now
  reuse the first copy. Smaller fixes to the panel's base and to video errors (a missing file or
  a bad bit rate is reported as a video error).
- Releases are published from a pull request, and every change is checked on GitHub: the tests
  on the supported and the oldest Home Assistant, hassfest, HACS, both end-to-end runs, CodeQL
  and dependency review.

## 0.7.0

- **iPhone photos and videos**: HEIC photos and multi-picture (MPO) JPEGs from iPhones now upload
  and show, and a log entry can hold a video or a Live Photo (uploaded up to 200 MB). An upload
  that is too large or the wrong kind now fails with a clear message instead of a generic error.
- **One entry sheet**: adding, editing and deleting a log entry now use a single sheet in the
  panel.
- Built on ha-integration-kit v2026.12.2.1 (Home Assistant 2026.12.2); pictures and video go
  through the kit's shared imaging and video pipeline, rendered to size and cached.

## 0.6.0

- **Quick log on the Day tab**: big Start/Stop buttons for what you log most — feeding (a bottle,
  with an amount sheet that preselects your most common amount and offers the four you use most),
  sleep, and wet or poopy diapers. Re-tapping a running session stops it; started under two
  minutes ago it also offers a slider to backdate the start, and tapping Start again within a
  minute of stopping reopens the same session, so a mistaken Stop is undone. Live timers, and a
  toast to undo a cleared diaper. The buttons sit above the Journal, on today.
- **Stat tiles that say what's next**: the three tiles (Fed / Slept / Diaper) show how long ago
  the last one was and how long until the next — "hungry in ~40m", "wakes up in ~2h", "diaper in
  ~40m" — alongside the day's totals and feed count. They read the same on the phone and the
  desktop, and now show on every day.
- **Better night predictions**: the next feed and the morning wake follow what you actually log.
  Night feeds continue the baby's own feed rhythm (the first night bottle from the usual gap after
  bedtime), so a feed estimate shows through the night even when the waking is logged only as the
  bottle. The morning wake blends the usual wake time with tonight's bedtime and the usual night
  length, so a late or early night shifts it.
- "Nappy" is now "diaper" throughout the Quick log.

## 0.5.0

- **Sync only over your own network or a VPN**: the pairing link is always your instance's own
  URL; Junior Baby Log no longer makes a Nabu Casa cloud link.
  A phone already paired over a cloud link: **Configure → Reset pairing**, then pair it again
  (set your instance's URL under Settings → System → Network first).
- The panel is built on Home Assistant's own buttons, switches and fields, so it looks and
  behaves like the rest of Home Assistant (theme, dark mode, focus and hover); each tab loads
  when it is first opened.
- **Diagnostics** show the database (file, size, schema version), the number of babies and the
  last sync; baby names are hidden, and so are entity states other than unavailable or unknown
  (they are the log itself).
- Deleting the integration keeps the baby log database and photos in `/config/babylog/` (the log
  says where) and removes only its caches.

## 0.4.1

The first published release (0.4.0 was tagged, but its release did not publish): feeds, sleeps and
diaper changes synced from the Junior iOS app over a pairing link, sensors per baby, predictions of
the next nap, bedtime, wake-up and feed, the Junior panel, and the records in SQLite, included in
Home Assistant backups.

Diagnostics and system health show the database's size and schema version (never its records).
A database written by an older version is copied next to it (`<name>.schema<N>.<time>.db`) before
it is upgraded; one written by a newer version is refused, untouched. Errors are translated.

Assist can tell how a baby is doing (`babylog__status`: feeding, sleep, diapers, today's totals,
the predicted next feed and sleep, in local time) once one of the baby's entities is exposed to
it.

HACS installs it from the release's `babylog.zip` (the integration with its panel).
