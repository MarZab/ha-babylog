"""Home Assistant backup platform: keep the database file consistent while a
backup copies it.

Every write is one transaction under the store's write lock (`store.access`, the
template kit's DatabaseAccess), in rollback journal mode, so with the lock held
and no transaction open the whole database is in `babylog.db` (no journal or
WAL file to copy along). `async_pre_backup` waits for a running write to finish
and takes the lock; writes that arrive during the backup wait until
`async_post_backup` releases it.

(The app's backup file format is in app_backup.py.)
"""

from __future__ import annotations

from ._kit.backup import hold_writes_during_backup
from .const import DOMAIN

async_pre_backup, async_post_backup = hold_writes_during_backup(
    DOMAIN, lambda entry: entry.runtime_data.access
)
