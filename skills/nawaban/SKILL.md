---
name: nawaban
description: "nawaban 本地看板 CLI 契约：领票、记事件、合并与关票。"
---

# nawaban

## 原则
- **可逆决策一律自主拍板往前冲**；仅不可逆红线（生产部署、权限密钥、对外承诺、O/KR 变更、他人数据与合规、超授权花费）上升 [ask](../orchestrator/SKILL.md#不可逆红线与-ask)。
- **票上的验收标准就是全部门槛**，达标即收尾，不额外加戏。

## CLI 契约
读写票用 `vb`（无 `vb` 用 `nawaban board`）；`<id>` 取 `vb tasks --state all --label key=<KEY>` 行首 `#<id>`，`<身份>` 为 `cc-`/`cx-`/`agy-` + 会话前 8 位（其他设 `NAWABAN_OWNER`）。

- **查票 / 增量续读**：`vb tasks <项目> --state ready`、`vb read <id>`；长票续读用 `nawaban show <票> --delta`（仅吐游标后的新增事件，省上下文）
- **建票**：`vb tasks create <项目> - --label key=<KEY> --label priority=P0|P1|P2 --idempotency-key <KEY> < <文件>`（子票加 `--label parent=<KEY>`、`--needs <id>`）
- **认领 / 交还**：`vb tasks claim <id> --as <身份> --lease 1h`（每 30m 自动续租）+ `vb label <id> terminal=<hc 终端>`；交还 `vb tasks release <id> --as <身份>`
- **事件 / 作废 / GitHub 同步仓**：见 [events.md](events.md)
- **状态（OSC 7501）**：钩子自动发 `working`/`done`/`blocked`，显式切换 `nawaban osc <working|done|blocked> --msg "<摘要>"`
- **派活 / 回报 / 关票 / OKR**：`nawaban dispatch <票>`、`nawaban tell <票> "<一行>"`、PR 按仓库流程（`scripts/merge.sh` 或 `gh pr merge`）合完后 `vb tasks complete <id> --as <身份>`、`nawaban okr`
