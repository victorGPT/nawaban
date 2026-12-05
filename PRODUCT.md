# Product

<!-- impeccable:product-schema 1 -->

## Platform & Positioning
Herdr app side panel (`herdr/mods/nawaban-board`, gpui-kit JS, default 420px, range 360–720px, toggle `cmd-shift-j`).
Agents write business facts to `@vercel/board`; Herdr Core (`hc`) owns live terminal state; the panel joins both so the decision-maker sees in seconds what needs them and acts in place.

## Users & Core Flow
- **Decision-maker**: scans pending decisions/waits, answers or picks options in place (auto-wakes the repo's orchestrator via `hc send`), checks OKRs and task flow, captures ideas.
- **Orchestrator & Workers**: operate via `vb` / `nawaban` CLI; never read the panel.

## Operating Context & Principles
- Follows the focused Herdr space's project; reads via `nawaban json projects|db|board|okr` (~3ms over Unix socket).
- Four tabs: `待决` (cards + waits), `OKR`, `任务` (`停滞`/`进行中`/`待办`/`已完成`), `收件箱` (capture).
- Keyboard: `↑`/`↓` select, `←`/`→` or `1–4` switch tabs, `Enter` open/go, `Esc` clear.
- Principles: needed-or-not first; show where not everything; quiet when normal; no redundant concepts outside the board.
- Brand: avoid cream ground, decorative monospace, pill buttons, purposeless gradients, numbered `01/02/03` labels.
