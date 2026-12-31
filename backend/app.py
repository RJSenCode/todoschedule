import json
import logging
import os
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from flask import Flask, g, jsonify, request, send_from_directory

import db as store

ROOT = store.ROOT
FRONTEND = ROOT / "frontend"
VERSION = (ROOT / "VERSION").read_text().strip()

HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8080"))
LOG_LEVEL = os.environ.get("LOG_LEVEL", "INFO").upper()

logging.basicConfig(level=LOG_LEVEL, format="%(asctime)s %(levelname)s %(message)s")
app = Flask(__name__, static_folder=None)
app.json.sort_keys = False

REPEATS = ("daily", "weekly", "monthly", "yearly", "once")
PIN_KINDS = ("tag", "repeat", "task", "group")
RANGES = ("day", "week", "month", "year")
DEFAULT_TASK_MINUTES = 15
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
               "October", "November", "December"]
WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

DEFAULT_SETTINGS = {
    "theme": "midnight", "accent": "", "week_start": 0, "chart_type": "bar", "chart_range": "week",
    "chart_metric": "count", "chart_split": "task", "compact": False, "animations": True,
}


class ApiError(Exception):
    def __init__(self, message, status=400):
        self.message, self.status = message, status


@app.errorhandler(ApiError)
def _api_error(e):
    return jsonify(error=e.message), e.status


@app.errorhandler(sqlite3.Error)
def _db_error(e):
    logging.exception("database error")
    return jsonify(error=f"Database error: {e}"), 500


def db():
    if "db" not in g:
        g.db = store.connect()
    return g.db


@app.teardown_request
def _close(exc):
    conn = g.pop("db", None)
    if conn:
        conn.commit() if exc is None else conn.rollback()
        conn.close()


def now_ms() -> int:
    return int(time.time() * 1000)


def body() -> dict:
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ApiError("JSON object expected")
    return data


def tz_arg() -> int:
    try:
        return max(-900, min(900, int(request.args.get("tz", 0))))
    except ValueError:
        return 0


# ---------- time helpers (tz = minutes east of UTC, supplied by the browser) ----------
def local_dt(ms, tz):
    return datetime.fromtimestamp((ms + tz * 60000) / 1000, timezone.utc).replace(tzinfo=None)


def to_ms(naive_local, tz):
    return int(naive_local.replace(tzinfo=timezone.utc).timestamp() * 1000) - tz * 60000


def day_floor(d):
    return d.replace(hour=0, minute=0, second=0, microsecond=0)


def period_bounds(repeat, ms, tz, week_start):
    """[start, end) in ms of the day/week/month/year that contains ms. Once-tasks use the day."""
    d = day_floor(local_dt(ms, tz))
    if repeat == "weekly":
        start = d - timedelta(days=(d.weekday() - week_start) % 7)
        end = start + timedelta(days=7)
    elif repeat == "monthly":
        start = d.replace(day=1)
        end = (start + timedelta(days=32)).replace(day=1)
    elif repeat == "yearly":
        start = d.replace(month=1, day=1)
        end = start.replace(year=start.year + 1)
    else:
        start, end = d, d + timedelta(days=1)
    return to_ms(start, tz), to_ms(end, tz)


def ref_ms():
    """The day the user is looking at (defaults to now)."""
    try:
        v = int(request.args.get("date") or 0)
    except ValueError:
        v = 0
    return v or now_ms()


# ---------- serialisation ----------
def get_settings():
    out = dict(DEFAULT_SETTINGS)
    for r in db().execute("SELECT key, value FROM settings"):
        if r["key"] in out:
            try:
                out[r["key"]] = json.loads(r["value"])
            except ValueError:
                pass
    return out


def parse_tags(raw):
    if isinstance(raw, list):
        raw = ",".join(map(str, raw))
    seen, tags = set(), []
    for t in str(raw or "").split(","):
        t = t.strip()[:30]
        if t and t.lower() not in seen:
            seen.add(t.lower())
            tags.append(t)
    return tags


