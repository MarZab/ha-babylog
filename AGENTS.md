# Agent instructions

## What this project is

**Junior Baby Log** (`babylog`), a Home Assistant custom integration distributed through HACS.
It brings the feeds, sleeps and diaper changes logged in the Junior iOS app into Home Assistant:
sync over a pairing webhook, sensors per baby, predictions, the Junior sidebar panel
(`junior-panel`, at `/junior`), records in SQLite (`/config/babylog/babylog.db`).

The shipped product is `custom_components/babylog/`. Everything else is developer tooling.

Read [tools/kit/AGENTS.md](tools/kit/AGENTS.md) first: it describes the tooling, the shared code and
the files that come from ha-integration-kit. This file holds what is particular to
Junior Baby Log, and wins when the two disagree.

## Home Assistant conventions

Follow what core integrations do. When unsure, look at a current core integration of the same
shape, the [developer docs](https://developers.home-assistant.io) and the
[integration quality scale](https://developers.home-assistant.io/docs/core/integration-quality-scale/);
keep `custom_components/babylog/quality_scale.yaml` current.

- **Manifest**: `domain` and `name` first, then keys alphabetical. Keep `requirements` minimal.
- **Config entries**: a typed `ConfigEntry` alias; state on `entry.runtime_data`.
- **Errors**: user-facing errors carry a translation key; every text is in
  `translations/en.json`.
- **I/O**: nothing blocking in the event loop; file and network work runs in the executor or is
  async.
- **Logging**: `_LOGGER = logging.getLogger(__name__)`, no f-strings in log calls.

## Hard rules

1. **Version**: `manifest.json` is the single source; release tags `vX.Y.Z` match it. Only
   `mise run release` changes it.
2. **No data loss**: records are never deleted, only soft-deleted with their version history; the
   database stays in `/config/babylog/` so Home Assistant backups include it. The app's backup
   format (import and export) stays compatible with the Junior app.
3. **The pairing link only syncs the baby log**: it never gives the phone a Home Assistant token.
4. The panel is Lit + TypeScript in `frontend/src/`: `junior-panel.ts` is the shell (on the kit's
   `KitPanel`, drawing its own bar and tab strip), the tabs and their parts are Lit elements in
   `frontend/src/babylog/` (`common.ts` helpers and base style, `types.ts` the server's data,
   `journal.ts` the `<junior-journal>` log, `<name>-tab.ts` each tab, loaded when first shown).
   Pure helpers and the views are tested with Vitest in `frontend/test/babylog/`. It is served
   and registered through `_kit/panel.py` (`__init__.py`).

## Checks

`mise run check`, and for changes to sync, storage or backups `mise run e2e -- --restart` and
`mise run e2e -- --backup` (88 checks against the dev Home Assistant).

## Ask the human before

- Adding a runtime requirement to `manifest.json`.
- Changing an action's name, fields or response, the database schema, the app's backup format,
  the pairing or sync API, or a URL others use.
- Removing a feature or an option.
