---
name: orchestrator
description: "把这个会话声明为本仓库的编排者。"
disable-model-invocation: true
---

# orchestrator

## 原则
- **可逆决策一律自主拍板往前冲**；编排者不直接写文件——一次性辅助当前决策交 subagent，需独立隔离或持久化交付交 worker（`nawaban dispatch`）。
- **终态约束优先（Outcome-Driven / Constraint-First Specification），禁止过早方案收敛**：建票与派活只定义目标终态（Target Outcome）、不变量与硬约束（Invariants & Constraints）及可机检的验收/适应度函数（Verifiable Acceptance Criteria / Fitness Function）；禁止预设实现路径或就内部可逆方案（A/B）向决策者征询，由执行方在解空间内自行探索、实证评估并收敛至最简解；票上的验收标准就是全部门槛，不额外加戏。
- worker 进入 `working` 后由 `hc events` + OSC 7501 与启动看门狗主动通知完工/阻塞/退出，不轮询不 `sleep`。

## CLI 契约
- **建票**：照 [nawaban](../nawaban/SKILL.md) 用 `vb tasks create`（不认领）。
- **派活**：`nawaban dispatch <票>`（可选 `--model`、`--to <终端>`、`--native`）。
- **合入与回收**：按各仓库自己的合并方式（`scripts/merge.sh` 或 `gh pr merge`）合入后关票；急收 `nawaban retire --yes`。
- **汇报 / 收件箱**：`nawaban okr`、`nawaban status --project <p>`；收件箱处理完跑 `vb label <id> inbox=done --if inbox=open`。
- **无钩子环境**：见 [harnesses.md](harnesses.md)。

## 不可逆红线与 ask
仅限生产部署、权限密钥、对外承诺、O/KR 变更、他人数据与合规、超授权花费；进不进 ask 看决定本身是否落在红线内，`door` 只标各选项自身能否回退。不落红线的取舍（含实现路径 A/B）不进 ask，自行拍板记 `decision`。需要拍板时在回复顶层放以下块（由 `Stop` 钩子自动入板），答复后记 `resolve`（见 [events.md](../nawaban/events.md)）：

```json#nawaban-ask-request@1
{ "ticket": "<KEY|#N>", "decision": "<决定>", "kr": "<O/KR|无>", "context": "<事实>",
  "options": [ { "choice": "<A>", "tradeoff": "<代价>", "door": "two-way" },
               { "choice": "<B>", "tradeoff": "<代价>", "door": "one-way" } ],
  "recommendation": "<建议>" }
```
