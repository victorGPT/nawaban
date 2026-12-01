# nawaban runs on Codex and Antigravity through the same CLI and skill, a hook adapter per agent, and dispatch that names the agent

Status: accepted (11-24, NAWABAN-AGENTS-01). The decision-maker chose to support Codex and Gemini, Gemini meaning Google Antigravity (NAWABAN-AGENTS, 11-24). Claude Code stays the default, and the board's data format does not change.

nawaban has three parts, and each lands differently on each agent:

- **记账** is the board CLI plus the `nawaban` skill. It runs on any agent that can run a shell command and read a SKILL.md.
- **编排者** is the declaration, the pending line, and the web answers read back. It rests on hooks.
- **派活** is `nawaban dispatch`, which starts `claude`, `codex` or `agy`.

We keep one plugin tree, one CLI and one skill for all three agents. The identity rule changes so that each agent's own session variable comes first. Codex reuses `hooks/hooks.json` as written. Antigravity gets a small adapter that translates its hook JSON to the shape our scripts already read. `dispatch` takes `--agent claude|codex|agy`. On an agent without the hook a part needs, the orchestrator runs `nawaban page` at the start of every turn instead, as its rules say.

"Gemini" here means the Antigravity CLI `agy`, not Gemini CLI. Free and Google AI Pro/Ultra users moved to Antigravity CLI on 2026-06-18, and Gemini CLI now serves only Code Assist enterprise customers [A1][A2].

Labels used below: **docs** is the vendor's documentation, **here** was run on this machine on 11-24, **inferred** is our reading, and **untested** means nobody ran it.

## What each agent offers, as found on 11-24

Versions: Claude Code is what this plugin already targets. Codex is `codex-cli 0.171.0` (release `rust-v0.171.0`, 2026-11-20) [C0]. Antigravity is App `v2.34.0` and CLI `v1.5.12`, the newest entries on its changelog on 11-24 [A3]. Antigravity was not installed when this was first written. CLI `1.5.15` was installed and signed in here later on 11-24 (NAWABAN-AGENTS-06), and every Antigravity line marked here was run with it; the rest are docs.

