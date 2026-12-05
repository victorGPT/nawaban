# 事件格式

事件是票上的回复。正文写 `-` 读 stdin。持票时写事件都加 `--as <身份>`：`ask`、`wait` 的 `tasks block` 不加会被拒，真跑结论不加 merge 认不出是谁跑的。

```
vb reply <id> --as <身份> -- "已完成：<做完什么> / 下一步：<下一步> / 卡点：<卡在哪，或 无>"
vb reply <id> --as <身份> '{"question":"<问题和它取决于的事实>","verdict":"<选了什么，为什么>","rejected":["<方案>，<为什么不选>"],"by":"agent"}' --schema nawaban-decision@1
vb reply <id> --as <身份> '{"kind":"pr","ref":"<url>"}' --schema nawaban-link@1
```

- `note` 是进展同步，每个停手点记一条。分诊标签也是 note：`triage: <标签>`。
- `decision` 是决策记录。人选的写 `"by":"user"`；替决策者定、又动到 KR 的加 `"kr":"<O / KR>"`。
- 链接的 `kind`：`pr`、`commit`、`artifact`、`adr`。
- `ask`：`vb tasks block <id> "<一个决定>" --kind awaiting_approval --as <身份>`，再回复卡 `--schema nawaban-ask@1`，字段同 [ask](../orchestrator/SKILL.md#ask只有决策者能定) 的卡，不带 `ticket`。
- `wait`：`vb tasks block <id> "<一行问题>" --kind needs_input --as <身份>`，再 `vb reply <id> --as <身份> -- "等你：<一行问题>"`。
- `停滞：<原因> <多久>` 是巡检记的：持票 worker 20 分钟没心跳（进展钩子），或卡在确认弹窗 20 分钟。
- `resolve`：`vb reply <id> '{"words":"<结论>"}' --schema nawaban-resolve@1`；`wait` 的票先 `vb tasks assign <id> <挂起它的身份>`，免得解开时被别人领走；最后 `vb tasks unblock <id>`。

## 作废

`vb tasks cancel <id> <原因>` 之后，等它的票不会自己放行：`vb tasks <项目> --state waiting` 里写着 `needs #<id>` 的，逐张 `vb tasks needs <下游 id> <它其余的依赖>`，没有其余的写 `--none`。

## 推到 GitHub 的仓库

`github-sync.json` 的 `push` 里的仓库：

- 认领或交还之后，另回一条 `vb reply <id> --label github-push=claim -- "<身份>"`（交还写 `release`）。`tasks claim` 本身不收这个标签。
- 事件回复加 `--label github-push=<note|decision|link|ask|resolve>`，`wait` 不加。
- 关票后 `vb label <根> github-state-wanted=completed`，作废写 `not_planned`，误关重开写 `open`。`<根>` 是票的 `issue-root` label，没有这个 label 就是票自己的 `<id>`。
