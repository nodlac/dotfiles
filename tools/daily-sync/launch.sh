#!/usr/bin/env bash
set -euo pipefail
cd "$HOME/projects/sync-mvp"
umask 077
export SYNC_STATE_DIR="${SYNC_STATE_DIR:-$HOME/.local/state/sync-mvp}"
mkdir -p "$SYNC_STATE_DIR/sessions"
exec 9>"$SYNC_STATE_DIR/controller.lock"
flock -n 9 || { echo 'Sync controller already running'; exit 1; }
# Seed Pi's documented JSONL header: normally it waits for a conversation turn
# before writing a file, but /sync must stay deterministic and still persist.
session_file="$SYNC_STATE_DIR/sessions/controller.jsonl"
python3 - "$session_file" <<'PY'
import datetime, json, os, socket, sys
from pathlib import Path

p = Path(sys.argv[1])
if not p.exists():
    tmp = Path(str(p) + '.tmp')
    header = dict(type='session', version=3, id='sync-' + socket.gethostname(),
                  timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(), cwd=os.getcwd())
    tmp.write_text(json.dumps(header) + '\n')
    tmp.replace(p)
PY
exec "$HOME/.pi/agent/bin/pi" --offline --no-extensions --extension ./sync.ts \
  --no-mcp --no-skills --no-prompt-templates --no-context-files --no-builtin-tools \
  --session-dir "$SYNC_STATE_DIR/sessions" --session "$session_file" --name Sync
