# Daily Sync

On native Linux with a systemd user manager, Python 3, bubblewrap (`bwrap` with user namespaces), tmux, `flock`, and Pi 1.7, preview and then link the files from the dotfiles checkout:

```sh
./setup.sh --link-daily-sync --dry-run
./setup.sh --link-daily-sync
```

Pass your normal `--machine` and `--profile` flags if applicable. For existing installs, inspect the dry-run conflicts first; the normal `--replace` flow backs up existing files. The links retain the installed runtime path `~/projects/sync-mvp` so an existing controller can keep its working directory and saved session. The launcher expects Pi at `~/.pi/agent/bin/pi`.

Run `/reload` in an already-open Pi session to pick up both aliases (an older dedicated controller started with `--no-tools` needs to be relaunched). `/sync` and `/daily-sync` start the same plain-chat standup using your selected model. Ask follow-up questions, say “next item,” or say “record this decision: …”. Say “end sync” to return to normal chat. Each run starts with fresh conversation context and a capped local agenda; the first item comes from reported owner actions, then recent voice handoffs, Sync assignment evidence and project notes. No calendars or remote-host data are fetched by the command.

Explicitly requested review notes are saved locally and readable in `/sync decisions`. Reviewing or recording never dispatches work. Dispatch remains a separate explicit `/sync dispatch` command. `/sync inbox` and `/sync status` remain model-free. Manual standup model usage is logged separately in `~/.local/state/sync-mvp/standup-usage.jsonl`; the ≤5% coordination budget is not yet verified.

## Voice handoffs

Ask “list voice handoffs” or “read handoff ID …” during standup. The existing `sync_item` tool has two read-only actions: `handoffs` (20 rows/page) and `handoff` (`handoff_id`, 10,000 characters/page). Repeat with `offset=next_offset` until null. Check `version` between pages and restart on change. The independent list has no agenda or age cutoff. Legacy timestamped `##` notes are candidates, not confirmed outstanding work. Use `- YYYY-MM-DD HH:MM ## Daily Sync handoff (ID: UNIQUE-ID)` plus body. Duplicate IDs block detail. Receipts are not directives.

The parser `voice.py` lives beside the resolved `core.py` in the checkout. It runs without network, home, credentials or state, with the vault mounted read-only. Only direct inline links like `[evidence](../nodlac_notes/example.md)` under nodlac_notes, firecrest or yerba-magic are expanded. No recursion, symlinks, hardlinks or arbitrary path parameters. Max 4 MB inbox, 12 links per item, 128 unique readable sources, 512 KB/source. Missing sandbox or inbox reports unavailable; no unsandboxed fallback. This isolates the parser, not Pi or the workers.

The watchdog records machine pickup (not human review) and queues source versions in private local `voice-queue.json`. No automated posting to the vault or worker dispatch. Use `python3 core.py handoffs` and `python3 core.py handoff '{"id":"EXAMPLE"}'` locally. After independent verification, the operator can close one version via `python3 core.py voice_complete '{"id":"EXAMPLE","version":"CURRENT_DIGEST","evidence":"verified outcome"}'`. Completion is stored separately in SQLite, not exposed as a model action; changed versions reappear. This is not a trusted authorization boundary against other processes with the same UID.

## Activate the watchdog separately

Setup links files only. Before enabling, confirm that the machine has the intended live notes vault. The default is `~/notes` (Behemoth). On a host with a different canonical path, set `SYNC_VAULT` to that absolute path in the Pi launch environment and in the watchdog's systemd user service environment. The timer neither discovers nor migrates vaults.

```sh
systemctl --user daemon-reload
systemctl --user enable --now "$PWD/tools/daily-sync/sync-watchdog.timer"
systemctl --user list-timers sync-watchdog.timer
tmux attach -t sync
```

The 15-minute timer keeps the controller alive and refreshes the status snapshot. It also reconciles voice handoffs even if the tmux controller needs attention. It does not invoke a model, pull calendars or execute requests in the inbox. No vault contents, SQLite state, transcripts, worker history, or credentials belong in this checkout. Existing state stays in `~/.local/state/sync-mvp/`.

To stop the watchdog, run `systemctl --user disable --now sync-watchdog.timer`. That does not stop the existing Pi session or delete its history.
