# Agent instructions from ha-integration-kit

<!-- Generated from the kit's documentation (docs/ in ha-integration-kit, tools/docs.py):
     `mise run kit:update` rewrites this file. -->

This repository is a Home Assistant custom integration made from ha-integration-kit. This
file is the kit's and `mise run kit:update` rewrites it. The integration's own
instructions are in `AGENTS.md` at the root, and they win when the two disagree. The kit's
features this component has are listed in `kit.toml`; rules about a feature it does not have do
not apply.

Documentation, with every rule below explained: https://marzab.github.io/ha-integration-kit/ (all of it in one file:
https://marzab.github.io/ha-integration-kit/llms-full.txt).

## Commands

Every command is a mise task (`mise tasks` lists the ones this component has); arguments
after `--` go to the task.

```bash
mise run check            # Lint, types and tests with coverage (what CI runs)
mise run clean            # Remove caches and coverage files
mise run dev:down         # Stop the dev Home Assistant [dev]
mise run dev:install      # Load the integration in the dev Home Assistant and add it [dev]
mise run dev:logs         # The Home Assistant log (follows it without arguments) [dev]
mise run dev:panel        # Open the panel in Chromium, save screenshots (dev:up) [dev, panel]
mise run dev:pull         # Pull the Home Assistant image the tests run on [dev]
mise run dev:restart      # Restart the dev Home Assistant to pick up edits [dev]
mise run dev:screenshot   # Screenshot a page of the dev HA in Chromium (dev:up) [dev]
mise run dev:token        # Print a token for the dev HA (onboards it as dev/dev) [dev]
mise run dev:up           # Start the dev Home Assistant (port DEV_PORT, default 8123) [dev]
mise run format           # Apply ruff fixes and formatting
mise run frontend:build   # Build the panel into custom_components/<domain>/frontend [panel]
mise run frontend:test    # Frontend tests (Vitest, happy-dom; args go to vitest) [panel]
mise run frontend:type    # TypeScript check of the frontend (tsc --noEmit) [panel]
mise run hassfest         # Validate with hassfest of the latest HA, as CI does
mise run kit:ha           # Move tests and dev HA to another Home Assistant
mise run kit:status       # Kit version, newest release, edited kit files
mise run kit:update       # Pull ha-integration-kit's changes (copier update)
mise run lint             # ruff check and format check, workflow audit
mise run release          # Show the version, or release one (VERSION|patch|minor|...)
mise run setup            # Install the dev tools; test installs the rest on first use
mise run test             # Run the tests (extra arguments go to pytest)
mise run type             # mypy --strict on the integration
```

## Start a component

- Never edit `.copier-answers.yml` by hand; `mise run kit:update` changes it.
- A change the kit needs goes into the ha-integration-kit repository, then `mise run kit:update`
  here; never patch kit files in the component.

More: https://marzab.github.io/ha-integration-kit/start/

## Features

- The kit's features are listed in `kit.toml`; to use one the component does not have (for
  example `_kit/access.py` without `grants`), add it there and run `mise run kit:update`.

More: https://marzab.github.io/ha-integration-kit/features/

## Who owns what

- **The kit's files:** `tools/kit/`, `custom_components/<domain>/_kit/`, `tests/kit/`, and
  with a panel `frontend/src/kit/`, `frontend/test/kit/`, `vite.config.ts` and `tsconfig.json`.
  Also `.github/workflows/` (add workflows of your own next to them, under other names). Never
  edit them here, and never add files to those folders: `tests/kit/test_kit.py` fails (their
  hashes are in `.kit-lock.json`). A change they need goes into ha-integration-kit; then
  `mise run kit:update`.
- **Rendered from the kit's template and merged on update:** `mise.toml`, `pyproject.toml`,
  `.gitignore`. Small local additions are fine, such as a requirement in the `test` group, a
  `DEV_PORT`, `DEV_TZ` or `PANEL_PATH` of its own, or `[[tool.mypy.overrides]]` with
  `ignore_errors = true` for modules not typed yet (from before the kit; take a module off
  the list once it passes, never add new code to it).
