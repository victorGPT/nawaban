# 非默认钩子环境

- **任何无钩子会话**：同样不亲手改仓库代码，改文件交 worker 或 subagent。
- **Herdr 外 Claude Code**：编排者按会话 id 记录，`/clear` 后重敲 `/nawaban:orchestrator`。
- **Codex**：用 `$orchestrator` 声明；`/hooks` 信任钩子，用 `codex --no-daemon` 启动以便 Herdr 贴标签。
- **Antigravity**：用 `/nawaban:orchestrator` 声明；`PreInvocation` 注入待决行，`Stop` 触发 `ask-guard`；恢复会话后跑一次 `nawaban status --project <p>`。
- **无钩子降级**：每轮开头跑 `nawaban status --project <p>`，提问前按 [events.md](../nawaban/events.md) 手动记 `ask`。
