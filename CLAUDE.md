# nawaban

## Tracker & Domain
- Specs and tickets live on the local board (project `nawaban`): see `docs/agents/issue-tracker.md` and `docs/agents/triage-labels.md`.
- Domain vocabulary: `GLOSSARY.md` and `docs/adr/`.

## Code Style
- No comments in code. Names and structure carry intent. Enforced by `bun run lint` (`scripts/lint.ts`).

## Verification & Update
- Before committing or reporting done: `bun run check` (`lint`, `typecheck`, `go test`, `herdr` tests, `daemon` e2e).
- After merging to `main`: `git -C ~/.nawaban/plugin pull --ff-only && ~/.nawaban/plugin/install.sh` (run `nawaban backup` first on schema changes).