- `ruff.toml` is the component's: it extends the kit's rules (`tools/kit/.ruff.toml`) and
  adds its own, each with a reason.
- `kit.toml` is the component's: the kit [features](features.md) it uses.
- **The integration's own:** everything else. That includes its code, manifest, translations,
  `quality_scale.yaml`, `tests/*.py`, the panel's own files in `frontend/`, README, CHANGELOG,
  `hacs.json` and the rest of `tools/`. Its tasks are files in `tools/tasks/`, shared code
  for them in `tools/scripts/`, its dev Home Assistant settings in `tools/`.
- `.copier-answers.yml` records the kit version and the answers. Never edit it by hand.

More: https://marzab.github.io/ha-integration-kit/ownership/

## WebSocket commands

- `_kit/websocket.py`: `@command(schema, admin=..., access=...)`, `@subscription(schema)` (live
  updates: the handler gets `send(data)` and returns how to stop), `async_register` in
  `async_setup` (needs `websocket_api` in the manifest's dependencies).

More: https://marzab.github.io/ha-integration-kit/backend/websocket/

## Actions

- `_kit/services.py`: `@service(name, schema, response=..., admin=..., access=...)`,
  `async_register` (in `async_setup`), `loaded_runtime_data` (Home Assistant's translated error
  when the entry is not loaded). Every action is in `services.yaml` and `translations/en.json`.

More: https://marzab.github.io/ha-integration-kit/backend/actions/

## A database (database feature)

- `_kit/database.py`: `DatabaseAccess(hass, name=, path=)` for a store with its own database
  file (executor calls, one write at a time, held during a backup for at most 30 s of a running
  write, close waits for running calls; disk failures raised as Home Assistant's translated
  errors naming `path`); with `_kit/backup.py` (`hold_writes_during_backup`) as the
  integration's `backup.py`. Files it writes itself: temp file in the same folder, then
  `os.replace`.
- `_kit/rows.py`: declare the tables once (`Table`, columns `text`/`integer`/`real`/`time`/
  `day`/`flag`/`json`, `.added(version)`, `indexes`) and pass `schema(...)` and `upgrades(...)`
  to `open_database`; write with `row()` and `insert`/`upsert`, read with `select()`, filter
  with `Q("col < ?", value)`, `eq(...)`, `one_of(...)` (values as parameters, never in the SQL
  text). Keep `upgrade_differences(tmp_path, SCHEMA_VERSION, *tables) == []` in the tests.
- `_kit/sqlite.py`: `open_database(path, version, schema, upgrades)` opens the integration's
  SQLite file: schema version in `PRAGMA user_version`, an older database copied next to it and
  then upgraded in one transaction, a newer one refused untouched; rollback journal and full
  sync. `database_info` for diagnostics and system health.

More: https://marzab.github.io/ha-integration-kit/backend/database/

## Grants (grants feature)

- `_kit/access.py` (`grants` feature): who may do what with the integration's own things. A
  grant is who (`person.<x>`, `EVERYONE`, `AUTOMATIONS` for calls without a user,
  `device:<id>` for a voice satellite), a level (`READ` < `CONTROL` < `EDIT`) and a resource
  (`kind:id` or `kind:*`); nothing granted is refused, admins included.
  `await async_setup_access(hass, DOMAIN, kinds=[...])` in `async_setup`;
  `access=Need(DOMAIN, level, lambda data: "kind:...")` on `@command`, `@subscription`,
  `@service` and `@tool`; `access_of(hass, DOMAIN)` for `can`, `require`, `visible` (lists),
  `async_set` (a new thing's first grants) and `async_remove_resource`.
- `access=` checks only the resource the request names: a handler that also reads or changes
  other resources checks each with `access_of(hass, DOMAIN).require(who, level, resource)`, or
  filters a list with `visible`.
- Refusals use `exceptions.not_allowed` in `translations/en.json`. The panel's
  `GrantEditor({ hass, domain, resource, levels })` (from `./kit/grant-editor.js`) changes grants. Grants cannot protect
  entity states, events, files and backups, or an admin's automations: show only counts in
  entities, keep events short.

More: https://marzab.github.io/ha-integration-kit/backend/grants/

## Assist tools (assist feature)

- `_kit/llm.py`: Assist tools in the integration's `llm.py`: `@tool(DOMAIN, name, description,
  parameters)` (read-only unless `writes=True`; `access=` for grants), `exposed(hass, DOMAIN,
  llm_context)` to offer them only to an assistant the user exposed one of the integration's
  entities to.

More: https://marzab.github.io/ha-integration-kit/backend/assist/

## Backend utilities (entities feature)

- `_kit/entity.py`: `RefreshingEntity`, an entity refreshed from the integration's own store
  after changes. Data polled from a device or service: Home Assistant's `DataUpdateCoordinator`.
- `_kit/renames.py`: `async_track_renames(hass, entry, domains, action)` calls
  `action(old, new)` when the user renames an entity of those domains; anything that stores
  entity ids (its database, options, its own entities' unique ids with
  `async_rename_unique_ids`) rewrites them, or it points at an id that no longer exists.

More: https://marzab.github.io/ha-integration-kit/backend/utilities/

## The panel (panel feature)

- `_kit/panel.py`: `Panel`, `async_serve_frontend`, `async_register_panel`,
  `async_remove_panel`; `unversioned=True` also serves its files at a fixed URL.
- Build panels on `KitPanel` from `frontend/src/kit/` (toolbar, `firstHass()`, `callWS()`,
  errors).
- Use Home Assistant's `ha-*` elements and theme variables; `mise run dev:panel` fails when an
  element the panel uses is not loaded. Built files are not committed.

More: https://marzab.github.io/ha-integration-kit/frontend/panel/

## Frontend utilities (panel feature)

- Buttons, fields, choices, dialogs and alerts are the typed functions in `ui.ts` (`Button`,
  `IconButton`, `Select`, `Input`, `Textarea`, `Switch`, `Checkbox`, `Dialog`, `Alert`, `Icon`):
  Home Assistant's own elements in a panel, native in tests. Not native `<button>`/`<input>`,
  and never a kit element by tag name: each kit element has its function (`GrantEditor` too),
  and the tags carry the integration's domain (`<domain>-kit-button`): select them by class
  (`.kit-input.tag`, each has `kit-<name>` besides the `class` given).
- Dates go through `dates.ts` (`loc(hass)` follows the user's profile: time zone, 12/24 hours,
  `firstDay` for `weekStart`, `formatDateNumeric`), texts through `translator()` from
  `i18n.ts`, shared looks
  through `styles.ts`.
- Frontend tests are in `frontend/test/` (Vitest, happy-dom), using `fakeHass()`, `mount()` and
  `settle()` from `frontend/test/kit/`.

More: https://marzab.github.io/ha-integration-kit/frontend/utilities/

## Tasks

- Every command is a mise task (`mise tasks` lists them); arguments after `--` go to the task.
  `mise run check` is what CI runs: lint (with zizmor on the workflows), types, tests, the
  panel's types, build and tests, and the component's own `check:<name>` tasks.
- The component's own tasks are executable Python files in `tools/tasks/` (folder = prefix:
  `tools/tasks/e2e/mobile.py` is `e2e:mobile`) starting with
  `#!/usr/bin/env -S uv run --no-project --quiet python` and `# MISE description="..."` (at
  most 60 characters), so they run on Windows too. No `tools/tasks.toml`, no `.toml` files in
  `tools/kit/` or `tools/tasks/`; the kit's tasks are its files in `tools/kit/`.

