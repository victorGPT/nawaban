# Triage Labels

The skills speak in terms of canonical triage roles. This repo uses three, under the same names:

| Label             | Meaning                                       |
| ----------------- | --------------------------------------------- |
| `needs-info`      | Waiting on the user to answer or act          |
| `ready-for-agent` | Fully specified, ready for an AFK agent       |
| `ready-for-human` | Requires human implementation                 |

The nawaban board has no label field. To apply a label, record a note event on the task: `vb reply <id> -- "triage: <label>"` (the command is in `docs/agents/issue-tracker.md`). The latest `triage:` note is the task's current label. A task that is `open`, has no `triage:` note and whose blockers are all `done` or `cancelled` counts as `ready-for-agent`.

A `triage:` note alone does not hold or free the task. `needs-info` is a `wait` ([`skills/nawaban/events.md`](../../skills/nawaban/events.md)) as well: `vb tasks block <id> '<question>' --kind needs_input --as <profile>` before the `triage: needs-info 等你：<question>` note, so no agent claims it meanwhile; the agent asks in the conversation as usual. Switching to `ready-for-agent` while it is held for a person is a `resolve`: the note, then `vb tasks assign <id> <profile that waited>` and `vb tasks unblock <id>`. A task held for a decision (`awaiting_approval`) is not freed by triage; it waits for its `resolve`.
