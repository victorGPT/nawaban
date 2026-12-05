# 非默认钩子环境

- **Herdr 外 Claude Code**：按会话 id 记录，`/clear` 后重敲 `/nawaban:orchestrator`。
- **Codex**：`$orchestrator` 声明；`/hooks` 信任钩子，`codex --no-daemon` 启动以便 Herdr 贴标签。
- **Antigravity**：`/nawaban:orchestrator` 声明；恢复会话后跑 `nawaban status --project <p>`。
- **无钩子降级**：每轮跑 `nawaban status --project <p>`，提问前按 [events.md](../nawaban/events.md) 手动记 `ask`。