More: https://marzab.github.io/ha-integration-kit/tasks/

## The dev Home Assistant

- The dev Home Assistant (`dev` feature) is the only one the tasks touch: `mise run dev:up`,
  `mise run dev:install` (adds the integration through its config flow, answers from
  `tools/dev-flow.json`), `dev:token`, `dev:panel`, `dev:screenshot`, `dev:logs`. Its files are
  in `.dev/`. Users: dev/dev (owner, admin) and user/user (not an admin, `person.user`):
  `--user user`.
- Scripted checks use `tools/kit/scripts/devha.py` (`DevHA()`, `Checks`) after
  `devenv.prepare()`, not a client of their own; browser checks run through
  `devenv.playwright(script, *args)`.

More: https://marzab.github.io/ha-integration-kit/dev/

## Python

- Python 3.14, every signature typed, `mypy --strict` passes; `ruff format` and `ruff check` are
  clean (line length 100).
- `manifest.json` requirements are also pinned, at the same version, in the `test` group of
  `pyproject.toml`; a pin Home Assistant has too (its integrations' requirements, the frontend,
  its constraints) is the same version as Home Assistant's. Kit tests check both.
- Use the kit's shared code instead of writing your own (the kit pages list it).
- Data written by a newer version is never read by an older one: Home Assistant already refuses
  a config entry with a newer major `VERSION` and `Store` data with a newer major version (keep
  minor versions for changes older code can read); the integration's own database files use
  `_kit/sqlite.py`. Bump `VERSION` / the schema version for every change older code would
  misread, and keep a test that opens the previous format.
