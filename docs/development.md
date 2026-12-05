# Development

## Layout
| Path | Contents |
| --- | --- |
| `cmd/nawaban/` | Go dumb Unix-socket forwarder (~2ms startup) |
| `board/` | Bun daemon, single-process TS hooks, OSC 7501, `hc events` watchdog, board CLI & HTTP server |
| `herdr/mods/nawaban-board/` | Herdr native side panel |
| `web/` | Browser UI |
| `skills/` | `nawaban` (worker) and `orchestrator` skills |
| `hooks.json`, `hooks/hooks.json` | Antigravity & Claude Code hook manifests |
| `scripts/` | Zero-comment lint (`lint.ts`) and 200-task benchmark (`bench.ts`) |
| `tests/` | Daemon E2E (`daemon.test.ts`) and Python repository checks |

## Verification
```sh
bun run build
bun run check
bun run bench
pnpm --dir board test
uv run --no-project --python 3.12 --with pytest python -m pytest -q tests
```
