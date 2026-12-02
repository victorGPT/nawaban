---
name: nawaban
description: "nawaban 看板就是 issue tracker。发 spec 和票、找可开工的票、做票之前、记进展决策链接、关票时用。"
---

# nawaban

做票之前、发 spec 或拆票、记进展决策和链接时用。票的状态只存在板上。名词以 `GLOSSARY.md` 为准。读写票用原生 `vb`，参数看 `vb <命令> --help`；`nawaban` 只留 `dispatch`、`merge`、`okr`、`retire` 等板外的事。PATH 上没有 `vb` 时写 `nawaban board <同样的参数>`。旧动词对哪条 `vb` 见 [issue-tracker.md](../../docs/agents/issue-tracker.md#old-verbs)。

命令要票的编号 `<id>`：`vb tasks --state all --label key=<KEY>` 行首的 `#<id>`。`<身份>` 是 agent 前缀加会话号前 8 位，如 `cc-1a2b3c4d`（Codex `cx-`，Antigravity `agy-`）。

## 规矩

- 只拿决策者才能定的问人，范围见 [ask](../orchestrator/SKILL.md#ask只有决策者能定)。别的自己定。skill 明说交给人的步骤照旧交人。
- 每次在选项间做选择都记一条 `decision`，人答的也记。
- 先认领再干活，停手时关票或交还。

## 情况 → 做什么

- **不知道该干哪张** → `vb tasks <项目>` 看开着的，加 `--state ready` 看可开工的。认领不查依赖，你自己查。`vb read <id>` 看一张票的全部事件。
- **发 spec 或拆票** → `vb tasks create <项目> - --label key=<KEY> --label priority=P0|P1|P2 --idempotency-key <KEY> < <文件>`，文件首行是标题，空一行接正文；P1 加 `--label priority-kr=<KR>`。spec 票的正文就是整份 spec，之后不改。子票加 `--label parent=<KEY>`、`--label lane=<泳道>`、`--needs <id>`，先建被依赖的票。正文两节：`## What to build`、`## Acceptance criteria`。
- **开工** → `vb tasks claim <id> --as <身份> --lease 1h`，再 `vb label <id> terminal=<hc 终端>`。交还 `vb tasks release <id> --as <身份>`。
- **停手、做了选择、开了 PR** → 记 `note`、`decision`、`link` 事件，格式见 [events.md](events.md)。交还前先记 `note`。
- **要人答或要人动手** → 只有决策者能定的记 `ask` 卡，编排者走 [ask](../orchestrator/SKILL.md#ask只有决策者能定)。要事实或要人做事，先在对话里问，再记 `wait`；答了用自己的话记 `resolve`。写法见 [events.md](events.md)。
- **PR 开了** → 仓库 `origin/main` 上有 `scripts/merge.sh` 的，跑 `scripts/merge.sh <PR>`，`nawaban merge` 会拒合，合完照下一条收尾。没有的，持票的 worker 在自己 worktree 跑 `nawaban merge <PR>`，它合并、关票，worker 由巡检收。退出 3 是检查还在跑，过会儿重跑；拒合的理由记在票上，改完重跑。改了 `.md` 以外文件的 PR 要一条点名 head commit（≥7 位）的 `<reviewer> review：无挡…` 或 `<模型>（effort）评审结论：无挡…` 评论，之后再 push 要重审。云端 Codex 的 state 说有没解决的发现时，它每条下面都要有一条 `不挡：<理由>` 回复。nawaban 自己的票，PR 改到用户能看到的（`web/`、`herdr/`、`install.sh`，`.md` 和测试除外），还要没领过、没被派过这张票的另一个会话真跑一遍，由它记 `note`：首行 `真跑：PASS|PASS+NOTES|FAIL <head sha>`，下面 `改前：`、`改后：` 各一行证据。换 head 重跑。
- **没走 merge 的合并** → 记 `pr:` 链接后 `vb tasks complete <id> --as <身份>`，作废是 `vb tasks cancel <id> <原因>`。板上误关的票重开不了，新建一张，在旧票记 `note "重开为 <新票>"`；同步到 GitHub 的仓库（`github-sync.json`）里 issue #N 就是票 `<PROJECT>-<N>`，误关可以 `vb label <id> github-state-wanted=open`。
- **票在推到 GitHub 的仓库里** → 认领、交还和事件回复加 `--label github-push=<claim|release|note|decision|link|ask|resolve>`，认领那条回复写 `<身份>`；关票后加 `vb label <id> github-state-wanted=completed`（作废写 `not_planned`）。不加 GitHub 上看不到。
- **派活** → `nawaban dispatch <票>`。worker 用 `nawaban tell <票> "<一行>"` 回报，送不到就在票上记 `回报未送达：<那行>`。
- **看 KR** → `nawaban okr`，它不跑 eval，并和一周前比。`okr.toml` 的 KR 可写 `min_n`（量法报的 `n=…` 或 `a/b 人` 不到就显示人数不够）和 `version`（量法变了手动加一，读数重新起算）。
- **GitHub 写操作** → `GH_TOKEN=$(gh auth token --user <账号>) gh …`，账号取 `docs/agents/issue-tracker.md` 的 `github-account:`，没有就取 `~/.nawaban/github-accounts.json` 里 origin 拥有者那条。

Codex、Antigravity、Claude Code 以外的会话，写之前把 `NAWABAN_OWNER` 设成固定的名字。

检验：你碰过的票，板上都看得到认领、进展、决策和已合并的 `pr:` 链接。
