# nawaban

人和 agent 共用的双语术语表。

## 票
**票**(Task)
带标题、正文（`## What to build`、`## Acceptance criteria`）与追加式日志的工作单元；spec 也是票。
_Current identifiers_: `vb tasks create`, `vb read`, `vb tasks`

**可开工**(Frontier)
无人认领且前置依赖已全关的未关闭票。
_Current identifiers_: `vb tasks --state ready`

**状态**(Status)
`ready` / `claimed` / `blocked` / `completed` / `canceled`，变更记进事件。
_Current identifiers_: `vb tasks complete`, `vb tasks cancel`

**等你**(Waiting on you)
挂起等人答复或动手的票（`needs_input`），挂起时交还认领；`resolve` 记提炼结论并指回原持票人。
_Current identifiers_: `vb tasks block --kind needs_input`, `vb tasks unblock`

**事件**(Event)
票线程上只增不改的回复（进展 `note`、决策 `decision`、链接 `link`、待决 `ask`、已决 `resolve`）。
_Current identifiers_: `vb reply`

## 会话与编排
**窗口**(Session)
做票的会话。身份依次取 `BOARD_PROFILE`、`CODEX_THREAD_ID`、`ANTIGRAVITY_CONVERSATION_ID`、`CLAUDE_CODE_SESSION_ID`、`NAWABAN_OWNER`、OS 用户名。
_Current identifiers_: `profile()`

**认领**(Claim)
持有票的租约（`--lease 1h`，`PostToolUse` 每 30 分钟自动续租），持久化在 `claims.json`。
_Current identifiers_: `vb tasks claim`, `vb tasks release`

**编排者**(Orchestrator)
每个仓库唯一的规划与派活会话，由 `/nawaban:orchestrator` 声明（Herdr 中以 `hc label role=orchestrator` 为唯一事实源）。
_Current identifiers_: `status`, `dispatch`, `merge`

## 决策与 OKR
**待决策项**(Decision Request)
需决策者拍板的一件事（`awaiting_approval`）：决策事项、KR、背景、至少两条「方案｜代价｜单向/双向门」、建议。
_Current identifiers_: `nawaban-ask@1`, `nawaban-ask-request@1`

**决策记录**(Decision Record)
一次选择的结论、背景与否决方案。
_Current identifiers_: `nawaban-decision@1`

**OKR 进度**(OKR progress)
量测 `docs/agents/okr.toml` 中各 O / KR 的现值对目标，并与一周前对比。
_Current identifiers_: `okr`, `json okr`, `docs/agents/okr.toml`

## 数据
**看板**(Board)
由常驻进程独占的本地 SQLite：`~/.nawaban/board/local.db`。

**同步仓库**(Synced repository)
`github-sync.json` 登记的 GitHub 仓库，issue 映射为 `<项目>-<N>`。