TASK_SQL = """SELECT t.*, (SELECT MAX(end_ts) FROM completions c WHERE c.task_id = t.id) AS last_done,
              (SELECT COUNT(*) FROM completions c WHERE c.task_id = t.id) AS total_done FROM tasks t"""


def task_view(r, tz, week_start, ref):
    ds, de = period_bounds("daily", ref, tz, week_start)
    ps, pe = period_bounds(r["repeat"], ref, tz, week_start)
    has = lambda lo, hi: db().execute("SELECT 1 FROM completions WHERE task_id=? AND end_ts>=? AND end_ts<?",
                                      (r["id"], lo, hi)).fetchone() is not None
    visible = r["created_at"] < de
    if r["repeat"] == "once":
        done = has(ds, de)
        visible = visible and not has(0, ds)
    else:
        done = has(ps, pe)
    return {"id": r["id"], "workspace_id": r["workspace_id"], "group_id": r["group_id"], "title": r["title"],
            "repeat": r["repeat"], "duration_min": r["duration_min"], "tags": parse_tags(r["tags"]),
            "notes": r["notes"], "position": r["position"], "created_at": r["created_at"],
            "last_done": r["last_done"], "total_done": r["total_done"], "done": done, "visible": visible}


def get_task(task_id, tz=0):
    r = db().execute(TASK_SQL + " WHERE t.id = ?", (task_id,)).fetchone()
    if not r:
        raise ApiError("Task not found", 404)
    return task_view(r, tz, get_settings()["week_start"], ref_ms())


def rows(sql, args=()):
    return [dict(r) for r in db().execute(sql, args)]


def workspace_exists(wid):
    if not db().execute("SELECT 1 FROM workspaces WHERE id=?", (wid,)).fetchone():
        raise ApiError("Workspace not found", 404)


# ---------- pages ----------
@app.get("/")
def index():
    return send_from_directory(FRONTEND, "index.html")


@app.get("/api/health")
def health():
    return jsonify(status="ok", version=VERSION)


# ---------- state ----------
@app.get("/api/state")
def state():
    tz = tz_arg()
    settings = get_settings()
    workspaces = rows("SELECT id, name, position FROM workspaces ORDER BY position, id")
    try:
        wid = int(request.args.get("workspace", 0))
    except ValueError:
        wid = 0
    if wid not in {w["id"] for w in workspaces}:
        wid = workspaces[0]["id"]
    now = now_ms()
    tasks = [task_view(r, tz, settings["week_start"], ref_ms())
             for r in db().execute(TASK_SQL + " WHERE t.workspace_id=? ORDER BY t.position, t.id", (wid,))]
    return jsonify(
        version=VERSION, now=now, workspaces=workspaces, workspace=wid, tasks=tasks,
        groups=rows("SELECT id, name, color, collapsed, position FROM groups WHERE workspace_id=? ORDER BY position, id", (wid,)),
        pins=rows("SELECT id, title, color, kind, value FROM pins WHERE workspace_id=? ORDER BY position, id", (wid,)),
        settings=settings, location=store.location_info())


# ---------- workspaces ----------
@app.post("/api/workspaces")
def workspace_create():
    name = str(body().get("name", "")).strip()[:60] or "New workspace"
    pos = db().execute("SELECT COALESCE(MAX(position), -1) + 1 FROM workspaces").fetchone()[0]
    cur = db().execute("INSERT INTO workspaces(name, position, created_at) VALUES (?,?,?)", (name, pos, now_ms()))
    return jsonify(id=cur.lastrowid, name=name, position=pos), 201


@app.patch("/api/workspaces/<int:wid>")
def workspace_rename(wid):
    workspace_exists(wid)
    name = str(body().get("name", "")).strip()[:60]
    if not name:
        raise ApiError("Name required")
    db().execute("UPDATE workspaces SET name=? WHERE id=?", (name, wid))
    return jsonify(id=wid, name=name)


