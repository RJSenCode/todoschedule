"""Storage location handling, schema and connections for the SQLite database."""
import json
import os
import re
import shutil
import sqlite3
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("DATA_DIR") or ROOT / "data")
DEFAULT_DB = Path(os.environ.get("DB_PATH") or DATA_DIR / "todoschedule.db")
LOCATION_FILE = DATA_DIR / "location.json"
DB_NAME = "todoschedule.db"

SCHEMA_VERSION = 2
SCHEMA = """
CREATE TABLE workspaces (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE groups (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#6366f1', collapsed INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '', repeat TEXT NOT NULL DEFAULT 'daily',
  duration_min INTEGER, tags TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE completions (
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  start_ts INTEGER NOT NULL, end_ts INTEGER NOT NULL
);
CREATE INDEX idx_completions_task ON completions(task_id, end_ts);
CREATE INDEX idx_tasks_ws ON tasks(workspace_id, position);
CREATE TABLE pins (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL, color TEXT NOT NULL DEFAULT 'yellow', kind TEXT NOT NULL, value TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""

_lock = threading.Lock()
_state = {"db_path": DEFAULT_DB, "data_path": "", "error": ""}


class LocationError(Exception):
    pass


def _read_pointer() -> str:
    try:
        return json.loads(LOCATION_FILE.read_text()).get("data_path", "")
    except (OSError, ValueError):
        return ""


def _write_pointer(path: str):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    LOCATION_FILE.write_text(json.dumps({"data_path": path}))


def validate_dir(raw: str) -> Path:
    raw = raw.strip()
    if os.name != "nt" and re.match(r"^[A-Za-z]:[\\/]", raw):
        raise LocationError("This looks like a Windows path, but the app is running on Linux/macOS.")
    path = Path(os.path.expanduser(raw))
    if not path.is_absolute():
        raise LocationError("Please enter an absolute folder path, e.g. /mnt/data/todoschedule")
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / ".write-test"
        probe.write_text("ok")
        probe.unlink()
    except OSError as e:
        raise LocationError(f"Folder is not writable by the app: {e.strerror or e}. "
                            f"Give the service user write access to it.")
    return path


def init_location():
    """Pick the database from the saved location; fall back to the default one with an error note."""
    raw = _read_pointer()
    with _lock:
        _state.update(data_path=raw, error="", db_path=DEFAULT_DB)
        if raw:
            try:
                _state["db_path"] = validate_dir(raw) / DB_NAME
            except LocationError as e:
                _state["error"] = str(e)
    ensure_schema()


def location_info() -> dict:
    return {"data_path": _state["data_path"], "db_path": str(_state["db_path"]),
            "default_db_path": str(DEFAULT_DB), "error": _state["error"]}


def set_location(raw: str, copy_existing: bool) -> dict:
    raw = raw.strip()
    if not raw:
        _write_pointer("")
        init_location()
        return location_info()
    target = validate_dir(raw) / DB_NAME
    if copy_existing and not target.exists() and Path(_state["db_path"]).exists():
        src = sqlite3.connect(_state["db_path"])
        dst = sqlite3.connect(target)
        with dst:
            src.backup(dst)
        src.close()
        dst.close()
    _write_pointer(raw)
    init_location()
    return location_info()


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(_state["db_path"], timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def normalize_positions(conn, wid, legacy=False):
    """Give tasks and groups one shared, gap-free ordering: top-level items, each group followed by its tasks."""
    groups = {r["id"]: r["position"] for r in conn.execute("SELECT id, position FROM groups WHERE workspace_id=?", (wid,))}
    tasks = conn.execute("SELECT id, group_id, position FROM tasks WHERE workspace_id=?", (wid,)).fetchall()
    kids = {}
    top = []
    for t in tasks:
        if t["group_id"] in groups:
            kids.setdefault(t["group_id"], []).append((t["position"], t["id"]))
        else:
            top.append((t["position"], 0 if legacy else 1, t["id"], "t"))
    for gid, pos in groups.items():
        top.append((pos, 1 if legacy else 0, gid, "g"))
    top.sort(key=(lambda x: (x[1], x[0], x[2])) if legacy else (lambda x: (x[0], x[1], x[2])))
    i = 0
    for _, _, ident, kind in top:
        if kind == "t":
            conn.execute("UPDATE tasks SET position=? WHERE id=?", (i, ident))
            i += 1
            continue
        conn.execute("UPDATE groups SET position=? WHERE id=?", (i, ident))
        i += 1
        for _, tid in sorted(kids.get(ident, [])):
            conn.execute("UPDATE tasks SET position=? WHERE id=?", (i, tid))
            i += 1


def ensure_schema():
    path = Path(_state["db_path"])
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = connect()
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        if conn.execute("PRAGMA user_version").fetchone()[0] == 0:
            conn.executescript(SCHEMA)
            import time
            conn.execute("INSERT INTO workspaces(name, position, created_at) VALUES ('My workspace', 0, ?)",
                         (int(time.time() * 1000),))
            conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
            conn.commit()
        elif conn.execute("PRAGMA user_version").fetchone()[0] == 1:
            for r in conn.execute("SELECT id FROM workspaces").fetchall():
                normalize_positions(conn, r["id"], legacy=True)
            conn.execute("PRAGMA user_version=2")
            conn.commit()
    finally:
        conn.close()
