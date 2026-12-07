# Daily Sync

On native Linux with a systemd user manager, Python 3, tmux, `flock`, and Pi 1.7, preview and then link the files from the dotfiles checkout:

```sh
./setup.sh --link-daily-sync --dry-run
./setup.sh --link-daily-sync
```

Pass your normal `--machine` and `--profile` flags if applicable. For existing installs, inspect the dry-run conflicts first; the normal `--replace` flow backs up existing files. The links retain the installed runtime path `~/projects/sync-mvp` so an existing controller can keep its working directory and saved session. The launcher expects Pi at `~/.pi/agent/bin/pi`.

Run `/reload` in an already-open Pi session to pick up both aliases (an older dedicated controller started with `--no-tools` needs to be relaunched). `/sync` and `/daily-sync` start the same plain-chat standup using your selected model. Ask follow-up questions, say “next item,” or say “record this decision: …”. Say “end sync” to return to normal chat. Each run starts with fresh conversation context and a capped local agenda; the first item comes from reported owner actions, then Sync assignment evidence, recent unverified voice handoffs, and project notes. No calendars or remote-host data are fetched by the command.

Explicitly requested review notes are saved locally and readable in `/sync decisions`. Reviewing or recording never dispatches work. Dispatch remains a separate explicit `/sync dispatch` command. `/sync inbox` and `/sync status` remain model-free. Manual standup model usage is logged separately in `~/.local/state/sync-mvp/standup-usage.jsonl`; the ≤5% coordination budget is not yet verified.

## Activate the watchdog separately

Setup links files only. Before enabling, confirm that the machine has the intended live notes vault. The default is `~/notes` (Behemoth). On a host with a different canonical path, set `SYNC_VAULT` to that absolute path in the Pi launch environment and in the watchdog's systemd user service environment. The timer neither discovers nor migrates vaults.

```sh
systemctl --user daemon-reload
systemctl --user enable --now "$PWD/tools/daily-sync/sync-watchdog.timer"
systemctl --user list-timers sync-watchdog.timer
tmux attach -t sync
```

The 15-minute timer keeps the controller alive and refreshes the status snapshot. It does not invoke a model, pull calendars, or automatically process the voice inbox. No vault contents, SQLite state, transcripts, worker history, or credentials belong in this checkout. Existing state stays in `~/.local/state/sync-mvp/`.

To stop the watchdog, run `systemctl --user disable --now sync-watchdog.timer`. That does not stop the existing Pi session or delete its history.