@app.delete("/api/workspaces/<int:wid>")
def workspace_delete(wid):
    workspace_exists(wid)
    if db().execute("SELECT COUNT(*) FROM workspaces").fetchone()[0] <= 1:
        raise ApiError("The last workspace cannot be deleted")
    db().execute("DELETE FROM workspaces WHERE id=?", (wid,))
    return jsonify(ok=True)


# ---------- tasks ----------
def renumber(workspace_id, ids):
    for i, tid in enumerate(ids):
        db().execute("UPDATE tasks SET position=? WHERE id=? AND workspace_id=?", (i, tid, workspace_id))


def clean_task_fields(data, partial):
    out = {}
    if "title" in data or not partial:
        out["title"] = str(data.get("title", ""))[:200]
    if "repeat" in data or not partial:
        rep = data.get("repeat", "once")
        if rep not in REPEATS:
            raise ApiError("Invalid repeat")
        out["repeat"] = rep
    if "duration_min" in data or not partial:
        d = data.get("duration_min")
        if d in (None, ""):
            out["duration_min"] = None
        else:
            try:
                d = int(d)
            except (TypeError, ValueError):
                raise ApiError("Duration must be a number of minutes")
            if not 0 < d <= 1440:
                raise ApiError("Duration must be between 1 and 1440 minutes")
            out["duration_min"] = d
    if "tags" in data or not partial:
        out["tags"] = ",".join(parse_tags(data.get("tags", "")))
    if "notes" in data or not partial:
        out["notes"] = str(data.get("notes", ""))[:2000]
    if "created_at" in data:
        try:
            out["created_at"] = int(data["created_at"])
        except (TypeError, ValueError):
            raise ApiError("Invalid date")
    if "group_id" in data:
        gid = data["group_id"]
        if gid is not None and not db().execute("SELECT 1 FROM groups WHERE id=?", (gid,)).fetchone():
            raise ApiError("Group not found", 404)
        out["group_id"] = gid
    return out


@app.post("/api/tasks")
def task_create():
    data = body()
    wid = data.get("workspace_id")
    workspace_exists(wid)
    fields = clean_task_fields(data, partial=False)
    after = data.get("after_id")
    if "group_id" not in data and after:
        r = db().execute("SELECT group_id FROM tasks WHERE id=?", (after,)).fetchone()
        fields["group_id"] = r["group_id"] if r else None
    fields.setdefault("group_id", None)
    fields.setdefault("created_at", now_ms())
    anchor = db().execute("SELECT position FROM tasks WHERE id=?", (after,)).fetchone() if after else None
    if anchor:
        fields["position"] = anchor["position"] + 0.5
    else:
        fields["position"] = db().execute("""SELECT MAX(COALESCE((SELECT MAX(position) FROM tasks WHERE workspace_id=?), -1),
                                  COALESCE((SELECT MAX(position) FROM groups WHERE workspace_id=?), -1)) + 1""",
                                          (wid, wid)).fetchone()[0]
    cols = ", ".join(fields)
    cur = db().execute(f"INSERT INTO tasks(workspace_id, {cols}) VALUES (?, {', '.join('?' * len(fields))})",
                       (wid, *fields.values()))
    store.normalize_positions(db(), wid)
    return jsonify(get_task(cur.lastrowid, tz_arg())), 201


@app.patch("/api/tasks/<int:tid>")
def task_update(tid):
    get_task(tid)
    fields = clean_task_fields(body(), partial=True)
    if fields:
        db().execute(f"UPDATE tasks SET {', '.join(k + '=?' for k in fields)} WHERE id=?", (*fields.values(), tid))
    return jsonify(get_task(tid, tz_arg()))


@app.delete("/api/tasks/<int:tid>")
def task_delete(tid):
    get_task(tid)
    db().execute("DELETE FROM pins WHERE kind='task' AND value=?", (str(tid),))
    db().execute("DELETE FROM tasks WHERE id=?", (tid,))
    return jsonify(ok=True)


