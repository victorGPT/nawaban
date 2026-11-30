# Release and update

## How a GitHub install gets new code

Claude Code updates an installed plugin only when `version` in `.claude-plugin/plugin.json` changes. New commits under the same version are not delivered.

A release for other users is:

1. In the PR that should reach them, raise `version` to the same value in `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json` and `.antigravity-plugin/plugin.json` (patch for fixes, minor for new behaviour).
2. After it merges, users run `claude plugin marketplace update nawaban && claude plugin update nawaban@nawaban`, then start a new session.

A user who needs code merged without a version bump can run `claude plugin uninstall nawaban@nawaban && claude plugin install nawaban@nawaban`.

## Maintainer machine: run from a separate checkout

A `directory` marketplace loads the skill straight from that directory, and the skill points sessions at the CLI there. If it points at the development checkout, a branch switch, an uncommitted edit or a half-finished pull there changes what every open session runs. Point the marketplace at a clone that only follows `main` instead:

```sh
git clone https://github.com/victorGPT/nawaban.git ~/.nawaban/plugin
claude plugin marketplace add ~/.nawaban/plugin   # re-points the existing "nawaban" marketplace in place
```

`marketplace add` with a new path for an existing marketplace name keeps the installed plugin and prints "now points at …"; no remove or reinstall is needed. Sessions started before the switch keep the old path until they are restarted.

| Action | Command |
|---|---|
| Publish after a merge | `nawaban merge` does it; otherwise see `CLAUDE.md` |
| Roll back the last publish | `git -C ~/.nawaban/plugin reset --hard ORIG_HEAD` |
| Go to a specific commit | `git -C ~/.nawaban/plugin reset --hard <sha>` |
| See what is live | `git -C ~/.nawaban/plugin log -1 --oneline` |

The CLI is read on every call, so a publish or rollback reaches open sessions at their next command. Running `ORIG_HEAD` twice undoes the rollback; the next `pull --ff-only` moves forward to `main` again. Publish and rollback were rehearsed on a copy of the clone: `reset --hard HEAD~2` → `pull --ff-only` reached `8a32a62` → `reset --hard ORIG_HEAD` returned to `6aff36e`.

The skill loads from the same directory. The `nawaban` CLI used in shells is whatever path you call; calling the development checkout's `board/src/cli.ts` runs development code against the same board.
