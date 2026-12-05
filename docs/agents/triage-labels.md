# Triage Labels

| Label | Meaning |
| --- | --- |
| `needs-info` | Waiting on the decision-maker to answer or act |
| `ready-for-agent` | Fully specified, ready for a worker |
| `ready-for-human` | Requires human implementation |

Apply via `vb reply <id> -- "triage: <label>"`. The latest `triage:` note wins; an open task with no `triage:` note and all blockers closed counts as `ready-for-agent`.
`needs-info` also requires `vb tasks block <id> '<question>' --kind needs_input --as <profile>` (see [`skills/nawaban/events.md`](../../skills/nawaban/events.md)); switching back to `ready-for-agent` requires `vb tasks assign <id> <profile>` then `vb tasks unblock <id>`.
