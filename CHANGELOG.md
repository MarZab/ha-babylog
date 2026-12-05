# Changelog

All notable changes to Junior Baby Log are listed here. Versions follow [Semantic Versioning](https://semver.org/); pre-releases use Home Assistant's style (`1.0.0b1`, `1.0.0rc1`). `mise run release` releases a version; its section here becomes the GitHub release text.

## Unreleased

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
