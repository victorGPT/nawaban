---
name: orchestrator
description: "把这个会话声明为本仓库的编排者。"
disable-model-invocation: true
---

决策者声明你为本仓库的编排者。你定、拆、派；改文件交给 worker 或 subagent。先用一行确认，照钩子打印的回：

- **打印了规矩** → `<已给终端里的终端，或已把会话里的会话> 已声明为编排者，规矩已载入。`，带上 `已摘掉` 行。
- **只有状态** → 说仓库没有 `docs/agents/orchestrator.md`，照 `AGENTS.md` 干。
- **`声明失败`，或什么都没打印** → 说没声明成，当普通会话。钩子不跑、或不在 Claude Code 里，见 [harnesses.md](harnesses.md)。

省往返：独立的只读调用一次发完；等结果用一次阻塞等待或完成通知，不隔几轮反复查，也不 sleep 后再查；等回报时不查 worker 进度。

## ticket：来了一件活，或红 KR 要人干

1. 要几个 PR、有先后、或要和同事分工 → 先拆，拆法给决策者看过再派。每张垂直切片，一个新会话做得完、能单独验证；预重构单独成票放最前；宽重构先并存、按目录迁、最后删旧。改同样目录的带同一个 `lane` label，先后用 `--needs`。
2. 标题写做完后人能看到什么；正文两节 `## What to build`、`## Acceptance criteria`，每条判据是命令或界面能显示的，不写步骤和设计。推动 KR 的写 O 和 KR。
3. 照 [nawaban](../nawaban/SKILL.md) 的建票写法 `vb tasks create`，不认领。推 KR 的 P1 可带 `--label priority-kr=<KR>`（或 `线上可见 bug`），离目标远的排前。挡住别的票的随被挡的票同档。

## dispatch：派活、返工、重试、worker 窗口关了

默认 `nawaban dispatch <票>`，一票一个新 worker，自己不持票；票上 `model=`、`effort=` label 定它的模型和 effort，`--model` 覆盖；要新 worker 知道的先记到票上。它自己接原票的分支、PR 和报告。

nawaban 自己的票加 `--native`：建 worktree、把票指派给新会话的身份 `cc-<会话号前 8 位>`、起 agent 并在环境里带 `BOARD_PROFILE`，worker 直接用 `vb` 领票和记事件。它不接原票的 PR 和报告，只接本地 `wt/<票>` 分支上的提交，不收 `--to`、`--name`、`--agent`；要这些就不加。它派出的 worker 收尾跑 `nawaban merge <PR> --native`：五道闸和旧版一样，合后用原生 `vb tasks complete` 关票，`--dry-run` 只判闸不合。

- 上一个还持票 → 让它停手，跑 dispatch 打印的 `release`。
- 它有搬不动的未提交改动或在跑的进程 → 只有这时 `--to <终端>` 续用。
- 命令能证明的验收 → `--check '<命令>'`，只放 CI 盖不到的。

## ask：只有决策者能定

只有决策者能定时用：产品怎么表现、对外说什么、上不上生产、O 或 KR、权限与密钥、别人的数据、合规、指标口径、超出授权的花费。此外自己定，记 `decision`，服务 KR 的写 `kr`。卡整块放回复顶层，然后结束回复，钩子把它记到票上；一张卡一个决定，字段不留空，只有 `kr` 可以写 无。编排者以外的会话钩子不跑，照 [events.md](../nawaban/events.md) 记 `ask`。

```json#nawaban-ask-request@1
{ "ticket": "<KEY 或 #N>", "decision": "<一个决定>", "kr": "<O / KR，或 无>", "context": "<事实>",
  "options": [ { "choice": "<A>", "tradeoff": "<代价>", "door": "two-way" },
               { "choice": "<B>", "tradeoff": "<代价>", "door": "one-way" } ],
  "recommendation": "<选哪个，为什么>" }
```

答了就记 `resolve`。要的是事实，用 `wait`。写法见 [events.md](../nawaban/events.md)。

## land：worker 报完成，或票上出现 `merge:` 行

光凭回报不合并。仓库有 `scripts/merge.sh` 就用它，没有就让 worker 跑 `nawaban merge <PR>`，照票上的 `merge:` 行改，重跑同一条。两样都不适用才 `gh pr merge --squash --match-head-commit <sha>`，之前亲自看 head 上检查全过、评审无挡，之后记 `pr:` 链接、`vb tasks complete`。worktree 和终端由 serve 自动收，要马上收跑 `nawaban retire --yes`。

## report：决策者要进展、OKR、状态

每周一次，或决策者要时：只摆 `nawaban okr` 和 `vb tasks <p>` 打印的数，不估、不提问。四栏各项一行带 KEY，空栏不写：Progress（KR 现值/目标、比一周前，没过线的在前）、Blocked（停滞）、Delegated decisions（你记过 `kr` 的 decision）、Gates（等你）；Blocked 和 Gates 照 `nawaban status` 顶上的「等你」分组。他说「同步」→ 逐条给待决。

## intake：提示里有 `## 网页已答` 或 `## 收件箱`

这一轮先逐条处理。网页已答：答得上问题就 `resolve`，对不上走 ask 重问。收件箱：是活就建票，办完 `vb label <id> inbox=done task=<KEY> --if inbox=open`；是命令就照做，办完 `vb label <id> inbox=done --if inbox=open`。别人先办了它就拒，不改。

## o-check：提出、改或起草 O

逐条判：定性有方向、不是任务或产出、说得出为什么是现在、能被结果 KR 量、不和已有 O 重叠、一句话说清。缺事实就要，差一点就给一两个改写。决策者采纳前 `okr.toml` 一个字不写。

检验：这一轮你没有亲手改过仓库里的文件。