@app.post("/api/tasks/<int:tid>/toggle")
def task_toggle(tid):
    tz = tz_arg()
    task = get_task(tid, tz)
    week_start = get_settings()["week_start"]
    ref, now = ref_ms(), now_ms()
    ds, de = period_bounds("daily", ref, tz, week_start)
    ps, pe = period_bounds(task["repeat"], ref, tz, week_start)
    if task["done"]:
        db().execute("DELETE FROM completions WHERE task_id=? AND end_ts>=? AND end_ts<?", (tid, ps, pe))
    else:
        minutes = task["duration_min"] or DEFAULT_TASK_MINUTES
        if ds <= now < de:
            end = now
        else:
            end = ds + (now - period_bounds("daily", now, tz, week_start)[0])
        end = min(de - 1, max(end, ds + minutes * 60000))
        db().execute("INSERT INTO completions(task_id, start_ts, end_ts) VALUES (?,?,?)",
                     (tid, end - minutes * 60000, end))
    return jsonify(get_task(tid, tz))


@app.post("/api/layout")
def layout():
    data = body()
    wid = data.get("workspace_id")
    workspace_exists(wid)
    group = None
    for i, item in enumerate(data.get("items", [])):
        if item.get("type") == "group":
            group = item["id"]
            db().execute("UPDATE groups SET position=? WHERE id=? AND workspace_id=?", (i, group, wid))
        else:
            gid = item.get("group_id")
            db().execute("UPDATE tasks SET position=?, group_id=? WHERE id=? AND workspace_id=?",
                         (i, gid, item["id"], wid))
    store.normalize_positions(db(), wid)
    return jsonify(ok=True)


# ---------- completions ----------
def completion_view(r):
    return {"id": r["id"], "task_id": r["task_id"], "start": r["start_ts"], "end": r["end_ts"]}


def clean_span(data):
    try:
        start, end = int(data["start"]), int(data["end"])
    except (KeyError, TypeError, ValueError):
        raise ApiError("start and end (ms) are required")
    if end <= start:
        raise ApiError("End must be after start")
    if end - start > 24 * 3600 * 1000:
        raise ApiError("An activity cannot be longer than 24 hours")
    return start, end


@app.get("/api/completions")
def completions_list():
    try:
        wid, start, end = (int(request.args[k]) for k in ("workspace", "from", "to"))
    except (KeyError, ValueError):
        raise ApiError("workspace, from and to are required")
    res = db().execute("""SELECT c.* FROM completions c JOIN tasks t ON t.id = c.task_id
                          WHERE t.workspace_id=? AND c.end_ts > ? AND c.start_ts < ? ORDER BY c.start_ts""",
                       (wid, start, end))
    return jsonify([completion_view(r) for r in res])


@app.post("/api/completions")
def completion_create():
    data = body()
    get_task(data.get("task_id"))
    start, end = clean_span(data)
    cur = db().execute("INSERT INTO completions(task_id, start_ts, end_ts) VALUES (?,?,?)",
                       (data["task_id"], start, end))
    return jsonify(id=cur.lastrowid, task_id=data["task_id"], start=start, end=end), 201


@app.patch("/api/completions/<int:cid>")
def completion_update(cid):
    r = db().execute("SELECT * FROM completions WHERE id=?", (cid,)).fetchone()
    if not r:
        raise ApiError("Not found", 404)
    start, end = clean_span(body())
    db().execute("UPDATE completions SET start_ts=?, end_ts=? WHERE id=?", (start, end, cid))
    return jsonify(id=cid, task_id=r["task_id"], start=start, end=end)


@app.delete("/api/completions/<int:cid>")
def completion_delete(cid):
    db().execute("DELETE FROM completions WHERE id=?", (cid,))
    return jsonify(ok=True)


