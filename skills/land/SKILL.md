---
name: land
description: "编排者用。worker 报完成后收尾。收到回报，或票上出现 merge: 已合未收完、merge: 拒合时用。"
---

worker 报完成，或票上出现 `merge:` 行时用。光凭回报不合并。

- **本机看板的票，仓库没有 `scripts/merge.sh`** → worker 自己跑 `nawaban merge <PR>`，它合并、跑 `--check`、更新插件、关票。你只看票上的 `merge:` 行：照它改，再让 worker 重跑同一条。它点名要拉 schema 的，直接做下一条，不用问。
- **合的是 nawaban 仓库** → 照它 `CLAUDE.md` 的 Updating the local plugin 更新插件。
- **别的仓库** → 照它 `docs/agents/review.md` 的合并节合，比如 `scripts/merge.sh <PR>`。合之前亲自看两样：head commit 上检查全过；评审评论合 [nawaban](../nawaban/SKILL.md) 的「PR 开了」。没有合并节就跑 `gh pr merge <PR> --squash --match-head-commit <sha>`，`GH_TOKEN` 照 nawaban 的「GitHub 写操作」。合后记 `pr:` 链接、`close --done`，窗口和 worktree 由 serve 每 5 分钟自动收，没收成的看 `nawaban status` 的「该收没收」，要停 `touch ~/.nawaban/board/retire-off`；要马上收跑 `nawaban retire --yes`；不手敲 `hc kill` 和 `git worktree remove`。
- **登记过 KR 的票关了** → 跑一次 `nawaban okr`，它打印的硬停走 **ask** 交给决策者。

检验：票已关，带一个已合并的 `pr:` 链接。
