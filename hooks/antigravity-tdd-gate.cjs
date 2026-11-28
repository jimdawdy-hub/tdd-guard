#!/usr/bin/env node
'use strict';

// Deterministic Red-Green-Refactor PreToolUse + PostToolUse gate for Antigravity
// (until @nizos/probity ships a native Antigravity 2.0 adapter).
//
// Antigravity quirks this handles (found in live use):
//  - PostToolUse `error` is empty even for a nonzero exit, so the exit code is read from the transcript
//    ("Command exited with code N."). The transcript can lag the hook, so an unresolved run is kept as
//    `pendingRun` and resolved on the next hook call.
//  - `cwd` is empty when no workspace is open, so PostToolUse never scopes by cwd (state is per conversation;
//    scoping is enforced in PreToolUse by the target file path).

const fs = require('node:fs');
const path = require('node:path');
const {
  getEffectiveMode,
  getGlobalMode,
  isTddScoped,
  normalizePath,
  parseCliArgs,
  readAgyState,
  writeAgyState,
  writeOut,
} = require('./tdd-state.cjs');

const CODE_EXT_RE =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|php|cs|java|kt|swift|c|cc|cpp|h|hpp)$/i;

const EXEMPT_PATH_RE =
  /(?:^|\/)(?:node_modules|\.venv|venv|__pycache__|dist|build|\.next|\.nuxt|target|\.git|\.planning)(?:\/|$)|\.d\.ts$|\.config\.(?:ts|mts|js|mjs|cjs)$|probity\.config\.(?:ts|mts|js|mjs)$/i;

const TEST_FILE_RE =
  /(?:^|\/)(?:__tests__|tests?|specs?)(?:\/|$)|\.(?:test|spec)\.[^/]+$|_test\.[^/]+$|(?:^|\/)test_[^/]+\.[^/]+$|(?:^|\/)conftest\.py$/i;

