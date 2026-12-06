# 事件契约

持票写入统一带 `--as <身份>`（正文 `-` 读 stdin）：

```sh
vb reply <id> --as <身份> -- "<进展或 triage: <标签>>"
vb reply <id> --as <身份> '{"question":"<问题>","verdict":"<结论>","rejected":["<否决方案>"],"by":"agent"}' --schema nawaban-decision@1
vb reply <id> --as <身份> '{"kind":"pr|commit|artifact|adr","ref":"<url>"}' --schema nawaban-link@1
```

- `ask`：`vb tasks block <id> "<决定>" --kind awaiting_approval --as <身份>` + `--schema nawaban-ask@1`（字段同 [ask](../orchestrator/SKILL.md#不可逆红线与-ask)，无 `ticket`）。
- `wait`：只等执行方拿不到的事实、授权或人工动手，不拿可逆方案取舍来问；`vb tasks block <id> "<问题>" --kind needs_input --as <身份>` + `vb reply <id> --as <身份> -- "等你：<问题>"`。
- `resolve`：`vb reply <id> '{"words":"<结论>"}' --schema nawaban-resolve@1`；`wait` 票先 `vb tasks assign <id> <原持票身份>`，再 `vb tasks unblock <id>`。

## 作废
`vb tasks cancel <id> <原因>` 后，对 `vb tasks <项目> --state waiting` 中依赖 `#<id>` 的票跑 `vb tasks needs <下游 id> <其余依赖或 --none>`。

## 推到 GitHub 的仓库
`github-sync.json` 的 `push` 仓库额外补标签：
- 认领/交还：`vb reply <id> --label github-push=claim|release -- "<身份>"`
- 事件：`--label github-push=<note|decision|link|ask|resolve>`（`wait` 不加）
- 关票/作废/重开：`vb label <根> github-state-wanted=completed|not_planned|open`（`<根>` 取 `issue-root`，无则取 `<id>`）
