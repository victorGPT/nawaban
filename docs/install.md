# Installation

## One-command install (macOS)
Requires `git`, `bun`, `go`, `node >= 22.18`, `pnpm`, and `claude`:

```sh
git clone https://github.com/victorGPT/nawaban ~/.nawaban/plugin && ~/.nawaban/plugin/install.sh
```

`install.sh` installs dependencies, builds `web/`, compiles `dist/nawaban-core` (Bun) and `dist/nawaban` (Go), links `~/.local/bin/nawaban` and `vb`, installs the Claude Code plugin `nawaban@nawaban` and Herdr panel, configures Codex sandbox if present, and starts the single persistent launchd agent `com.nawaban.board` (`bun board/src/cli.ts serve` on `127.0.0.1:4100` + Unix socket).

- Update: `git -C ~/.nawaban/plugin pull --ff-only && ~/.nawaban/plugin/install.sh`
- Logs & restart: `~/.nawaban/board/serve.log`, `launchctl kickstart -k gui/$(id -u)/com.nawaban.board`
- Side-by-side trial: override `NAWABAN_BOARD_DIR`, `NAWABAN_BOARD_PORT`, `NAWABAN_LAUNCHD_LABEL`, `NAWABAN_BIN_DIR`.

## Plugin install
- **Claude Code**: `claude plugin marketplace add <path|victorGPT/nawaban> && claude plugin install nawaban@nawaban` ([release](release.md)).
- **Codex**: register local marketplace in `~/.codex/config.toml`, run `codex plugin add nawaban@nawaban`, trust hooks in `/hooks`, and enable sandbox access:
  ```toml
  [sandbox_workspace_write]
  network_access = true
  writable_roots = ["/Users/<you>/.config/board"]
  ```
- **Antigravity**: `agy plugin install <path>`, and allow `nawaban` in `~/.gemini/antigravity-cli/settings.json`.

## Herdr panel
`sh ~/.nawaban/plugin/herdr/install-mod.sh` copies `herdr/mods/nawaban-board` to `~/.config/herdr-app/mods/`. Bind `"cmd-shift-j": "mod.open:nawaban-board"` in `~/.config/herdr-app/keys.json`.

## Tailscale remote web UI
Run `tailscale serve --bg 4100`, write the bare hostname into `~/.nawaban/board/tailnet`, restart `com.nawaban.board`, and open `nawaban web --tailnet`.