const TEST_CMD_RE =
  /(?:^|[\s;&|(])(?:(?:npx|pnpm|yarn|bun|uv\s+run|poetry\s+run|python3?\s+-m)\s+)?(?:pytest|vitest|jest|mocha|rspec|phpunit|unittest|ava|tap)\b|(?:^|[\s;&|(])(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[\w-]+)?\b|(?:^|[\s;&|(])(?:go|cargo|dotnet|deno)\s+test\b|(?:^|[\s;&|(])node\s+(?:[^\n]*\s)?--test\b|(?:^|[\s;&|(])(?:\.\/)?(?:gradlew|mvnw|gradle|mvn)\s+[^\n]*test\b|(?:^|[\s;&|(])make\s+[^\n]*test\b/i;

const EXIT_RE = /Command exited with code (\d+)/;

function isCodeFile(filePath) {
  const posix = filePath.replace(/\\/g, '/');
  if (!CODE_EXT_RE.test(posix)) return false;
  if (EXEMPT_PATH_RE.test(posix)) return false;
  return true;
}

function isTestFile(filePath) {
  return TEST_FILE_RE.test(filePath.replace(/\\/g, '/'));
}

function isTestCommand(cmd) {
  return TEST_CMD_RE.test(String(cmd || ''));
}

function extractTargetPath(args, cwd) {
  const raw = args && (args.Path || args.path || args.TargetFile || args.file_path);
  if (!raw) return null;
  const resolved = path.isAbsolute(raw) ? raw : path.resolve(cwd || process.cwd(), raw);
  return normalizePath(resolved);
}

function respond(obj) {
  writeOut(JSON.stringify(obj));
}

// Exit code of the tool step `stepIdx`, or null if the transcript has no result for it yet.
function exitCodeFromTranscript(transcriptPath, stepIdx) {
  if (!transcriptPath || typeof stepIdx !== 'number') return null;
  let lines;
  try {
    lines = fs.readFileSync(transcriptPath, 'utf8').split('\n');
  } catch {
    return null;
  }
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 400; i--) {
    if (!lines[i]) continue;
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (entry.step_index !== stepIdx) continue;
    const m = EXIT_RE.exec(entry.content || '');
    return m ? Number(m[1]) : null;
  }
  return null;
}

function applyRun(st, failed) {
  st.phase = failed ? 'RED_OBSERVED' : 'GREEN';
  st.pendingRun = null;
}

function resolvePending(payload, st) {
  if (!st.pendingRun) return false;
  const code = exitCodeFromTranscript(payload.transcriptPath, st.pendingRun.stepIdx);
  if (code === null) return false;
  applyRun(st, code !== 0);
  return true;
}

function handlePreToolUse(payload) {
  const toolCall = payload.toolCall || {};
  const args = toolCall.args || {};
  const cwd =
    payload.cwd ||
    (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) ||
    process.cwd();

  const targetPath = extractTargetPath(args, cwd);
  const scopeDir = targetPath ? path.dirname(targetPath) : cwd;

  // Outside ~/Projects (and no local probity.config.*) -> allow
  if (!isTddScoped(cwd) && !isTddScoped(scopeDir)) {
    return respond({ decision: 'allow' });
  }

  const mode = getEffectiveMode(cwd);
  if (mode === 'off' || mode === 'refactor') {
    return respond({ decision: 'allow' });
  }

  if (!targetPath || !isCodeFile(targetPath)) {
    return respond({ decision: 'allow' });
  }

  const convId = payload.conversationId || 'default';
  const st = readAgyState(convId);
  if (resolvePending(payload, st)) writeAgyState(convId, st);

  if (isTestFile(targetPath)) {
    st.phase = 'TEST_WRITTEN';
    st.lastTestFile = targetPath;
    writeAgyState(convId, st);
    return respond({ decision: 'allow' });
  }

  // Production code edit
  if (st.phase === 'RED_OBSERVED') {
    if (!st.touchedProdFiles.includes(targetPath)) {
      st.touchedProdFiles.push(targetPath);
      writeAgyState(convId, st);
    }
    return respond({ decision: 'allow' });
  }

  if (st.phase === 'GREEN' && st.touchedProdFiles.includes(targetPath)) {
    // Allow refactoring code already touched in this Red->Green cycle
    return respond({ decision: 'allow' });
  }

  const base = path.basename(targetPath);
  const hint =
    st.phase === 'TEST_WRITTEN'
      ? `You edited test file (${path.basename(st.lastTestFile || 'test')}), but haven't run the test suite to observe a failing test (RED) yet.`
      : `No failing test has been observed before editing production file ${base} (state: ${st.phase}).`;

  return respond({
    decision: 'deny',
    reason: `TDD Gate: ${hint} Write one focused failing test and run the repo test command first, as a plain command whose exit code is the test result (don't pipe it through head/tee). (User escape hatches: /tdd-guard refactor or /tdd-guard off.)`,
  });
}

function handlePostToolUse(payload) {
  if (getGlobalMode() === 'off') return respond({});

  const args = (payload.toolCall || {}).args || {};
  const convId = payload.conversationId || 'default';
  const st = readAgyState(convId);
  let changed = resolvePending(payload, st);

  if (isTestCommand(args.CommandLine || args.command)) {
    const code = exitCodeFromTranscript(payload.transcriptPath, payload.stepIdx);
    if (code !== null) {
      applyRun(st, code !== 0);
    } else if (payload.error && String(payload.error).trim() !== '') {
      applyRun(st, true);
    } else if (payload.transcriptPath) {
      st.pendingRun = { stepIdx: payload.stepIdx }; // transcript lags the hook; resolve on the next call
    } else {
      applyRun(st, false); // no transcript to consult: no error means pass
    }
    changed = true;
  }

  if (changed) writeAgyState(convId, st);
  return respond({});
}

const cliArgs = parseCliArgs(process.argv);
const event = cliArgs.event || 'PreToolUse';

let raw = '';
try {
  raw = fs.readFileSync(0, 'utf8');
} catch {
  raw = '';
}

let payload = {};
try {
  const clean = raw.replace(/^\uFEFF/, '').trim();
  if (clean) payload = JSON.parse(clean);
} catch {
  payload = {};
}

try {
  if (event === 'PostToolUse') {
    handlePostToolUse(payload);
  } else {
    handlePreToolUse(payload);
  }
} catch {
  respond(event === 'PostToolUse' ? {} : { decision: 'allow' });
}
