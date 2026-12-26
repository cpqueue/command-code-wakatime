# command-code-wakatime

WakaTime plugin for **Command Code CLI** (`command-code-cli/<version>`) and **Command Code Desktop** (`command-code-desktop/<version>`). Ships as a **Command Code Mod** (recommended) and an alternative **Hooks** companion sharing the same core (`lib/`).

## Features

- Tracks both Command Code CLI and Desktop surfaces with automatic version detection (`command-code-cli/<version>` and `command-code-desktop/<version>`).
- Reads live model and effort values and formats WakaTime model tokens (`<model>/<version>[-<effort>]`).
- Measures exact disk-based AI line changes across writes, overwrites, `replace_all`, and multi-edits (with payload fallbacks).
- Serializes `wakatime-cli` heartbeats through a non-blocking queue to prevent rate-limit/backoff contention during parallel tool calls.
- Adds the `/wakatime` slash command to inspect active model, heartbeat count, net AI lines, last file, and log path.
- Downloads and updates `wakatime-cli` automatically when needed.

## Requirements

- Node.js 22+
- A WakaTime API key configured in `~/.wakatime.cfg`

> **Important:** Enable **either** the Mod **or** the Hooks companion — never both, or every edit will be sent twice.

## Install: Mod (recommended)

The Mod runs in-process (works in interactive TUI, headless `-p`, `--rpc`, and `cmd acp`), reads the live model/effort, tracks exact before/after line counts, and adds `/wakatime`.

**macOS / Linux:**

```sh
cmd mods add -g command-code-wakatime
```

**Windows (PowerShell):**

```powershell
cmdc mods add -g command-code-wakatime
```

You can also install directly from GitHub or pin a specific version:

```sh
cmd mods add -g cpqueue/command-code-wakatime
cmd mods add -g cpqueue/command-code-wakatime@v0.1.0
cmd mods add -g command-code-wakatime@0.1.0
```

Verify registration and inspect permissions (`cmdc` on Windows):

```sh
cmd mods list
cmd mods inspect ~/.commandcode/mods/.registry/npm/command-code-wakatime
```

Inside a session, run `/wakatime` to view the active model token, heartbeats sent, net AI lines, and log path.

## Alternative: Hooks

If you prefer shell hooks instead of the Mod, merge [hooks/settings.snippet.json](hooks/settings.snippet.json) into `~/.commandcode/settings.json` (global) or `.commandcode/settings.json` (per-project) and replace `/path/to/command-code-wakatime` with your local clone path.

- `SessionStart` omits `matcher` (Command Code ignores `SessionStart` hooks that set one).
- `PreToolUse` runs synchronously to capture file line counts before overwrites.

## Verify & troubleshoot

1. Set `debug = true` under `[settings]` in `~/.wakatime.cfg`.
   - If several quick edits are coalesced during testing, also set `heartbeat_rate_limit_seconds = 0`.
2. Read or edit a file in Command Code CLI or Desktop.
3. Inspect `~/.wakatime/command-code.log` for `Session start`, `Edit lines:`, and `Sending heartbeat:` entries.
4. Set `debug = false` afterwards. The Mod logs heartbeat commands and safe runtime metadata (no secrets or prompt text); the optional Hooks companion logs raw hook stdin payloads when `debug = true`.

## Known limits

- Files modified by ordinary shell/terminal commands are not counted.
- Command Code internal files under `~/.commandcode/` (such as plans and session logs) and session scratchpads are skipped.
- Read heartbeats are rate-limited to once per file every 2 minutes and capped to 1 heartbeat per multi-file read batch.

## Test

```sh
npm test
```

You can also run `node --test` directly. Tests stub `wakatime-cli` and send nothing to WakaTime.

## License

BSD-3-Clause
