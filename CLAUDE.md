## Agent skills

### Issue tracker

Specs and tickets live on the nawaban board (project `nawaban`), used through its CLI only. See `docs/agents/issue-tracker.md`.

### Triage labels

See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root.

## Code style

No comments in code. Names and structure carry the intent: a constant named for what it bounds, a function named for the invariant it keeps, steps ordered so the order reads as the reason.

## Updating the local plugin

When a change has merged into `main`, run `git -C ~/.nawaban/plugin pull --ff-only && pnpm --dir ~/.nawaban/plugin/board install --frozen-lockfile && sh ~/.nawaban/plugin/herdr/install-mod.sh` yourself (the second step installs a dependency the pull brought in, so the CLI keeps loading; the third copies the Herdr panel into `~/.config/herdr-app/mods`). A change that touches the schema or migrates data gets the same, after `nawaban backup` first.
