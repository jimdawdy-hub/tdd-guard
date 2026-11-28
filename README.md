# tdd-guard

Makes AI coding agents write the failing test **before** the production code, and blocks them when they don't.
A skill alone gets ignored under pressure; this adds hooks that physically deny the write.

| Agent | Enforcement | Engine |
|---|---|---|
| Claude Code | `PreToolUse` on `Bash\|Write\|Edit\|NotebookEdit` | [Probity](https://github.com/nizos/probity) `enforceTdd()` (LLM judge reads the session transcript) |
| Codex | `PreToolUse` on `Bash\|apply_patch\|Edit\|Write` | Probity, judged via your own `codex` CLI (`hooks/codex-ai.cjs`) |
| Antigravity | `PreToolUse` on `write_file\|edit_file`, `PostToolUse` on `run_command` | Deterministic Red→Green state machine (`hooks/antigravity-tdd-gate.cjs`); Probity has no Antigravity adapter |

Plus, for all three: a `SessionStart` / `SubagentStart` / `UserPromptSubmit` hook that re-injects the TDD directive
(survives `/compact` and subagents), and two skills (`test-driven-development`, vendored from
[addyosmani/agent-skills](https://github.com/addyosmani/agent-skills), see upstream for its licence; and `tdd-guard`, the toggle).

Scope: **on by default for everything under `~/Projects/`** (via `~/Projects/probity.config.ts`). Outside `~/Projects/`, with no
`probity.config.*` in the repo, every hook passes through silently. A repo can override by shipping its own `probity.config.ts`.
Only code files are checked (`ts js py go rs rb php cs java kt swift c cpp ...`); `.md/.json/.yml/.css/.sql/.sh`, `node_modules`, build dirs,
`*.d.ts`, `*.config.*` and `.planning/` are exempt.

## Setup (per machine / VM)

Requirements: Node >= 22, `gh` logged in (the repo is private), and at least one of Claude Code, Codex, Antigravity already installed
(i.e. `~/.claude`, `~/.codex`, `~/.gemini/config` exist).

```bash
gh repo clone jimdawdy-hub/tdd-guard ~/Projects/tdd-guard   # or: git clone https://github.com/jimdawdy-hub/tdd-guard (needs a token)
cd ~/Projects/tdd-guard
npm test                                                    # optional sanity check
node install.cjs --node "$(command -v node)"                # use a stable path, e.g. ~/.local/bin/node, not a versioned one
```

`install.cjs` is idempotent (safe to re-run after `git pull`). It:

1. copies `hooks/` to `~/.agents/hooks/tdd/` and `npm install`s `@nizos/probity@^1` there (`--no-npm` to skip);
2. copies the two skills to `~/.agents/skills/` and symlinks them into each agent's skills dir;
3. writes `~/Projects/probity.config.ts` (kept if it already exists; `--force` overwrites);
4. **merges** the hooks into `~/.claude/settings.json`, `~/.codex/hooks.json`, `~/.gemini/config/hooks.json`,
   leaving your other hooks alone and saving a one-time `*.bak-tdd-guard` backup of each file.

Options: `--agents claude,codex,antigravity` (default: every agent whose config dir exists), `--home DIR`, `--node PATH`, `--no-npm`, `--force`, `--uninstall`
(`--uninstall` unwires the hooks and skill links; it leaves the copied scripts and `probity.config.ts` in place).

### After installing

1. **Restart each agent** so it reloads its hook config.
2. **Codex only:** run `/hooks` and trust the new `tdd-guard` entries. Codex silently skips untrusted user hooks (and
   `codex exec` / YOLO mode behave differently from the TUI). Verify with `$tdd-guard status`.
3. Verify: `/tdd-guard status` (Claude Code, Antigravity) or `$tdd-guard status` (Codex). Inside `~/Projects/<repo>` it should show
   `effective: ON` and `config: .../Projects/probity.config.ts`.

### Toggles

`/tdd-guard on | off | status | refactor | global on | global off` (Codex: `$tdd-guard ...`).
`off`/`on`/`refactor` are per-repo; `global off` disables everywhere. `refactor` (Antigravity gate only) allows production edits without a fresh RED.
These are deliberately **not** `/tdd`, which other plugins own (e.g. `pstack:tdd`).
With Probity you can also just reply in the session asking it to let a specific edit through.

## Things worth knowing

- **Antigravity: run tests as a plain command.** The gate learns RED/GREEN from the command's exit code. `node --test x > log 2>&1` works;
  `node --test x | head` does not (the pipe masks the failure) and the gate will keep denying.
  The exit code is read from the conversation transcript because Antigravity leaves `error` empty on a nonzero exit, and `cwd` is empty when no workspace is open.
- **Probity fails closed** when no `probity.config.*` is found, which would block every tool call. `probity-wrapper.cjs` therefore only invokes it
  when a config exists and `/tdd-guard` isn't off. Don't wire Probity into a harness directly.
- **Probity's LLM judge** reuses each vendor's login (Claude Agent SDK / `codex` CLI), so there's no extra key, but each checked write costs a model turn.
  Codex's judge runs `codex exec --ephemeral` with hooks disabled (needed: the SDK-bundled Codex binary can reject newer models, and enabled hooks would recurse).
  Override the binary with `CODEX_BIN`.
- `PROBITY_INTERNAL=1` is set for judge subprocesses so none of these hooks fire inside them.
- Runtime state lives in `~/.agents/hooks/tdd/state/` (git-ignored). Override paths with `TDD_HOME_DIR`, `TDD_PROJECTS_DIR`, `TDD_STATE_DIR`.
- The hook commands embed an absolute Node path. If you move or upgrade Node, re-run `node install.cjs --node <path>`.

## Layout

```
hooks/        tdd-session.cjs  probity-wrapper.cjs  antigravity-tdd-gate.cjs  codex-ai.cjs  tdd-state.cjs  + tdd-hooks.test.cjs
skills/       tdd-guard/  test-driven-development/
probity.config.ts   copied to ~/Projects/
install.cjs   install.test.cjs
```

Tests: `npm test` (Node's built-in runner, no dependencies).
