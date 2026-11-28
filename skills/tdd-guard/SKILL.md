---
name: tdd-guard
description: >-
  Toggle or inspect the Probity / Antigravity TDD PreToolUse guard hook
  (on, off, status, refactor, global on, global off). Invoke explicitly via
  /tdd-guard (Claude Code / Antigravity) or $tdd-guard (Codex).
argument-hint: "[status|on|off|refactor|global on|global off]"
---

# TDD Guard Control

This command controls the `tdd-session.cjs` / `probity-wrapper.cjs` / `antigravity-tdd-gate.cjs` lifecycle hooks installed under `~/.agents/hooks/tdd/`.

## How to Respond

1. Check the injected hook context for this turn for a line starting with **`[TDD-GUARD HOOK]`**.
2. **If `[TDD-GUARD HOOK]` is present:** report that exact status or state change in one concise line. Do not modify files or invent additional state.
3. **If `[TDD-GUARD HOOK]` is NOT present:** do **NOT** claim TDD Guard is on, off, or changed. State plainly that the `UserPromptSubmit` / `PreInvocation` hook did not fire for this turn, and tell the user the likely fix:
   - **Codex:** run `/hooks` in Codex and approve/trust the entries from `~/.codex/hooks.json` (Codex silently skips untrusted user hooks), then retry `$tdd-guard status`.
   - **Claude Code / Antigravity:** start a fresh session so newly edited hook configs load, then retry `/tdd-guard status`.
