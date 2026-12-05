---
name: nawaban Herdr panel
description: Pending decisions, OKRs, task groups, and capture beside Herdr terminals.
colors:
  canvas: "#000000"
  popover: "#0f0f10"
  border: "#ffffff14"
  foreground: "#f1f3f7"
  muted: "#a3a3a3"
  dim: "#6b6b6b"
  working: "#34d399"
  blocked: "#fcd34d"
  danger: "#f87171"
  accent: "#7dd3fc"
typography:
  heading: "15px / 600"
  body: "14px"
  label: "13px"
  meta: "12px"
  tag: "11px"
spacing:
  edge: "12px"
  gap: "8px"
  row: "32px"
---

# Design System: nawaban Herdr panel

## Structure
1. **Header**: project name, active window count, badge for pending items in other projects.
2. **Tabs** (`待决` / `OKR` / `任务` / `收件箱`): opens on `待决` when anything waits, else last picked / `OKR`.
3. **待决**: decision cards (`pick`/`maybe`/`talk`) and `wait` cards; expand in place to pick/reply and hand off to the repo's live orchestrator via `hc send`.
4. **OKR**: tally header, neediest objectives first, missed/stale KRs visible, untested/met folded.
5. **任务**: `停滞` and `进行中` open by default, `待办` and `已完成` folded (first 3 + expand toggle).
6. **收件箱**: per-project capture input; one click hands off to orchestrator and sinks into folded `已交`.

## Visual Rules
- Amber (`#fcd34d`) is reserved for items needing the decision-maker.
- Green (`#34d399`) marks live working tasks (subtle breathing accent) and met KRs.
- Red (`#f87171`) marks missed KRs and delivery errors.
- UI supports Chinese and English (follows saved preference or system language).
