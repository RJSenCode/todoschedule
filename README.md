# TodoSchedule

Hello-world skeleton (Flask + SQLite + HTML/CSS/JS), installed with [rjinstaller](https://github.com/RJSenCode/rjinstaller).

## Install
```bash
rjinstaller install todoschedule
```
Then run `todoschedule --help` for commands (start, stop, restart, update, config, logs, ...).

## Develop locally
```bash
python3 -m venv venv && venv/bin/pip install -r requirements.txt
venv/bin/python backend/app.py      # http://127.0.0.1:8080
```

The GitHub repo needs the topic `rjapp` (or `webapp` / `linuxapp`) so rjinstaller can discover it.