# ---------- statistics for the charts ----------
def stats_window(rng, anchor, tz, week_start):
    d = day_floor(local_dt(anchor, tz))
    if rng == "day":
        start, end = d, d + timedelta(days=1)
        labels = [f"{h:02d}:00" for h in range(24)]
        label = f"{WEEKDAYS[d.weekday()]}, {d.day} {MONTHS[d.month - 1]} {d.year}"
        bucket = lambda x: x.hour
    elif rng == "week":
        start = d - timedelta(days=(d.weekday() - week_start) % 7)
        end = start + timedelta(days=7)
        days = [start + timedelta(days=i) for i in range(7)]
        labels = [f"{WEEKDAYS[x.weekday()]} {x.day}" for x in days]
        last = days[-1]
        label = f"{start.day} {MONTHS[start.month - 1]} – {last.day} {MONTHS[last.month - 1]} {last.year}"
        bucket = lambda x: (day_floor(x) - start).days
    elif rng == "month":
        start = d.replace(day=1)
        end = (start + timedelta(days=32)).replace(day=1)
        labels = [str(i + 1) for i in range((end - start).days)]
        label = f"{MONTHS_LONG[start.month - 1]} {start.year}"
        bucket = lambda x: x.day - 1
    else:
        start, end = d.replace(month=1, day=1), d.replace(year=d.year + 1, month=1, day=1)
        labels = MONTHS
        label = str(start.year)
        bucket = lambda x: x.month - 1
    return start, end, labels, label, bucket


@app.get("/api/stats")
def stats():
    tz = tz_arg()
    rng = request.args.get("range", "week")
    if rng not in RANGES:
        raise ApiError("Invalid range")
    try:
        wid = int(request.args["workspace"])
        anchor = int(request.args.get("anchor") or now_ms())
    except (KeyError, ValueError):
        raise ApiError("workspace required")
    start, end, labels, label, bucket = stats_window(rng, anchor, tz, get_settings()["week_start"])
    t0, t1 = to_ms(start, tz), to_ms(end, tz)
    series = {}
    for t in db().execute("SELECT id, title, group_id FROM tasks WHERE workspace_id=? ORDER BY position, id", (wid,)):
        series[t["id"]] = {"id": t["id"], "title": t["title"], "group_id": t["group_id"],
                           "count": [0] * len(labels), "minutes": [0] * len(labels)}
    res = db().execute("""SELECT c.task_id, c.start_ts, c.end_ts FROM completions c JOIN tasks t ON t.id=c.task_id
                          WHERE t.workspace_id=? AND c.end_ts>=? AND c.end_ts<?""", (wid, t0, t1))
    for r in res:
        i = bucket(local_dt(r["end_ts"], tz))
        s = series[r["task_id"]]
        s["count"][i] += 1
        s["minutes"][i] += round((r["end_ts"] - r["start_ts"]) / 60000)
    return jsonify(range=rng, label=label, from_ts=t0, to_ts=t1, labels=labels, tasks=list(series.values()),
                   groups=rows("SELECT id, name, color FROM groups WHERE workspace_id=? ORDER BY position, id", (wid,)))


def bucket_floor(d, kind, week_start):
    if kind == "hour":
        return d.replace(minute=0, second=0, microsecond=0)
    d = day_floor(d)
    if kind == "day":
        return d
    if kind == "week":
        return d - timedelta(days=(d.weekday() - week_start) % 7)
    return d.replace(day=1)


def bucket_next(d, kind):
    if kind == "hour":
        return d + timedelta(hours=1)
    if kind == "day":
        return d + timedelta(days=1)
    if kind == "week":
        return d + timedelta(days=7)
    return (d + timedelta(days=32)).replace(day=1)


