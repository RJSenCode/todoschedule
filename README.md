# TodoSchedule

Spreadsheet-style task tracker (Flask + SQLite + vanilla JS), installed with [rjinstaller](https://github.com/RJSenCode/rjinstaller).

## Features
- Compact spreadsheet-style grid with resizable columns (drag, double-click to fit); long titles/tags wrap, notes expand on click
- Daily / weekly / monthly / yearly / once tasks: ticks reset automatically when a new period starts (week start configurable)
- Date navigation: view or tick other days, add tasks for future days; daily tasks start undone each day, one-time tasks vanish after the day they're done
- Time entry accepts 45, 1.5h, 2:00, 1h30m
- Free-form groups: drag groups anywhere, drag tasks in and out; slim right-click menus; keyboard navigation
- Sticky-note filter pins (tag, repeat, task, group), draggable and editable
- Collapsible chart pane with a Premiere-style timeline (scroll to zoom, drag to pan, navigator strip) and type dropdown: bar, line, area, stacked, horizontal, pie, doughnut, radar, polar; day/week/month/year ranges
- Day Gantt view (Ctrl+scroll to zoom): drag (snaps to hours), resize, double-click for exact times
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
