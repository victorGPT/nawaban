# Issue tracker: nawaban board

This repo's tickets are on the board that `nawaban serve` keeps at `127.0.0.1:4100` (`~/.nawaban/board/`), project `nawaban`. Read and write tickets with the board's own CLI, `vb`, which `install.sh` puts on PATH next to `nawaban`, already pointed at this board; where it is missing, `nawaban board <same arguments>` runs the same command:

```
vb <command>
```

`nawaban` keeps what happens off the board: `dispatch`, `merge`, `okr`, `retire`, `tell`, `share`, `web`, `serve`, `hook`, `backup`, `json`.

The old board, `/Users/victor/.nawaban/nawaban.db`, is no longer read or written; its open tickets were imported at the switch (NAWABAN-MIGRATE-06). A closed ticket's history from before then is in that file, readable with `sqlite3`.

GitHub writes (pushes, `gh pr create`, comments, merges) in this repository go out as this account; the token comes from this machine's `gh` keyring (`gh auth token --user victorGPT`), never from the repository:

github-account: victorGPT

How to use the board (rules, verbs, events, triage) is in the `nawaban` skill, [`skills/nawaban/SKILL.md`](../../skills/nawaban/SKILL.md).

## Old verbs

These `nawaban` verbs still run for now: each prints the `vb` lines it runs, then runs them. Copy what they print. `<id>` is the ticket's board number, the `#<id>` that `vb tasks --state all --label key=<KEY>` prints; `<profile>` is the agent prefix and the first 8 characters of the session id, such as `cc-1a2b3c4d`. In a repository whose issues are pushed to GitHub (`push` in `github-sync.json`), the extra steps marked *push* are what make the claim, the event or the close show on the issue. `<root>` is the ticket's `issue-root` label when it has one, else its own `<id>`.

| Old verb | `vb` |
| --- | --- |
| `status [--project <p>]` | `vb tasks [<p>] --limit 500` |
| `list [--project <p>] [--parent <KEY>] [--frontier]` | `vb tasks [<p>] --state open\|ready [--label parent=<KEY>] --limit 500` |
| `show <KEY>` | `vb read <id> --limit 500` |
| `create <KEY> --title <t> --priority <P> [body]` | `vb tasks create <p> --label key=<KEY> --label priority=<P> [--label priority-kr=<KR>] [--label parent=<KEY>] [--label lane=<lane>] [--needs <id>]… --idempotency-key <KEY> -- '<t>\n\n<body>'` |
| `create … --inbox <item>` | the same, then `vb label <item> inbox=done task=<KEY> --if inbox=open` |
| `block <KEY> <BY>` | `vb tasks needs <id> <its needs>… <id of BY>` |
| `claim <KEY>` | `vb tasks claim <id> --as <profile> --lease 1h`, `vb label <id> terminal=<hc terminal>`; *push*: `vb reply <id> --label github-push=claim -- '<profile>'` |
| `claim <KEY> --release` | `vb tasks release <id> --as <profile>`, `vb label <id> --unset terminal --unset progress --unset progress.at`; *push*: `vb reply <id> --label github-push=release -- '<profile>'` |
| `close <KEY> --done` | `vb tasks complete <id> --as <profile>` (claim it first if no one holds it), then unset the labels as for release; *push*: `vb label <root> github-state-wanted=completed` |
| `close <KEY> --cancelled` | `vb tasks cancel <id> cancelled`, then for each task waiting on it `vb tasks needs <waiting id> <its other needs>…` (`--none` when it has no other); *push*: `vb label <root> github-state-wanted=not_planned` |
| `close <KEY> --reopen` | *push* only: `vb label <root> github-state-wanted=open` |
| `event <KEY> note <text>` | `vb reply <id> -- '<text>'`, with `--as <profile>` for a `真跑：` verdict so `merge` knows who ran it; *push*: add `--label github-push=note` |
| `event <KEY> decision\|link` | `vb reply <id> '<json>' --schema nawaban-decision@1\|nawaban-link@1`; *push*: `--label github-push=decision\|link` |
| `event <KEY> ask …` | `vb tasks block <id> '<decision>' --kind awaiting_approval --as <profile>` while you hold it, `vb reply <id> '<card json>' --schema nawaban-ask@1` |
| `event <KEY> wait <q>` | `vb tasks block <id> '<q>' --kind needs_input --as <profile>` while you hold it, `vb reply <id> --as <profile> -- '等你：<q>'` |
| `event <KEY> resolve <words>` | `vb reply <id> '{"words":"<words>"}' --schema nawaban-resolve@1`; after a wait, `vb tasks assign <id> <profile that waited>` before the unblock, so no one else claims it in between; then `vb tasks unblock <id>` |

The block shapes are in [`skills/nawaban/events.md`](../../skills/nawaban/events.md).
