# 事件格式

事件即票上的回复（正文写 `-` 读 stdin）。持票写入统一加 `--as <身份>`。

```sh
vb reply <id> --as <身份> -- "已完成：<内容> / 下一步：<内容> / 卡点：<内容或无>"
vb reply <id> --as <身份> '{"question":"<问题与事实>","verdict":"<结论与理由>","rejected":["<方案与理由>"],"by":"agent"}' --schema nawaban-decision@1
vb reply <id> --as <身份> '{"kind":"pr","ref":"<url>"}' --schema nawaban-link@1
```

- `note`：进展同步或分诊标签 `triage: <标签>`。
- `decision`：决策者选的写 `"by":"user"`；代定且动到 KR 加 `"kr":"<O / KR>"`。
- `link`：`kind` 为 `pr` / `commit` / `artifact` / `adr`。
- `ask`：`vb tasks block <id> "<一个决定>" --kind awaiting_approval --as <身份>`，再回 `--schema nawaban-ask@1`（字段同 [ask](../orchestrator/SKILL.md#ask只有决策者能定)，无 `ticket`）。
- `wait`：`vb tasks block <id> "<一行问题>" --kind needs_input --as <身份>`，再 `vb reply <id> --as <身份> -- "等你：<一行问题>"`。
- `resolve`：`vb reply <id> '{"words":"<结论>"}' --schema nawaban-resolve@1`；`wait` 的票先 `vb tasks assign <id> <原持票身份>`，最后 `vb tasks unblock <id>`。

## 作废
`vb tasks cancel <id> <原因>` 后，查 `vb tasks <项目> --state waiting` 中依赖 `#<id>` 的下游票，逐张 `vb tasks needs <下游 id> <其余依赖或 --none>` 放行。

## 推到 GitHub 的仓库
`github-sync.json` 的 `push` 仓库额外多三步：
- 认领/交还后补 `vb reply <id> --label github-push=claim|release -- "<身份>"`。
- 事件回复加 `--label github-push=<note|decision|link|ask|resolve>`（`wait` 不加）。
- 关票/作废/重开后 `vb label <根> github-state-wanted=completed|not_planned|open`（`<根>` 取 `issue-root` label，无则取 `<id>`）。
