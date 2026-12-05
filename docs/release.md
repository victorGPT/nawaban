# Release and update

## Publishing updates
Claude Code delivers plugin updates only when `version` bumps. Raise `version` to the same value across `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, and `.antigravity-plugin/plugin.json`.
Users then run `claude plugin marketplace update nawaban && claude plugin update nawaban@nawaban` and start a new session.

## Maintainer checkout
Keep the live plugin on a separate `main`-tracking clone (`~/.nawaban/plugin`) so local branch switches never break open sessions:

```sh
git clone https://github.com/victorGPT/nawaban.git ~/.nawaban/plugin
claude plugin marketplace add ~/.nawaban/plugin
```

| Action | Command |
| --- | --- |
| Publish after merge | `git -C ~/.nawaban/plugin pull --ff-only && ~/.nawaban/plugin/install.sh` |
| Roll back | `git -C ~/.nawaban/plugin reset --hard ORIG_HEAD && ~/.nawaban/plugin/install.sh` |
| Inspect live commit | `git -C ~/.nawaban/plugin log -1 --oneline` |
