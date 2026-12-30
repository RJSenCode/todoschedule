# TodoSchedule

Spreadsheet-style task tracker (Flask + SQLite + vanilla JS), installed with [rjinstaller](https://github.com/RJSenCode/rjinstaller).

## Features
- Excel-like grid (A–H columns, numbered rows): done, task, repeat, time, started, tags, last done, notes
- Daily / weekly / monthly / yearly / once tasks: ticks reset automatically when a new period starts (week start configurable)
- Groups, drag-to-reorder rows, right-click menus, keyboard navigation
- Sticky-note filter pins (tag, repeat, task, group), draggable and editable
- Collapsible chart pane: bar, line, area, stacked, horizontal, pie, doughnut, radar, polar; day/week/month/year ranges
- Day Gantt view: drag (snaps to hours), resize, double-click for exact times
- Workspaces, 9 themes, custom accent, compact mode
- Data folder selectable in Settings (the app remembers it in `location.json`)

## Install
```bash
rjinstaller install todoschedule
```
Then run `todoschedule --help` (start, stop, restart, update, config, logs, ...).

The service user (`todoschedule`) cannot see `/home`; choose a data folder that it can write, e.g. `/mnt/data/todoschedule`.
There is no login: keep `HOST=127.0.0.1` unless the network is trusted.

## Develop locally
```bash
python3 -m venv venv && venv/bin/pip install -r requirements.txt
DATA_DIR=./data DB_PATH=./data/todoschedule.db venv/bin/python backend/app.py   # http://127.0.0.1:8080
```

The GitHub repo needs the topic `rjapp` so rjinstaller can discover it.
