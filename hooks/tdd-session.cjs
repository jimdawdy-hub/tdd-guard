#!/usr/bin/env node
'use strict';

// Shared TDD lifecycle hook for SessionStart, SubagentStart, UserPromptSubmit, and Antigravity PreInvocation.
// Never hangs stdin, never contaminates internal Probity judge calls.

const {
  findProjectConfig,
  getEffectiveMode,
  getGlobalMode,
  getTddInstructions,
  hashText,
  isTddScoped,
  parseCliArgs,
  readAgyState,
  setGlobalMode,
  setProjectMode,
  writeAgyState,
  writeOut,
} = require('./tdd-state.cjs');

if (process.env.PROBITY_INTERNAL === '1') {
  process.exit(0);
}

const args = parseCliArgs(process.argv);
const agent = args.agent || 'claude-code';
const event = args.event || 'SessionStart';

function emitContext(context) {
  if (agent === 'antigravity') {
    if (!context) {
      writeOut('{}');
      return;
    }
    writeOut(
      JSON.stringify({
        injectSteps: [{ systemMessage: { systemMessage: context } }],
      }),
    );
    return;
  }

  // Claude Code & Codex both accept hookSpecificOutput with additionalContext
  // (and Codex avoids turning systemMessage into a yellow warning).
  if (!context) return;
  writeOut(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: event,
        additionalContext: context,
      },
    }),
  );
}

function handleTddCommand(promptText, cwd, convId) {
  const trimmed = String(promptText || '').trim();
  const match = trimmed.match(/^[/@$]tdd-guard(?:\s+(.*))?$/i);
  if (!match) return null;

  const rest = (match[1] || '').trim().toLowerCase();
  const parts = rest ? rest.split(/\s+/) : [];
  const sub = parts[0] || 'status';

  if (sub === 'global') {
    const arg = parts[1];
    if (arg === 'off' || arg === 'on') {
      setGlobalMode(arg);
      return `[TDD-GUARD HOOK] GLOBAL ${arg.toUpperCase()} — applies across all repositories until toggled back. Repeat this status in one line.`;
    }
    return `[TDD-GUARD HOOK] GLOBAL STATUS: ${getGlobalMode().toUpperCase()}. Usage: /tdd-guard global on|off.`;
  }

  if (sub === 'off' || sub === 'on' || sub === 'refactor') {
    setProjectMode(cwd, sub);
    if (agent === 'antigravity' && convId && sub === 'on') {
      const st = readAgyState(convId);
      st.phase = 'NEEDS_RED';
      st.touchedProdFiles = [];
      writeAgyState(convId, st);
    }
    const detail =
      sub === 'off'
        ? '[TDD-GUARD HOOK] OFF for this project. PreToolUse checks are bypassed until `/tdd-guard on` (or `$tdd-guard on` in Codex).'
        : sub === 'refactor'
          ? '[TDD-GUARD HOOK] REFACTOR MODE ON for this project (Antigravity gate allows refactoring edits while green). Run `/tdd-guard on` to return to strict Red-first.'
          : '[TDD-GUARD HOOK] ON for this project. Red-Green-Refactor PreToolUse enforcement is active.';
    return `${detail} Repeat this status in one line.`;
  }

  const effective = getEffectiveMode(cwd);
  const globalMode = getGlobalMode();
  const cfg = findProjectConfig(cwd);
  const engine = agent === 'antigravity' ? 'Antigravity deterministic gate' : 'Probity';
  return `[TDD-GUARD HOOK] STATUS — effective: ${effective.toUpperCase()} (global: ${globalMode.toUpperCase()}), engine: ${engine}, config: ${cfg || 'none (pass-through outside ~/Projects)'}. Commands: /tdd-guard (or $tdd-guard) on | off | status | refactor | global on | global off.`;
}

function run(rawInput) {
  let data = {};
  try {
    const clean = rawInput.replace(/^\uFEFF/, '').trim();
    if (clean) data = JSON.parse(clean);
  } catch {
    data = {};
  }

  const cwd =
    data.cwd ||
    (Array.isArray(data.workspacePaths) && data.workspacePaths[0]) ||
    process.env.CLAUDE_PROJECT_DIR ||
    process.cwd();

  if (event === 'SessionStart' || event === 'SubagentStart') {
    if (!isTddScoped(cwd)) {
      emitContext('');
      return;
    }
    const mode = getEffectiveMode(cwd);
    if (mode === 'off') {
      emitContext('');
      return;
    }
    const configPath = findProjectConfig(cwd);
    emitContext(getTddInstructions({ agent, configPath }));
    return;
  }

  if (event === 'UserPromptSubmit') {
    const notice = handleTddCommand(data.prompt, cwd, null);
    emitContext(notice || '');
    return;
  }

  if (event === 'PreInvocation') {
    const convId = data.conversationId || 'default';
    const userInput = String(data.lastUserInput || '');
    const promptHash = hashText(userInput);
    const st = readAgyState(convId);

    if (st.lastPromptHash !== promptHash) {
      const notice = handleTddCommand(userInput, cwd, convId);
      const nextState = {
        ...st,
        lastPromptHash: promptHash,
      };
      if (!notice) {
        // Fresh non-command user turn -> require Red before touching production code again.
        nextState.phase = 'NEEDS_RED';
        nextState.touchedProdFiles = [];
        nextState.lastTestFile = null;
      }
      writeAgyState(convId, nextState);
      emitContext(notice || '');
      return;
    }

    emitContext('');
    return;
  }

  emitContext('');
}

let input = '';
let finished = false;
function finish() {
  if (finished) return;
  finished = true;
  try {
    run(input);
  } catch {
    if (agent === 'antigravity') writeOut('{}');
  }
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  input += chunk;
});
process.stdin.on('end', () => {
  finish();
  process.exit(0);
});
process.stdin.on('error', () => {
  finish();
  process.exit(0);
});
setTimeout(() => {
  finish();
  process.exit(0);
}, 1000);