- Errors users see are translated: raise `ServiceValidationError` / `HomeAssistantError` with
  `translation_domain=DOMAIN`, a `translation_key` from `exceptions` in `translations/en.json`
  and `translation_placeholders`. Repair issues use `issues.<key>` (title and description).

More: https://marzab.github.io/ha-integration-kit/python/

## Testing

- `tests/conftest.py` loads `tests.kit.plugin`: custom integrations are enabled in every test
  that uses `hass`; `domain`, `config_entry` and `setup_entry` are ready (override `entry_data`,
  `entry_options` and `entry_subentries`, a list of `subentry(type, title, data)` from
  `tests.kit.plugin`).
- Test behaviour at public boundaries (the config flow, entities, actions, WebSocket commands,
  views), not internals. Use a parametrized table over near-identical tests. Mock only external
  I/O, and never add tests just for coverage.
- No network and no sleeping in tests; a bug fix starts with a failing test. A test that runs
  over 30 seconds fails (pytest-timeout).
- pytest runs asyncio in debug mode: a blocking call or a slow callback in the event loop is
  reported; fix it (`hass.async_add_executor_job`) rather than silence it.
- Kit tests also check brand images, translations (same keys and placeholders in every
  language), translated exceptions and repair issues, actions in `services.yaml`, pins against
  Home Assistant's, `hacs.json`'s minimum, and `kit.toml` against the kit's files.

More: https://marzab.github.io/ha-integration-kit/testing/

## Releases and CI

- `mise run release` is the only way the version changes (tag in the same push); extras and
  version stamps are in `[tool.kit.release]` in `pyproject.toml`.
- `mise run kit:ha -- <version> [--min <version>]` moves tests and the dev Home Assistant to
  another release; `-- beta --trial` only runs the tests on the newest beta.
- With a change Home Assistant can see, also run `mise run hassfest`, and `mise run dev:install`
  (plus `mise run dev:panel` with a panel) against the dev Home Assistant.

More: https://marzab.github.io/ha-integration-kit/release/

## Before you finish

`mise run check` passes. With a change Home Assistant can see, also run `mise run hassfest`, and
`mise run dev:install` (plus `mise run dev:panel` with a panel) against the dev Home Assistant.