| What nawaban uses in Claude Code | Codex 0.171.0 | Antigravity App 2.34.0 / CLI 1.5.12 |
| --- | --- | --- |
| Plugin: `.claude-plugin/plugin.json`, `marketplace.json` | Manifest `plugin.json` at the root, with `.codex-plugin/plugin.json` kept for older packages. Marketplace `.agents/plugins/marketplace.json`, or `.claude-plugin/marketplace.json` for compatibility. `codex plugin marketplace add` then `codex plugin add` (docs [C1]; here: `nawaban@nawaban` is installed from a local marketplace). | Manifest `plugin.json` or `.antigravity-plugin/plugin.json`. Components are `skills/`, `agents/`, `rules/`, a root `hooks.json` and `mcp_config.json` (docs [A4][A5]; here: `agy plugin validate` reads this repository's `.antigravity-plugin/plugin.json`, finds its two skills, and warns that `hooks/hooks.json` is never loaded). `agy plugin install` takes a directory or `plugin@marketplace`; a GitHub URL is what `validate` takes (here: `--help`). Installing copies the directory into `~/.gemini/config/plugins/<name>`, replacing an earlier copy, and turns pnpm's symlinks into plain directories (here). `agy plugin import claude` exists (here: `--help`). |
| Skills: `skills/*/SKILL.md` | `.agents/skills` from cwd up to the repository root, `~/.agents/skills`, and a plugin's `skills/`. The model picks one by its description, or the user names it with `$skill` (docs [C2]). | Agent Skills standard. Workspace `.agents/skills/`, global `~/.gemini/config/skills/`. In the CLI each skill is a `/<skill>` command, and a plugin's skill is `<plugin>:<skill>` (docs [A6][A7]; here: `agy -p "/nawaban:nawaban …"` answered from the skill). |
| Slash command `/nawaban:orchestrator` (a skill with `disable-model-invocation`) | Custom prompts are deprecated in favour of skills. A plugin's `commands/` is migrated into skills (docs [C3]; source [C4]). | Workflows are deprecated in favour of skills (docs [A7]). `/nawaban:orchestrator` resolves to the skill in `agy -p` (here). |
| `AGENTS.md` / `CLAUDE.md` | `AGENTS.md`, global then root to cwd, 32 KiB cap (docs [C5]). | `AGENTS.md` or `GEMINI.md` in each directory up to the root, `.agents/rules/*.md`, and global `~/.gemini/AGENTS.md` (docs [A8]; here: a workspace `AGENTS.md` and `~/.gemini/AGENTS.md` both reached the model). |
| Hook input `session_id` on stdin | Same field, plus `turn_id` and `cwd` (docs [C6]; here). | `conversationId`, with `cwd`, `hookEventName`, `lastUserInput`, `transcriptPath` and `workspacePaths`, on every event (docs [A9]; here). |
| SessionStart, UserPromptSubmit: stdout or `additionalContext` reaches the model | Same events, same effect (docs [C6]; here: SessionStart `additionalContext` reached the model). | `SessionStart`, and `PreInvocation` carrying `lastUserInput`. Both answer with `injectSteps` (docs [A9]). Here (NAWABAN-AGENTS-07): both fire, SessionStart carries `lastUserInput` too, and a `systemMessage` step from either reached the model. `PreInvocation` fires before every model call of a turn, and `invocationNum` is 0 at the first call of each prompt. `lastUserInput` is the prompt as typed, `/nawaban:orchestrator` included. SessionStart does not fire when `agy --conversation <id>` resumes a conversation. |
| PreToolUse on `Bash`, deny | `Bash` matcher, `permissionDecision: "deny"` or exit 2 (docs [C6]; here: a PreToolUse hook blocked `echo forbidden-xyz`). | Matcher `run_command`, the command in `toolCall.args.CommandLine` (here). `{"decision": "allow"}` lets the call run. `{}` denies it (`tool call denied by pre-tool hook`), and so does a non-zero exit (`JSON hook … failing (exit status 1)`) (here). This corrects docs [A9][A4], which say a non-zero exit lets the call through. |
| PostToolUse | Yes (docs [C6]). | Yes, output `{}` only (docs [A9]; here: it fires with `toolCall` and `error`). |
| Stop: block with a reason, and a line shown to the person | `decision: "block"` continues with the reason, and the next call has `stop_hook_active`. `systemMessage` is shown as a warning (docs [C6]; here: block; here (NAWABAN-AGENTS-04): `systemMessage` shows under the reply as `↳ Hook · …`). | `decision: "continue"` puts `reason` before the model. No documented line for the person on Stop (docs [A9]). Here (NAWABAN-AGENTS-07): Stop fires with `terminationReason` (`NO_TOOL_CALL`, where the docs say `model_stop`), `executionNum`, `fullyIdle` and `continuationActive`. `continue` puts the reason in as a system message and the model answers it; `{}` lets the turn stop. `continuationActive` stayed `false` on every Stop, after a `continue` too, which corrects docs [A9]. `executionNum` counts the continues within the turn and is 0 again at the next prompt, so it is what tells a hook it has already sent the turn back. A probe answering `continue` every time was let stop after 10 continues. Stop carries no reply text. The last `PLANNER_RESPONSE` step in the transcript holds it, and it is already written when Stop fires. |
| Hooks in a plugin | `hooks/hooks.json`, with `CLAUDE_PLUGIN_ROOT` given for compatibility. Each hook must be trusted by hash in `/hooks`, again after any change (docs [C1][C6]). Here: `~/.codex/config.toml` has trust entries `nawaban@nawaban:hooks/hooks.json:pre_tool_use…`, `:session_start…` and `:stop…`, so Codex reads this plugin's hooks file. Here (NAWABAN-AGENTS-04): once trusted they run, with `onFailure` in the file. | Root `hooks.json` in Antigravity's own shape, `{"<plugin>": {"enabled": true, "<Event>": [...]}}`, with PreToolUse and PostToolUse entries under a `matcher` (docs [A4]; here: a probe plugin's root `hooks.json` ran on SessionStart, PreInvocation, PostInvocation, PreToolUse, PostToolUse and Stop). Here (NAWABAN-AGENTS-07): a hook runs as a child of the `agy` process, in the installed plugin's directory, with `PLUGIN_ROOT` naming it, so a relative command works. Its environment carries `ANTIGRAVITY_CONVERSATION_ID`. `transcriptPath` names `transcript_full.jsonl`, where the docs say `transcript.jsonl`. Hooks run outside agy's terminal sandbox: they wrote under the board directory and reached the board. |
| Session id in a shell command's environment (`CLAUDE_CODE_SESSION_ID`) | `CODEX_THREAD_ID`, equal to the hooks' `session_id` (source [C7]; here). | `ANTIGRAVITY_CONVERSATION_ID`, equal to the hooks' `conversationId` and to `conversation_id` from `agy -p --output-format json` (here; not documented [A9]). |
| Start a session with a first prompt (`claude --model m "<brief>"`) | `codex -m m -C dir "<brief>"`. The TUI turns the prompt into the session's first user message, and submits it unless something suppresses that (source [C8]: `create_initial_user_message`, `set_initial_user_message_submit_suppressed`; here (NAWABAN-AGENTS-05): after the trust prompt is answered once, the brief submits on its own). `codex exec` runs headless (docs [C9]). | `agy -i "<brief>"` opens an interactive session and submits that prompt (docs [A10]; here, in a pty: the hooks saw the turn). In a folder it has not trusted, it also asks "Do you trust the contents of this project?", and the turn ran with an empty `cwd` (here). `agy -p` is headless, and `--output-format json` returns `conversation_id` (docs [A11]; here). |
| Running `node <cli>` | Default sandbox `workspace-write`: no network and no writes outside the workspace (here, see below). | Permission rules such as `command(node)` in `permissions.allow` (docs [A12]). Here: the default `toolPermission` is `request-review`. Each command first runs in a terminal sandbox without network, so the board CLI fails with `fetch failed` and the model reruns it with `BypassSandbox`. A headless run denies that rerun unless `command(node)` is in `permissions.allow` in `~/.gemini/antigravity-cli/settings.json`. A command that starts with a variable assignment (`NAWABAN_OWNER=x node …`) is refused as `unallowed_env_var`. |

## Tried on this machine

The acceptance asks for one minimal run where the agent is installed. Codex ran first. Antigravity ran later the same day, once it was installed (runs 4 and 5).

Setup: a temporary board (`NAWABAN_BOARD_DIR=<scratchpad>/board`, `NAWABAN_BOARD_PORT=4199`, with `BOARD_TOKEN` and `BOARD_URL` unset) and two tasks, `AGTEST-01` and `AGTEST-02`. Each run was `codex exec --ephemeral --skip-git-repo-check -s workspace-write -C <scratchpad>/cx "<prompt>"`. The prompt said: read `skills/nawaban/SKILL.md`, claim the task, record a 进展同步 note, and `show` it. Output is trimmed to the commands and results.

**Run 1. `network_access=true`, `CLAUDE_CODE_SESSION_ID` unset: 记账 works, and claim trips the sandbox.**

```text
OpenAI Codex v0.171.0
sandbox: workspace-write [workdir, /tmp, $TMPDIR] (network access enabled)

$ NAWABAN_OWNER=codex-agtest-01 node <cli> claim AGTEST-01
 exited 1:
error: Failed to claim task #2.
  EPERM: operation not permitted, open '~/.config/board/claims/<hash>.json.<pid>.tmp'

$ NAWABAN_OWNER=codex-agtest-01 node <cli> event AGTEST-01 --kind note --body '已完成：codex 最小验证 / 下一步：无 / 卡点：无'
 succeeded: 10

$ node <cli> show AGTEST-01
#2  claimed    AGTEST-01  codex 最小验证
  holder      codex-agtest-01 via <user> · until 2026-11-23T20:08:38.143Z
  latest      <user> · 2026-11-23T19:09:06.781Z  已完成：codex 最小验证 / 下一步：无 / 卡点：无
```

The model set `NAWABAN_OWNER` itself from the skill's identity line. The claim landed on the board, but the CLI exited 1, because the lease file under `~/.config/board/claims/` is outside the sandbox's writable roots. Lease renewal reads that file.

**Run 2. Same, `CLAUDE_CODE_SESSION_ID` inherited from the Claude Code session that started Codex: the Codex session writes as that Claude Code session.**

```text
$ node <cli> show AGTEST-02
#4  claimed    AGTEST-02  codex 身份泄漏
  holder      cc-4889c8a6 via <user> · until 2026-11-23T20:08:42.029Z
```

`cc-4889c8a6` is the Claude Code session that ran `codex exec`. `profile()` (`board/src/tasks.ts:27`) takes `CLAUDE_CODE_SESSION_ID` first, and Codex passes the parent's environment through to its commands. A worker that `hc run` starts gets its environment from Herdr, not from the session that ran `dispatch`. Here (NAWABAN-AGENTS-07): a Herdr terminal's processes descend from `herdr-core`, not from whoever ran `hc run`. `dispatch` therefore passes the board variables and `CODEX_HOME` to the worker itself (`board/src/dispatch.ts`).

**Run 3. Default sandbox, no `network_access`: the CLI cannot reach the board.**

```text
sandbox: workspace-write [workdir, /tmp, $TMPDIR]
$ node <cli> show AGTEST-01
 exited 1:
error: the board didn't answer: fetch failed
```

**Antigravity, CLI 1.5.15 (NAWABAN-AGENTS-06).** Setup: a temporary board as above (port `4196`). `HOME` pointed at a scratch directory with a copy of `~/.gemini` (its plugins, hooks and settings removed) and a link to `~/Library/Keychains`, where the sign-in lives. The plugin was installed there with `agy plugin install <checkout>`, and the workspace was a scratch git repository. Each run was `agy -p "<prompt>" --output-format json`, with the prompt used above. The model's commands come from the run's `transcript.jsonl`, and holders from `show` run outside agy.

Before any run worked, the installed copy failed with `Cannot find package 'zod'`. The checkout's `board/node_modules` has 5 symlinks at depth 2, and the copy had 0. `rm -rf <copy>/board/node_modules && pnpm --dir <copy>/board install --frozen-lockfile` restores them. Without the `rm`, pnpm stops with `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`.

**Run 4. Before the identity change, `CLAUDE_CODE_SESSION_ID` inherited, no allow rule: the agy session writes as the Claude Code session, and a command is denied.**

```text
$ node <cli> show AGTEST-02
#4  claimed    AGTEST-02  agy 最小验证 02
  holder      cc-71f718e3 via <user>
"denied_actions":[{"action":"command","display_name":"Bash"}]
```

`claim` ran outside the sandbox and the following `event` was denied, because the headless run cannot ask. The same run without `CLAUDE_CODE_SESSION_ID` followed the skill's identity line and wrote `NAWABAN_OWNER=agy-77dfc55c node <cli> claim AGTEST-01`, which agy refused as `unallowed_env_var`.

**Run 5. With the identity change, `"permissions": {"allow": ["command(node)"]}` in `~/.gemini/antigravity-cli/settings.json`, no `CLAUDE_CODE_SESSION_ID`: 记账 works.**

```text
conversation_id 0fb198a3-b867-4b1f-aacb-e257a3deafe3
$ node <cli> claim AGTEST-08                                   (sandbox)
error: the board didn't answer: fetch failed
$ node <cli> claim AGTEST-08                                   (BypassSandbox)
#27  yours for 1h  agy 最小验证 08
$ node <cli> event AGTEST-08 --kind note --body '已完成：agy 最小验证 / 下一步：无 / 卡点：无'   (sandbox, then BypassSandbox)
$ node <cli> show AGTEST-08
#27  claimed    AGTEST-08  agy 最小验证 08
  holder      agy-0fb198a3 via <user> · until 2026-11-23T21:21:51.952Z
  latest      <user> · 2026-11-23T20:22:43.083Z  已完成：agy 最小验证 / 下一步：无 / 卡点：无
```

The lease file was written under `$HOME/.config/board/claims/`. Two more runs with `CLAUDE_CODE_SESSION_ID` inherited, one of them with `--sandbox`, gave holders `agy-cbc04baf` and `agy-5c0eb984`, with the same sandbox-then-bypass pattern.

## How each part lands

### 记账

- **Claude Code**: unchanged.
- **Codex**: runs today with two settings. `[sandbox_workspace_write] network_access = true` lets the CLI reach `127.0.0.1` (here, runs 1 and 3). `~/.config/board` must be among `writable_roots` so that claim and renew can write their lease (here, run 1). Identity comes from `CODEX_THREAD_ID` as `cx-<first 8>`, read before `CLAUDE_CODE_SESSION_ID`, which fixes run 2.
- **Antigravity**: runs with the install in `docs/install.md` (here, run 5). The skill loads from the plugin's `skills/`. `command(node)` goes in `permissions.allow`: each CLI call first fails in agy's sandbox for lack of network, and a headless run denies the rerun outside it without that rule. Identity comes from `ANTIGRAVITY_CONVERSATION_ID` as `agy-<first 8>`, read after `CODEX_THREAD_ID` and before `CLAUDE_CODE_SESSION_ID`, which fixes run 4. No hook is needed for it, and a command that sets `NAWABAN_OWNER` inline is refused anyway.
- **Degraded**: anywhere hooks don't run, `NAWABAN_OWNER` set by hand, as `docs/install.md` already says for Codex.

### 编排者

- **Codex**: `hooks/hooks.json` is read as written (`CLAUDE_PLUGIN_ROOT` is provided, `session_id` is on stdin, the event names match). The declaration hook matches the prompt `/nawaban:orchestrator*`. On Codex the owner names the skill as `$orchestrator` (Codex completes it to `$nawaban:orchestrator`; here, NAWABAN-AGENTS-04), so the hook also matches that form. The pending line goes out as `systemMessage` (here, NAWABAN-AGENTS-04: `↳ Hook · 待决 …` under each reply). The owner must trust the hooks in `/hooks` after each plugin update (docs). That is an install step, and a hook left untrusted fails silently into the degraded mode.
- **Antigravity** (NAWABAN-AGENTS-07): the root `hooks.json` hands `SessionStart`, `PreInvocation`, `PreToolUse` (`run_command`), `PostToolUse` and `Stop` to `hooks/agy.mjs`. The adapter reads `hooks/hooks.json` and runs the same scripts with Claude Code's input: `conversationId` as `session_id`, `lastUserInput` as `prompt`, `cwd` (the first of `workspacePaths` when it is empty), `transcriptPath`, `toolCall.args.CommandLine` as `tool_input.command`, the last reply in the transcript as `last_assistant_message`, and `executionNum > 0` as `stop_hook_active`. The UserPromptSubmit scripts run at `PreInvocation` only when `invocationNum` is 0, because injected steps stay in the conversation. Their output and SessionStart's go back as one `injectSteps` system message. A PreToolUse script exiting 2 becomes `decision: "deny"` with its stderr as the reason, and anything else, an adapter failure included, becomes `{"decision": "allow"}`, because `{}` and a non-zero exit both deny the call (here). `node` missing from the hooks' `PATH` would still deny every command. A Stop `block` becomes `decision: "continue"`. The pending line has no place on Stop, so `inbox.sh` runs at the start of each prompt instead, and its line reaches the model, not the person. The skill tells the orchestrator to open its reply with it. `nawaban/cli.py` reads agy's transcript for the ask guard: `USER_INPUT` starts a turn, and `PLANNER_RESPONSE.tool_calls` are its commands. Here, `agy -p` on a temporary board: `/nawaban:orchestrator` wrote `<board dir>/orchestrator/agyws` with the conversation id. The next prompt opened with `待决 2 件：AGY-03 agy 新待决 03｜说「同步」看待决`, and the one after with `待决 2 件（无变化）`. A question asked without an ask came back as `Stop hook blocked termination: 这轮在向决策者要决定，却没记成待决策项…`. The model recorded the ask, asked again, and the second Stop let it end. A turn that ran the recording command before asking was not sent back. `gh issue comment 9 --body '进展：测试'` was denied with `comment-guard.sh`'s reason.
- **Degraded** (no hooks, or untrusted): the `nawaban` skill already tells the orchestrator to run `nawaban index` at start. It gains one line: on an agent without the hooks, run `nawaban page --project <p>` and `nawaban inbox` before each reply. The ask guard has no fallback; the rule "record the ask, then ask" is all that holds it.

### 中途进展（NAWABAN-LIVE-PROGRESS）

- A worker does nothing for its progress. `hooks/progress.sh` runs in its session on PostToolUse, not Stop: a dispatched worker often runs its whole brief as one turn, so Stop would fire once, at the end. All three agents have PostToolUse (the table above), and Antigravity reaches it through `hooks/agy.mjs`, so no agent falls back to Stop. The hook writes at most once in five minutes per session, and only to a task that session holds.
- What it writes is a milestone that only moves forward, 开工 → 首次改文件 → 首次提交 → 开 PR → review → 回报, plus when the session last moved. The milestone is the furthest one found in the session's tool calls (Claude Code `tool_use`, Codex `response_item` `*_call`, Antigravity `PLANNER_RESPONSE.tool_calls`; never the prompt, which names `hc send` and `gh pr create` itself) and in the checkout (commits past `origin/main`, `gh pr view`). Both count only what happened after the session's last claim of that task, as the board's feed dates it, so a reused worker's next task starts at 开工. A phase read off each tool call jumped back and forth (edit, read, edit), which is why only milestones are kept; a long stretch of editing then shows only "N 分钟前还在动" and the Herdr state.
- It overwrites `<board dir>/progress/<task id>.json` instead of posting an event, so a long run does not bury real notes. `close` and `claim --release` delete it.
- Codex trusts plugin hooks by hash, so after this change the owner trusts `hooks/hooks.json` again in `/hooks`.

### 派活

- `board/src/dispatch.ts` starts `hc run … claude --model <m> <brief>`, and the brief opens with `/pstack:poteto-mode`, then the line `Read <installed pstack>/skills/poteto-mode/worker.md before anything else.` when that file is found. Both are Claude Code's. `--agent` picks a row from one table: `claude` → `claude --model m <brief>`, `codex` → `codex -m m <brief>`, `agy` → `agy -i <brief>` (plus `--model` if given). The `/pstack:poteto-mode` prefix belongs to the `claude` row, and `--model` has no default for the other rows. Herdr still runs the terminal and carries the reports (`hc send`), so the report protocol does not change.
- Here (NAWABAN-AGENTS-05): in a repository Codex has not trusted, `codex "<brief>"` stops at the trust prompt first, and trusting applies to the repository root. After that one answer the brief submits on its own, and later worktrees of the same repository start without the prompt. So the first Codex worker in a repository waits until the owner answers that prompt once. `CODEX_HOME` is passed to the worker with the board variables, so it runs under the dispatcher's Codex config.
- Here (NAWABAN-AGENTS-06): `agy -i "<brief>"` in a folder it has not trusted submits the brief and also shows its trust prompt.
- NAWABAN-WORKER-NAME: the `claude` row starts with `-n "<duty> | <title> <#N | task id>"`, so the session and the Herdr title carry the task from the first second. Codex `0.171` and agy `1.5.15` have no flag that names a session at start (`codex --help`, `agy --help`), so their rows keep Herdr's name only.
- NAWABAN-PEER-AWARE: the duty is the lane, else the scope or title of the ticket the worker started on. When a worker kept with `dispatch --to` picks up that ticket (`claim --ready`), nawaban writes the title again as an OSC 0 to the tty of the terminal's foreground program. Claude Code does not set its title back afterwards (checked for 12 minutes).

### 装

- **Codex**: what `docs/install.md` says today, plus the two sandbox settings and trusting the hooks in `/hooks`. Codex copies the plugin into its cache, so `codex plugin add` again after each pull (docs; here, the cached copy is `0.2.0` while the checkout is `0.3.0`).
- **Antigravity**: `.antigravity-plugin/plugin.json` (06) and a root `hooks.json` (07). `agy plugin install <checkout>` copies the checkout, so after each pull install again and rebuild the copy's `board/node_modules`. Then the `permissions.allow` rule (here; `docs/install.md`).
- `README.md` and `docs/install.md` say the plugin "registers no hooks". That is stale: `hooks/hooks.json` registers SessionStart, UserPromptSubmit, PreToolUse, PostToolUse and Stop hooks.

## Considered Options

- **One plugin tree with per-agent manifests and a hook adapter (chosen)**: the CLI, the skill and the hook scripts stay single, and only the outermost JSON differs per agent.
- **A plugin per agent, generated from one source**: rejected, a build step for three manifests and one adapter.
- **`agy plugin import claude` instead of our own Antigravity manifest**: rejected for now. What it does with `hooks.json` is not documented, and an import is a copy that goes stale on every pull.
- **An MCP server instead of CLI plus skill**: rejected, all three agents run shell commands, and the CLI is already the one writer.
- **Gemini CLI 0.65.0, installed here, as "Gemini"**: rejected, it serves only enterprise Code Assist customers now [A1]. It shares `~/.gemini/GEMINI.md` and skills with Antigravity but not hooks or MCP [A13].
- **Identity from `NAWABAN_OWNER` only on Codex (today)**: rejected, `CLAUDE_CODE_SESSION_ID` wins whenever it leaks in (run 2), and `CODEX_THREAD_ID` is per session at no cost.

## Consequences

- `profile()` reads `CODEX_THREAD_ID`, then `ANTIGRAVITY_CONVERSATION_ID`, then `CLAUDE_CODE_SESSION_ID`. The reverse cases, Claude Code started inside Codex or Antigravity, then write as the Codex or Antigravity session. We take that because the cases seen here (Codex or agy inside Claude Code) are the common ones. Codex inside Antigravity writes as Codex, and agy inside Codex writes as Codex too; neither was seen.
- Antigravity users put `command(node)` in `permissions.allow`, which lets agy run any `node` command outside its sandbox without asking.
- Codex users must turn on network access for `workspace-write` and add `~/.config/board` to `writable_roots`, which widens their sandbox.
- Hook scripts stay in Claude Code's JSON shape. Antigravity pays a translation step, and a hook protocol change there touches only `hooks/agy.mjs`.
- On Antigravity the person sees no pending line below each reply. The orchestrator gets it at the start of each prompt and repeats it, and the web page or the Herdr panel shows it to the person. A resumed conversation gets no SessionStart index.

## Open for the decision-maker

- Support Gemini CLI (enterprise Code Assist) as well? The default is no, per the spec's "Gemini 指 Antigravity".
- Installing and signing in to Antigravity here was the first Antigravity task's precondition. Done on 11-24 (CLI `1.5.15`).

## Suggested tasks

In order. Each is a child of NAWABAN-AGENTS. None is created yet.

1. **NAWABAN-AGENTS-02 身份按 agent 取，Codex 不再冒用 Claude Code 的会话**. Blocked by nothing. Acceptance: `profile()` reads `CODEX_THREAD_ID` (→ `cx-<8>`), then `CLAUDE_CODE_SESSION_ID`, then `NAWABAN_OWNER`. A test covers the order. Run 2 above, repeated on a temporary board, shows a `cx-` holder. `GLOSSARY.md` **Session** and the skill's identity line say so.
2. **NAWABAN-AGENTS-03 Codex 默认装法下记账跑通**. Blocked by nothing. Acceptance: `install.sh` and `docs/install.md` set `network_access` and `writable_roots` for Codex, and fix "registers no hooks" in `README.md` and `docs/install.md`. Runs 1 and 3 repeated on a temporary board give claim exit 0, the lease file written, and the note recorded.
3. **NAWABAN-AGENTS-04 Codex 上的编排者**. Blocked by 02 and 03. Acceptance: in an interactive Codex session with the plugin's hooks trusted, naming the orchestrator skill records `<board dir>/orchestrator/<project>`. A pending ask shows the pending line after a reply. A reply asking for a decision with no ask recorded is sent back. Any part that cannot work is written into the `nawaban` skill as the degraded rule.
4. **NAWABAN-AGENTS-05 dispatch --agent claude|codex|agy**. Blocked by 02. Acceptance: one argv table in `dispatch.ts`, a test per row, `claude` unchanged by default. A real `dispatch <key> --agent codex` on a temporary board starts a Codex worker in Herdr whose brief is submitted and whose claim shows a `cx-` holder.
5. **NAWABAN-AGENTS-06 Antigravity 安装与记账**. Blocked by 02, and by the decision-maker installing and signing in to `agy`. Acceptance: `.antigravity-plugin/plugin.json`, `agy plugin install` of the checkout, and the minimal run above repeated with `agy -p`, with output on the task. Every Antigravity "untested" line in this ADR becomes "here" or is corrected.
6. **NAWABAN-AGENTS-07 Antigravity 上的编排者（hook 适配）**. Blocked by 04 and 06. Acceptance: `hooks/agy.mjs` and the root `hooks.json`, with tests that feed recorded Antigravity hook inputs and check the mapped outputs. The same three checks as 04, run in `agy`.

## Sources

Read 11-24. Vendor docs pages carry no version, so each is pinned to the product version current that day.

- [C0] Codex release `rust-v0.171.0`, 2026-11-20: https://github.com/openai/codex/releases/tag/rust-v0.171.0
- [C1] Codex, build plugins: https://developers.openai.com/codex/plugins/build
- [C2] Codex, skills: https://learn.chatgpt.com/docs/build-skills
- [C3] Codex, custom prompts: https://learn.chatgpt.com/docs/custom-prompts
- [C4] Codex source, `commands/` to skills: https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/core-plugins/src/command_migration/plugin.rs
- [C5] Codex, AGENTS.md: https://learn.chatgpt.com/docs/agent-configuration/agents-md
- [C6] Codex, hooks: https://learn.chatgpt.com/docs/hooks
- [C7] Codex source, shell environment: https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/protocol/src/shell_environment.rs
- [C8] Codex source, initial prompt: https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/tui/src/app/startup.rs
- [C9] Codex, CLI commands: https://learn.chatgpt.com/docs/developer-commands?surface=cli
- [A1] Gemini CLI README: https://github.com/google-gemini/gemini-cli
- [A2] Google for Developers blog, transitioning Gemini CLI to Antigravity CLI: https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/
- [A3] Antigravity changelog (App v2.34.0, CLI v1.5.12): https://antigravity.google/docs/changelog
- [A4] Antigravity, build plugins: https://antigravity.google/docs/build-plugins
- [A5] Antigravity, plugins: https://antigravity.google/docs/plugins
- [A6] Antigravity, skills: https://antigravity.google/docs/skills
- [A7] Antigravity, workflows to skills: https://antigravity.google/docs/migration/workflows-to-skills
- [A8] Antigravity, rules: https://antigravity.google/docs/rules
- [A9] Antigravity, hooks: https://antigravity.google/docs/hooks
- [A10] Antigravity, getting started (CLI): https://antigravity.google/docs/getting-started?tab=cli
- [A11] Antigravity, headless CLI: https://antigravity.google/docs/cli/headless
- [A12] Antigravity, permissions: https://antigravity.google/docs/permissions
- [A13] Antigravity, migrating from Gemini CLI: https://antigravity.google/docs/cli/gcli-migration
