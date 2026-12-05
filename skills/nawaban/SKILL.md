---
name: nawaban
description: "nawaban 看板就是 issue tracker。发 spec 和票、找可开工的票、做票之前、记进展决策链接、关票时用。"
---

# nawaban

票与事件只存在板上（名词见 `GLOSSARY.md`）。读写票用 `vb`（PATH 无 `vb` 时用 `nawaban board`）；`nawaban` 处理 `dispatch`、`merge`、`okr`、`retire`、`tell`、`osc`、`status` 等板外流程。

票编号 `<id>` 取 `vb tasks --state all --label key=<KEY>` 行首 `#<id>`。`<身份>` 为 agent 前缀加会话号前 8 位：`cc-`/`cx-`/`agy-`（其他会话设 `NAWABAN_OWNER`）。

## 规矩
- 只拿决策者才能定的问人（见 [ask](../orchestrator/SKILL.md#ask只有决策者能定)），其余自己定并记 `decision`。
- 先认领再干活，停手时关票或交还。

## 情况 → 做什么
- **找票** → `vb tasks <项目> --state ready` 看可开工的（自查前置依赖），`vb read <id>` 看全部事件。
- **建票 / 发 spec** → `vb tasks create <项目> - --label key=<KEY> --label priority=P0|P1|P2 --idempotency-key <KEY> < <文件>`（首行标题，空行接正文 `## What to build`、`## Acceptance criteria`）。P1 可带 `--label priority-kr=<KR>`；子票带 `--label parent=<KEY>`、`--label lane=<泳道>`、`--needs <id>`。
- **开工** → `vb tasks claim <id> --as <身份> --lease 1h`（`PostToolUse` 每 30 分钟自动续租），再 `vb label <id> terminal=<hc 终端>`。若报 `task_assigned` 给自己则先 `vb tasks assign <id> --pool` 再领。交还用 `vb tasks release <id> --as <身份>`。
- **状态汇报（OSC 7501）** → 钩子自动经 `/dev/tty` 发 `working`/`done`/`blocked`；显式切换跑 `nawaban osc <working|done|blocked> --msg "<摘要>"`。
- **记事件 / 挂起 / 作废 / GitHub 推送** → 见 [events.md](events.md)（停手记 `note`，选型记 `decision`，开 PR 记 `link`，作废见 [作废](events.md#作废)，同步仓见 [推到 GitHub 的仓库](events.md#推到-github-的仓库)）。
- **合并 PR** → 有 `scripts/merge.sh` 跑它，否则持票 worker 在 worktree 跑 `nawaban merge <PR>`（退出 3 稍后重跑；拒合理由记票上）。非纯 `.md` PR 须带点名 head（≥7 位）的无挡 review 评论；用户可见改动须另一会话真跑记 `真跑：PASS|PASS+NOTES|FAIL <sha>`。未走 merge 合并时，记 `pr:` 链接后 `vb tasks complete <id> --as <身份>`。
- **派活与回报** → `nawaban dispatch <票>`；worker 用 `nawaban tell <票> "<一行>"` 回报，受阻标 `受阻（决定|确认|动手|其他）`。
- **看 KR** → `nawaban okr`（对照 `docs/agents/okr.toml` 与一周前）。
- **GitHub 写操作** → `GH_TOKEN=$(gh auth token --user <账号>) gh …`，账号取 [issue-tracker.md](../../docs/agents/issue-tracker.md) 的 `github-account:`。

检验：你碰过的票，板上都看得到认领、进展、决策和已合并的 `pr:` 链接。
