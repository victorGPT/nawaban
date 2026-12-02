# 事件格式

事件是票上的回复。正文写 `-` 读 stdin。

```
vb reply <id> "已完成：<做完什么> / 下一步：<下一步> / 卡点：<卡在哪，或 无>"
vb reply <id> '{"question":"<问题和它取决于的事实>","verdict":"<选了什么，为什么>","rejected":["<方案>，<为什么不选>"],"by":"agent"}' --schema nawaban-decision@1
vb reply <id> '{"kind":"pr","ref":"<url>"}' --schema nawaban-link@1
```

- `note` 是进展同步，每个停手点记一条。分诊标签也是 note：`triage: <标签>`。
- `decision` 是决策记录。人选的写 `"by":"user"`；替决策者定、又动到 KR 的加 `"kr":"<O / KR>"`。
- 链接的 `kind`：`pr`、`commit`、`artifact`、`adr`。
- `ask`：`vb tasks block <id> "<一个决定>" --kind awaiting_approval`，再回复卡 `--schema nawaban-ask@1`，字段同 [ask](../orchestrator/SKILL.md#ask只有决策者能定) 的卡，不带 `ticket`。
- `wait`：`vb tasks block <id> "<一行问题>" --kind needs_input`，再 `vb reply <id> "等你：<一行问题>"`。
- `resolve`：`vb reply <id> '{"words":"<结论>"}' --schema nawaban-resolve@1`，再 `vb tasks unblock <id>`；`wait` 的票再 `vb tasks assign <id> <挂起它的身份>`。
