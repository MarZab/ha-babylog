"""Constants for the Junior baby log integration."""

from __future__ import annotations

DOMAIN = "babylog"

# The database: /config/.storage/babylog/babylog.db (the folder may hold more files later).
DB_FOLDER = ".storage/babylog"
OLD_FOLDER = "babylog"  # until 2026.12.3; moving.py moves it
DB_FILE = "babylog.db"

KIND_FEEDING = "feeding"
KIND_SLEEP = "sleep"
KIND_BOTTLE = "bottle"
KIND_DIAPER = "diaper"
KIND_COMMENT = "comment"
KIND_PHOTO = "photo"

# The kinds the iOS app knows (sync and backup files).
KINDS = [KIND_FEEDING, KIND_SLEEP, KIND_BOTTLE, KIND_DIAPER, KIND_COMMENT]
# Every kind: photos (an image file next to the database, see photos.py) only
# reach a client that asks for them (`include_photos`).
ALL_KINDS = [*KINDS, KIND_PHOTO]
SESSION_KINDS = [KIND_FEEDING, KIND_SLEEP, KIND_BOTTLE]

DEFAULT_BABY_NAME = "Baby"

# Entity keys per platform. Anything else registered for the entry (entities
# from earlier versions) is removed on setup.
SENSOR_KEYS = {"feeding", "diaper", "next_event"}
BINARY_SENSOR_KEYS = {"sleeping", "feed_window"}

SERVICE_UPSERT = "upsert"
SERVICE_DELETE = "delete"
SERVICE_LIST = "list"
SERVICE_EXPORT = "export"
SERVICE_IMPORT = "import"
SERVICE_STATS = "stats"

PANEL_URL_PATH = "junior"
