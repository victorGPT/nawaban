import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

HOOKS = Path(__file__).resolve().parent
BOARD_DIR = Path(os.environ.get("NAWABAN_BOARD_DIR") or os.path.expanduser("~/.nawaban/board"))
COUNTS = BOARD_DIR / "counts.jsonl"
SHELL_REMOVED_QUOTING = r"\\\n|[\x27\"\\]"
ROLE_LABEL_COMMAND_TEXT = r"\bhc\b.*\blabel\b.*\brole\b"
GH_ISSUE_COMMENT_IN_COMMAND_POSITION = r"(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*gh\s+issue\s+comment\b"
STATE_PREFIX = r"(?:^|[\s\x27\"(=])(?:#{1,6}\s*)?\**(?:认领|进展|待决|已决|决定|需要你定)\**\s*(?:[（(][^）)\n]*[）)])?\**\s*[：:]"
GH_AS_A_WORD = r"(?:^|[^\w.-])gh\s"
TASK_VERB = r"tasks"
ROLE_LABEL_REFUSAL = "编排者标签只能由决策者手敲 /nawaban:orchestrator 设置，或用 ! hc label <窗口> role= 摘掉。"
COMMENT_REFUSAL = """认领、进展、待决、已决、决定由 nawaban 写，板推到 GitHub 时带机读标记。改用：
  nawaban claim <项目>-<N>
  nawaban event <项目>-<N> note|decision|link|ask|resolve "…"
（<项目>-<N> 是 issue #N 在板上的票号，如 ROUBAO-1568；note=进展 ask=待决 resolve=已决 decision=决定 link=PR）"""


def sets_the_role_label(command):
    return re.search(ROLE_LABEL_COMMAND_TEXT, re.sub(SHELL_REMOVED_QUOTING, "", command), re.S)


def types_a_state_prefix_into_an_issue_comment(command):
    return re.search(GH_ISSUE_COMMENT_IN_COMMAND_POSITION, command, re.M) and re.search(STATE_PREFIX, command, re.M)


def may_be_the_orchestrator(session):
    if session and any(f.read_text().strip() == session for f in (BOARD_DIR / "orchestrator").glob("*")):
        return True
    terminal = os.environ.get("HC_TERMINAL_ID")
    if not terminal:
        return False
    r = subprocess.run(["hc", "get", terminal, "--json"], capture_output=True, text=True)
    return r.returncode == 0 and (json.loads(r.stdout).get("labels") or {}).get("role") == "orchestrator"


def is_the_orchestrator(raw, session):
    if not may_be_the_orchestrator(session):
        return False
    proof = '. "$1/orchestrator.sh"; r=$(node "$1/route.mjs" "$(repository_the_session_is_in "$2")" 2>/dev/null); is_the_orchestrator "$2" "$' + r'''{r#* }"'''
    return subprocess.run(["sh", "-c", proof, "sh", str(HOOKS), raw], capture_output=True).returncode == 0


def orchestrator_refusal(raw, call):
    if call.get("agent_id"):
        return None
    from orchestrator_allowed import refusal
    from repo_write import repository_write
    write = repository_write(call) if call.get("tool_name") not in ("Read", "Grep", "Glob") else None
    read = None if write else refusal(call)
    if not (write or read) or not is_the_orchestrator(raw, call.get("session_id")):
        return None
    if write:
        return f"编排者不写代码：这一步会改仓库文件（{write}）。交给 worker（nawaban dispatch）或 subagent。"
    return (f"编排者只做编排：这一步查的是代码或数据（{read}），派 worker 查（nawaban dispatch）或派 subagent。"
            "编排者能用 nawaban、vb、hc、gh issue/pr 的 view 和 list、git log/status、land 一节里的合并和插件更新命令，能读 docs/agents/、AGENTS.md、CLAUDE.md。")


def refusal_in_process(raw, call, command):
    if sets_the_role_label(command):
        return "role-label", ROLE_LABEL_REFUSAL
    if types_a_state_prefix_into_an_issue_comment(command):
        return "issue-comment", COMMENT_REFUSAL
    try:
        return "orchestrator", orchestrator_refusal(raw, call)
    except Exception:
        return "orchestrator", None


def repository_of(cwd):
    r = subprocess.run(["git", "-C", cwd or ".", "rev-parse", "--path-format=absolute", "--git-common-dir"], capture_output=True, text=True)
    common = Path(r.stdout.strip())
    return common.parent.name if r.returncode == 0 and common.name == ".git" else None


def counted_without_touching_the_verdict(call, guard, blocked):
    try:
        line = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "hook": guard, "blocked": blocked, "repo": repository_of(call.get("cwd"))}
        with COUNTS.open("a") as f:
            f.write(json.dumps(line, ensure_ascii=False) + "\n")
    except Exception:
        pass


def guards_the_command_needs(command):
    if re.search(r"\bhc\b", command):
        yield "retire-guard.sh"
    if re.search(TASK_VERB, command):
        yield "board-close-guard.sh"
    if re.search(GH_AS_A_WORD, command):
        yield "gh-account-guard.sh"


def main():
    raw = sys.stdin.read()
    try:
        call = json.loads(raw)
        runs_a_shell_command = call.get("tool_name", "Bash") == "Bash"
        command = runs_a_shell_command and (call.get("tool_input") or {}).get("command") or ""
    except (ValueError, AttributeError):
        return 0
    guard, why = refusal_in_process(raw, call, command)
    if why:
        counted_without_touching_the_verdict(call, guard, True)
        print(why, file=sys.stderr)
        return 2
    for guard in guards_the_command_needs(command):
        r = subprocess.run(["sh", str(HOOKS / guard)], input=raw, capture_output=True, text=True)
        counted_without_touching_the_verdict(call, guard.removesuffix(".sh"), r.returncode == 2)
        sys.stdout.write(r.stdout)
        if r.returncode == 2:
            sys.stderr.write(r.stderr)
            return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
