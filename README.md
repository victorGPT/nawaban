# nawaban

Local task tracker and Herdr orchestration layer built on `@vercel/board`.

## Architecture
- **Go forwarder (`cmd/nawaban`) + Bun daemon (`board/src/daemon.ts`)**: ~2ms Unix-socket fast path for `hook`, `status`, `json`, `board`, `osc`, `version`, `backup`; single persistent `serve` process owns SQLite (`~/.nawaban/board/local.db`), HTTP `:4100`, Web UI, SSE, GitHub sync, and `hc events` watcher.
- **Single-process TS hooks (`board/src/hook-engine.ts`)**: unified Claude Code (`hooks/hooks.json`) and Antigravity (`hooks.json`) guards, 30m-throttled lease renewal, `ask-guard`, OSC 7501 status emission, and event-driven worker watchdog.
- **Herdr panel (`herdr/mods/nawaban-board/`)**: native side panel for decisions, OKRs, tasks, and capture.
- **Skills (`skills/`)**: `nawaban` (worker) and `orchestrator` (planner/dispatcher).

![Herdr panel](docs/images/herdr-panel.png)

## Install
macOS (requires `git`, `bun`, `go`, `node >= 22.18`, `pnpm`, `claude`):

```sh
git clone https://github.com/victorGPT/nawaban ~/.nawaban/plugin && ~/.nawaban/plugin/install.sh
```

See [docs/install.md](docs/install.md) for Codex/Antigravity/Herdr setup and [docs/development.md](docs/development.md) for testing and benchmarks.

## License
[MIT](LICENSE)