@app.get("/api/timeline")
def timeline():
    """Completions bucketed over an arbitrary window; the bucket size follows the zoom level."""
    tz = tz_arg()
    try:
        wid = int(request.args["workspace"])
        t0, t1 = int(request.args["from"]), int(request.args["to"])
    except (KeyError, ValueError):
        raise ApiError("workspace, from and to required")
    span_days = (t1 - t0) / 86400000
    if not 0 < span_days <= 366 * 30:
        raise ApiError("Invalid window")
    kind = "hour" if span_days <= 3 else "day" if span_days <= 75 else "week" if span_days <= 200 else "month"
    ws = get_settings()["week_start"]
    starts, cur = [], bucket_floor(local_dt(t0, tz), kind, ws)
    end_local = local_dt(t1, tz)
    while cur < end_local:
        starts.append(cur)
        cur = bucket_next(cur, kind)
    index = {to_ms(b, tz): i for i, b in enumerate(starts)}
    multi_year = starts[0].year != starts[-1].year
    labels = []
    for b in starts:
        if kind == "hour":
            labels.append(f"{b.hour:02d}:00" if span_days <= 1.2 else f"{WEEKDAYS[b.weekday()]} {b.hour:02d}:00")
        elif kind == "day":
            labels.append(f"{WEEKDAYS[b.weekday()]} {b.day}" if span_days <= 10 else f"{b.day} {MONTHS[b.month - 1]}")
        elif kind == "week":
            labels.append(f"{b.day} {MONTHS[b.month - 1]}")
        else:
            labels.append(f"{MONTHS[b.month - 1]} {str(b.year)[2:]}" if multi_year else MONTHS[b.month - 1])
    series = {}
    for t in db().execute("SELECT id, title, group_id FROM tasks WHERE workspace_id=? ORDER BY position, id", (wid,)):
        series[t["id"]] = {"id": t["id"], "title": t["title"], "group_id": t["group_id"],
                           "count": [0] * len(labels), "minutes": [0] * len(labels)}
    res = db().execute("""SELECT c.task_id, c.start_ts, c.end_ts FROM completions c JOIN tasks t ON t.id=c.task_id
                          WHERE t.workspace_id=? AND c.end_ts>=? AND c.end_ts<?""", (wid, t0, t1))
    for r in res:
        i = index.get(to_ms(bucket_floor(local_dt(r["end_ts"], tz), kind, ws), tz))
        if i is None:
            continue
        s = series[r["task_id"]]
        s["count"][i] += 1
        s["minutes"][i] += round((r["end_ts"] - r["start_ts"]) / 60000)
    return jsonify(bucket=kind, from_ts=t0, to_ts=t1, labels=labels, tasks=list(series.values()),
                   groups=rows("SELECT id, name, color FROM groups WHERE workspace_id=? ORDER BY position, id", (wid,)))


# ---------- groups ----------
@app.post("/api/groups")
def group_create():
    data = body()
    wid = data.get("workspace_id")
    workspace_exists(wid)
    ids = [int(i) for i in data.get("task_ids", [])]
    first = db().execute(f"SELECT MIN(position) FROM tasks WHERE workspace_id=? AND id IN ({','.join('?' * len(ids))})",
                         (wid, *ids)).fetchone()[0] if ids else None
    if first is not None:
        pos = first - 0.5
    else:
        pos = db().execute("""SELECT MAX(COALESCE((SELECT MAX(position) FROM tasks WHERE workspace_id=?), -1),
                              COALESCE((SELECT MAX(position) FROM groups WHERE workspace_id=?), -1)) + 1""",
                           (wid, wid)).fetchone()[0]
    name = str(data.get("name", "")).strip()[:60] or "New group"
    color = str(data.get("color") or "#6366f1")[:20]
    cur = db().execute("INSERT INTO groups(workspace_id, name, color, position) VALUES (?,?,?,?)", (wid, name, color, pos))
    for tid in ids:
        db().execute("UPDATE tasks SET group_id=? WHERE id=? AND workspace_id=?", (cur.lastrowid, tid, wid))
    store.normalize_positions(db(), wid)
    return jsonify(id=cur.lastrowid, name=name, color=color, collapsed=0), 201


@app.patch("/api/groups/<int:gid>")
def group_update(gid):
    data = body()
    sets, vals = [], []
    if "name" in data:
        sets.append("name=?")
        vals.append(str(data["name"]).strip()[:60] or "Group")
    if "color" in data:
        sets.append("color=?")
        vals.append(str(data["color"])[:20])
    if "collapsed" in data:
        sets.append("collapsed=?")
        vals.append(1 if data["collapsed"] else 0)
    if sets:
        db().execute(f"UPDATE groups SET {', '.join(sets)} WHERE id=?", (*vals, gid))
    return jsonify(ok=True)


@app.delete("/api/groups/<int:gid>")
def group_delete(gid):
    row = db().execute("SELECT workspace_id FROM groups WHERE id=?", (gid,)).fetchone()
    if request.args.get("tasks") == "delete":
        db().execute("DELETE FROM tasks WHERE group_id=?", (gid,))
    db().execute("DELETE FROM pins WHERE kind='group' AND value=?", (str(gid),))
    db().execute("DELETE FROM groups WHERE id=?", (gid,))
    if row:
        store.normalize_positions(db(), row["workspace_id"])
    return jsonify(ok=True)


# ---------- pins ----------
def clean_pin(data, partial):
    out = {}
    if "title" in data or not partial:
        out["title"] = str(data.get("title", "")).strip()[:40] or "Pin"
    if "color" in data or not partial:
        out["color"] = str(data.get("color") or "yellow")[:20]
    if not partial:
        if data.get("kind") not in PIN_KINDS:
            raise ApiError("Invalid pin kind")
        out["kind"] = data["kind"]
        out["value"] = str(data.get("value", ""))[:100]
    return out


@app.post("/api/pins")
def pin_create():
    data = body()
    wid = data.get("workspace_id")
    workspace_exists(wid)
    fields = clean_pin(data, False)
    pos = db().execute("SELECT COALESCE(MAX(position), -1) + 1 FROM pins WHERE workspace_id=?", (wid,)).fetchone()[0]
    cur = db().execute("INSERT INTO pins(workspace_id, title, color, kind, value, position) VALUES (?,?,?,?,?,?)",
                       (wid, fields["title"], fields["color"], fields["kind"], fields["value"], pos))
    return jsonify(id=cur.lastrowid, **fields), 201


@app.patch("/api/pins/<int:pid>")
def pin_update(pid):
    fields = clean_pin(body(), True)
    if fields:
        db().execute(f"UPDATE pins SET {', '.join(k + '=?' for k in fields)} WHERE id=?", (*fields.values(), pid))
    return jsonify(ok=True)


@app.delete("/api/pins/<int:pid>")
def pin_delete(pid):
    db().execute("DELETE FROM pins WHERE id=?", (pid,))
    return jsonify(ok=True)


@app.post("/api/pins/order")
def pin_order():
    data = body()
    for i, pid in enumerate(data.get("ids", [])):
        db().execute("UPDATE pins SET position=? WHERE id=? AND workspace_id=?", (i, pid, data.get("workspace_id")))
    return jsonify(ok=True)


# ---------- settings and data location ----------
@app.put("/api/settings")
def settings_update():
    data = body()
    for key, value in data.items():
        if key not in DEFAULT_SETTINGS:
            continue
        if key == "theme" and not isinstance(value, str):
            raise ApiError("Invalid theme")
        if key == "week_start" and value not in (0, 6):
            raise ApiError("week_start must be 0 (Monday) or 6 (Sunday)")
        if key == "chart_range" and value not in RANGES:
            raise ApiError("Invalid range")
        db().execute("INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                     (key, json.dumps(value)))
    return jsonify(get_settings())


@app.post("/api/location")
def location_update():
    data = body()
    try:
        info = store.set_location(str(data.get("path", "")), bool(data.get("copy")))
    except store.LocationError as e:
        raise ApiError(str(e))
    return jsonify(info)


@app.get("/<path:path>")
def static_files(path):
    return send_from_directory(FRONTEND, path)


def main():
    store.init_location()
    if store.location_info()["error"]:
        logging.warning("Data location problem: %s", store.location_info()["error"])
    logging.info("TodoSchedule %s using database %s", VERSION, store.location_info()["db_path"])
    try:
        from waitress import serve
        serve(app, host=HOST, port=PORT, threads=8)
    except ImportError:
        app.run(host=HOST, port=PORT)


if __name__ == "__main__":
    main()
