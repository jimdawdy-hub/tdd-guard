'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HOOK_DIR = __dirname;
const NODE = process.execPath;

function runHook(scriptName, args, stdinObj, envOverrides = {}) {
  const res = spawnSync(NODE, [path.join(HOOK_DIR, scriptName), ...args], {
    input: stdinObj === undefined ? '' : JSON.stringify(stdinObj),
    encoding: 'utf8',
    env: { ...process.env, ...envOverrides },
    timeout: 15000,
  });
  return res;
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('tdd-state: config discovery, project scoping, and mode toggles', () => {
  const state = require('./tdd-state.cjs');
  const tmpRoot = makeTempDir('tdd-state-');
  const projectsDir = path.join(tmpRoot, 'Projects');
  const repoA = path.join(projectsDir, 'repo-a');
  const repoANested = path.join(repoA, 'src', 'pkg');
  const repoB = path.join(projectsDir, 'repo-b');
  const outsideDir = path.join(tmpRoot, 'outside');
  const stateDir = path.join(tmpRoot, 'state');

  fs.mkdirSync(repoANested, { recursive: true });
  fs.mkdirSync(repoB, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const sharedCfg = path.join(projectsDir, 'probity.config.ts');
  const repoBCfg = path.join(repoB, 'probity.config.ts');
  fs.writeFileSync(sharedCfg, 'export default { rules: [] }\n');
  fs.writeFileSync(repoBCfg, 'export default { rules: [] }\n');

  const opts = { homeDir: tmpRoot, projectsDir, stateDir };

  // Inside Projects/repo-a/src/pkg inherits Projects/probity.config.ts
  assert.equal(state.findProjectConfig(repoANested, opts), sharedCfg);
  // Inside Projects/repo-b finds local override first
  assert.equal(state.findProjectConfig(repoB, opts), repoBCfg);
  // Outside Projects with no config returns null (pass-through)
  assert.equal(state.findProjectConfig(outsideDir, opts), null);
  // Home dir itself returns null (pass-through)
  assert.equal(state.findProjectConfig(tmpRoot, opts), null);

  // Per-project toggles are isolated and global off overrides default
  assert.equal(state.getEffectiveMode(repoA, opts), 'on');
  state.setProjectMode(repoA, 'off', opts);
  assert.equal(state.getEffectiveMode(repoA, opts), 'off');
  assert.equal(state.getEffectiveMode(repoB, opts), 'on');

  state.setProjectMode(repoA, 'on', opts);
  state.setGlobalMode('off', opts);
  assert.equal(state.getEffectiveMode(repoB, opts), 'off');
  state.setGlobalMode('on', opts);
  assert.equal(state.getEffectiveMode(repoB, opts), 'on');

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('tdd-session: emits vendor-correct JSON and respects /tdd toggles & PROBITY_INTERNAL', () => {
  const tmpRoot = makeTempDir('tdd-sess-');
  const projectsDir = path.join(tmpRoot, 'Projects');
  const repo = path.join(projectsDir, 'demo');
  const outside = path.join(tmpRoot, 'scratch');
  const stateDir = path.join(tmpRoot, 'state');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(projectsDir, 'probity.config.ts'), 'export default { rules: [] }\n');

  const env = {
    TDD_HOME_DIR: tmpRoot,
    TDD_PROJECTS_DIR: projectsDir,
    TDD_STATE_DIR: stateDir,
  };

  // Claude Code SessionStart inside Projects emits hookSpecificOutput.additionalContext
  let res = runHook('tdd-session.cjs', ['--agent', 'claude-code', '--event', 'SessionStart'], { cwd: repo }, env);
  assert.equal(res.status, 0);
  let out = JSON.parse(res.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(out.hookSpecificOutput.additionalContext, /TDD/i);
  assert.match(out.hookSpecificOutput.additionalContext, /Probity/i);

  // Codex SubagentStart emits hookSpecificOutput without systemMessage
  res = runHook('tdd-session.cjs', ['--agent', 'codex', '--event', 'SubagentStart'], { cwd: repo }, env);
  assert.equal(res.status, 0);
  out = JSON.parse(res.stdout);
  assert.equal(out.systemMessage, undefined);
  assert.equal(out.hookSpecificOutput.hookEventName, 'SubagentStart');
  assert.match(out.hookSpecificOutput.additionalContext, /RED/i);

  // Antigravity SessionStart emits injectSteps.systemMessage
  res = runHook('tdd-session.cjs', ['--agent', 'antigravity', '--event', 'SessionStart'], { cwd: repo }, env);
  assert.equal(res.status, 0);
  out = JSON.parse(res.stdout);
  assert.ok(Array.isArray(out.injectSteps));
  assert.match(out.injectSteps[0].systemMessage.systemMessage, /TDD/i);

  // Outside Projects with no config stays silent
  res = runHook('tdd-session.cjs', ['--agent', 'claude-code', '--event', 'SessionStart'], { cwd: outside }, env);
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '');

  // PROBITY_INTERNAL=1 short-circuits immediately (prevents recursion)
  res = runHook(
    'tdd-session.cjs',
    ['--agent', 'codex', '--event', 'SessionStart'],
    { cwd: repo },
    { ...env, PROBITY_INTERNAL: '1' },
  );
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '');

  // UserPromptSubmit /tdd-guard off disables enforcement for repo
  res = runHook(
    'tdd-session.cjs',
    ['--agent', 'claude-code', '--event', 'UserPromptSubmit'],
    { cwd: repo, prompt: '/tdd-guard off' },
    env,
  );
  assert.equal(res.status, 0);
  out = JSON.parse(res.stdout);
  assert.match(out.hookSpecificOutput.additionalContext, /\[TDD-GUARD HOOK\].*OFF/i);

  // Subsequent SessionStart stays silent while off
  res = runHook('tdd-session.cjs', ['--agent', 'claude-code', '--event', 'SessionStart'], { cwd: repo }, env);
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '');

  // Codex $tdd-guard on re-enables (supports /, $, and @ prefixes)
  res = runHook(
    'tdd-session.cjs',
    ['--agent', 'codex', '--event', 'UserPromptSubmit'],
    { cwd: repo, prompt: '$tdd-guard on' },
    env,
  );
  assert.equal(res.status, 0);
  out = JSON.parse(res.stdout);
  assert.match(out.hookSpecificOutput.additionalContext, /\[TDD-GUARD HOOK\].*ON/i);

  // @tdd-guard status also works
  res = runHook(
    'tdd-session.cjs',
    ['--agent', 'codex', '--event', 'UserPromptSubmit'],
    { cwd: repo, prompt: '@tdd-guard status' },
    env,
  );
  assert.equal(res.status, 0);
  out = JSON.parse(res.stdout);
  assert.match(out.hookSpecificOutput.additionalContext, /\[TDD-GUARD HOOK\].*STATUS/i);

  // Bare /tdd or $tdd does NOT collide with pstack:tdd or other tdd skills
  res = runHook(
    'tdd-session.cjs',
    ['--agent', 'claude-code', '--event', 'UserPromptSubmit'],
    { cwd: repo, prompt: '/tdd on' },
    env,
  );
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '');

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('probity-wrapper: passes through outside Projects and when /tdd off, invokes Probity inside Projects', () => {
  const tmpRoot = makeTempDir('tdd-probity-');
  const projectsDir = path.join(tmpRoot, 'Projects');
  const repo = path.join(projectsDir, 'demo');
  const outside = path.join(tmpRoot, 'scratch');
  const stateDir = path.join(tmpRoot, 'state');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  // Deterministic Probity config for fast offline test (blocks writes containing FORBIDDEN_TOKEN)
  fs.writeFileSync(
    path.join(projectsDir, 'probity.config.mjs'),
    `import { defineConfig, forbidContentPattern } from '@nizos/probity'\n` +
      `export default defineConfig({ rules: [{ files: ['./**/*.ts'], rules: [forbidContentPattern({ match: 'FORBIDDEN_TOKEN', reason: 'blocked by test config' })] }] })\n`,
  );

  const env = {
    TDD_HOME_DIR: tmpRoot,
    TDD_PROJECTS_DIR: projectsDir,
    TDD_STATE_DIR: stateDir,
  };

  // Outside Projects: passes through even with forbidden content (never fails closed!)
  let res = runHook(
    'probity-wrapper.cjs',
    ['--agent', 'claude-code'],
    {
      cwd: outside,
      tool_name: 'Write',
      tool_input: { file_path: path.join(outside, 'app.ts'), content: 'const x = "FORBIDDEN_TOKEN";\n' },
    },
    env,
  );
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '');

  // Inside Projects: non-matching .md file passes through Probity cleanly
  res = runHook(
    'probity-wrapper.cjs',
    ['--agent', 'claude-code'],
    {
      cwd: repo,
      tool_name: 'Write',
      tool_input: { file_path: path.join(repo, 'README.md'), content: 'FORBIDDEN_TOKEN\n' },
    },
    env,
  );
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '');

  // Inside Projects: matching .ts file IS blocked by real Probity engine
  res = runHook(
    'probity-wrapper.cjs',
    ['--agent', 'claude-code'],
    {
      cwd: repo,
      tool_name: 'Write',
      tool_input: { file_path: path.join(repo, 'app.ts'), content: 'const x = "FORBIDDEN_TOKEN";\n' },
    },
    env,
  );
  assert.equal(res.status, 0);
  const blockJson = JSON.parse(res.stdout);
  assert.equal(blockJson.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(blockJson.hookSpecificOutput.permissionDecisionReason, /Probity:.*blocked by test config/);

  // Same check for Codex apply_patch payload
  res = runHook(
    'probity-wrapper.cjs',
    ['--agent', 'codex'],
    {
      cwd: repo,
      tool_name: 'apply_patch',
      tool_input: {
        command: '*** Begin Patch\n*** Add File: app.ts\n+const x = "FORBIDDEN_TOKEN";\n*** End Patch\n',
      },
    },
    env,
  );
  assert.equal(res.status, 0);
  const codexBlock = JSON.parse(res.stdout);
  assert.equal(codexBlock.decision, 'block');
  assert.match(codexBlock.reason, /Probity:.*blocked by test config/);

  // Toggle /tdd-guard off -> wrapper bypasses Probity cleanly
  runHook('tdd-session.cjs', ['--agent', 'claude-code', '--event', 'UserPromptSubmit'], { cwd: repo, prompt: '/tdd-guard off' }, env);
  res = runHook(
    'probity-wrapper.cjs',
    ['--agent', 'claude-code'],
    {
      cwd: repo,
      tool_name: 'Write',
      tool_input: { file_path: path.join(repo, 'app.ts'), content: 'const x = "FORBIDDEN_TOKEN";\n' },
    },
    env,
  );
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), '');

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('antigravity-tdd-gate: full Red -> Green -> Refactor -> New Turn cycle', () => {
  const tmpRoot = makeTempDir('tdd-agy-');
  const projectsDir = path.join(tmpRoot, 'Projects');
  const repo = path.join(projectsDir, 'demo');
  const stateDir = path.join(tmpRoot, 'state');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(projectsDir, 'probity.config.ts'), 'export default { rules: [] }\n');

  const env = {
    TDD_HOME_DIR: tmpRoot,
    TDD_PROJECTS_DIR: projectsDir,
    TDD_STATE_DIR: stateDir,
  };
  const convId = 'conv-test-123';
  const prodFile = path.join(repo, 'src', 'calc.ts');
  const otherProdFile = path.join(repo, 'src', 'other.ts');
  const testFile = path.join(repo, 'src', 'calc.test.ts');
  const mdFile = path.join(repo, 'README.md');

  // 1. Non-code files are always allowed
  let res = runHook(
    'antigravity-tdd-gate.cjs',
    ['--event', 'PreToolUse'],
    { conversationId: convId, cwd: repo, toolCall: { name: 'write_file', args: { Path: mdFile } } },
    env,
  );
  assert.equal(JSON.parse(res.stdout).decision, 'allow');

  // 2. Production edit before any failing test is DENIED
  res = runHook(
    'antigravity-tdd-gate.cjs',
    ['--event', 'PreToolUse'],
    { conversationId: convId, cwd: repo, toolCall: { name: 'write_file', args: { Path: prodFile } } },
    env,
  );
  let out = JSON.parse(res.stdout);
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, /failing test/i);

  // 3. Test file write is ALLOWED (moves state to TEST_WRITTEN)
  res = runHook(
    'antigravity-tdd-gate.cjs',
    ['--event', 'PreToolUse'],
    { conversationId: convId, cwd: repo, toolCall: { name: 'write_file', args: { Path: testFile } } },
    env,
  );
  assert.equal(JSON.parse(res.stdout).decision, 'allow');

  // 4. Production edit BEFORE running the test is STILL DENIED
  res = runHook(
    'antigravity-tdd-gate.cjs',
    ['--event', 'PreToolUse'],
    { conversationId: convId, cwd: repo, toolCall: { name: 'edit_file', args: { Path: prodFile } } },
    env,
  );
  assert.equal(JSON.parse(res.stdout).decision, 'deny');

  // 5. PostToolUse failing test run unlocks RED_OBSERVED
  res = runHook(
    'antigravity-tdd-gate.cjs',
    ['--event', 'PostToolUse'],
    {
      conversationId: convId,
      cwd: repo,
      toolCall: { name: 'run_command', args: { CommandLine: 'npx vitest run src/calc.test.ts' } },
      error: 'exit status 1',
    },
    env,
  );
  assert.deepEqual(JSON.parse(res.stdout), {});

  // 6. Now production edit is ALLOWED
  res = runHook(
    'antigravity-tdd-gate.cjs',
    ['--event', 'PreToolUse'],
    { conversationId: convId, cwd: repo, toolCall: { name: 'write_file', args: { Path: prodFile } } },
    env,
  );
  assert.equal(JSON.parse(res.stdout).decision, 'allow');

  // 7. PostToolUse passing test run transitions to GREEN
  res = runHook(
    'antigravity-tdd-gate.cjs',
    ['--event', 'PostToolUse'],
    {
      conversationId: convId,
      cwd: repo,
      toolCall: { name: 'run_command', args: { CommandLine: 'npx vitest run src/calc.test.ts' } },
    },
    env,
  );
  assert.deepEqual(JSON.parse(res.stdout), {});

  // 8. On GREEN, refactoring the ALREADY-TOUCHED prod file is ALLOWED
  res = runHook(
    'antigravity-tdd-gate.cjs',
    ['--event', 'PreToolUse'],
    { conversationId: convId, cwd: repo, toolCall: { name: 'edit_file', args: { Path: prodFile } } },
    env,
  );
  assert.equal(JSON.parse(res.stdout).decision, 'allow');

  // 9. On GREEN, editing an UNTOUCHED new prod file is DENIED (needs a new failing test)
  res = runHook(
    'antigravity-tdd-gate.cjs',
    ['--event', 'PreToolUse'],
    { conversationId: convId, cwd: repo, toolCall: { name: 'write_file', args: { Path: otherProdFile } } },
    env,
  );
  assert.equal(JSON.parse(res.stdout).decision, 'deny');

  // 10. New user prompt in PreInvocation resets state to NEEDS_RED
  res = runHook(
    'tdd-session.cjs',
    ['--agent', 'antigravity', '--event', 'PreInvocation'],
    { conversationId: convId, cwd: repo, lastUserInput: 'Add subtraction feature' },
    env,
  );
  assert.deepEqual(JSON.parse(res.stdout), {});
  res = runHook(
    'antigravity-tdd-gate.cjs',
    ['--event', 'PreToolUse'],
    { conversationId: convId, cwd: repo, toolCall: { name: 'edit_file', args: { Path: prodFile } } },
    env,
  );
  assert.equal(JSON.parse(res.stdout).decision, 'deny');

  // 11. /tdd-guard refactor allows production edits without red
  res = runHook(
    'tdd-session.cjs',
    ['--agent', 'antigravity', '--event', 'PreInvocation'],
    { conversationId: convId, cwd: repo, lastUserInput: '/tdd-guard refactor' },
    env,
  );
  assert.match(JSON.parse(res.stdout).injectSteps[0].systemMessage.systemMessage, /REFACTOR/i);
  res = runHook(
    'antigravity-tdd-gate.cjs',
    ['--event', 'PreToolUse'],
    { conversationId: convId, cwd: repo, toolCall: { name: 'edit_file', args: { Path: otherProdFile } } },
    env,
  );
  assert.equal(JSON.parse(res.stdout).decision, 'allow');

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('codex-ai: parseVerdict handles raw JSON, fenced JSON, and prose-wrapped JSON', () => {
  const { parseVerdict } = require('./codex-ai.cjs');
  assert.deepEqual(parseVerdict('{"kind":"pass","reason":"ok"}'), { kind: 'pass', reason: 'ok' });
  assert.deepEqual(parseVerdict('```json\n{"kind":"violation","reason":"no red test"}\n```'), {
    kind: 'violation',
    reason: 'no red test',
  });
  assert.deepEqual(
    parseVerdict('Analysis: missing failing test.\n{"kind":"violation","reason":"write test first"}'),
    { kind: 'violation', reason: 'write test first' },
  );
  const bad = parseVerdict('not json at all');
  assert.equal(bad.kind, 'violation');
  assert.match(bad.reason, /could not parse verdict/i);
});

function agyHarness() {
  const tmpRoot = makeTempDir('tdd-agy-real-');
  const projectsDir = path.join(tmpRoot, 'Projects');
  const repo = path.join(projectsDir, 'demo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectsDir, 'probity.config.ts'), 'export default { rules: [] }\n');
  const transcriptPath = path.join(tmpRoot, 'transcript.jsonl');
  fs.writeFileSync(transcriptPath, '');
  const env = { TDD_HOME_DIR: tmpRoot, TDD_PROJECTS_DIR: projectsDir, TDD_STATE_DIR: path.join(tmpRoot, 'state') };
  const base = { conversationId: 'conv-real', cwd: '', workspacePaths: [], transcriptPath };
  const gate = (event, extra) => JSON.parse(runHook('antigravity-tdd-gate.cjs', ['--event', event], { ...base, ...extra }, env).stdout);
  const prodEdit = () =>
    gate('PreToolUse', { toolCall: { name: 'edit_file', args: { Path: path.join(repo, 'src', 'calc.ts') } } }).decision;
  const testWrite = () =>
    gate('PreToolUse', { toolCall: { name: 'write_file', args: { Path: path.join(repo, 'src', 'calc.test.ts') } } });
  const testRun = (stepIdx) =>
    gate('PostToolUse', {
      stepIdx,
      error: '',
      toolCall: { name: 'run_command', args: { CommandLine: 'cd demo && node --test calc.test.ts > /tmp/x.log 2>&1' } },
    });
  const appendStep = (stepIdx, content) =>
    fs.appendFileSync(transcriptPath, `${JSON.stringify({ step_index: stepIdx, type: 'GENERIC', content })}\n`);
  return { tmpRoot, prodEdit, testWrite, testRun, appendStep };
}

test('antigravity gate: nonzero exit code from the transcript unlocks RED even with empty cwd and empty error', () => {
  const h = agyHarness();
  assert.equal(h.prodEdit(), 'deny');
  h.testWrite();
  appendAndRun(h, 10, 'Command exited with code 1.\n\nCommand output:\nfail');
  assert.equal(h.prodEdit(), 'allow');
  fs.rmSync(h.tmpRoot, { recursive: true, force: true });
});

test('antigravity gate: a passing run (exit 0) does not unlock production edits', () => {
  const h = agyHarness();
  h.testWrite();
  appendAndRun(h, 11, 'Command exited with code 0.\n\nCommand output:\nok');
  assert.equal(h.prodEdit(), 'deny');
  fs.rmSync(h.tmpRoot, { recursive: true, force: true });
});

test('antigravity gate: resolves the exit code later when the transcript lags behind the hook', () => {
  const h = agyHarness();
  h.testWrite();
  h.testRun(12); // transcript has no step 12 yet
  h.appendStep(12, 'Command exited with code 1.\n\nfail');
  assert.equal(h.prodEdit(), 'allow'); // next PreToolUse resolves the pending run
  fs.rmSync(h.tmpRoot, { recursive: true, force: true });
});

function appendAndRun(h, stepIdx, content) {
  h.appendStep(stepIdx, content);
  h.testRun(stepIdx);
}

test('probity-wrapper: prefers a Probity installed next to the hooks (node_modules beside the script)', () => {
  const tmpRoot = makeTempDir('tdd-local-probity-');
  const copy = path.join(tmpRoot, 'hooks');
  fs.mkdirSync(copy, { recursive: true });
  for (const f of fs.readdirSync(HOOK_DIR).filter((n) => n.endsWith('.cjs') && !n.includes('.test.'))) {
    fs.copyFileSync(path.join(HOOK_DIR, f), path.join(copy, f));
  }
  const fakeBin = path.join(copy, 'node_modules', '@nizos', 'probity', 'dist', 'bin.js');
  fs.mkdirSync(path.dirname(fakeBin), { recursive: true });
  fs.writeFileSync(fakeBin, 'process.stdout.write(JSON.stringify({ fake: "local-probity" }));\n');

  const projectsDir = path.join(tmpRoot, 'Projects');
  const repo = path.join(projectsDir, 'demo');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(projectsDir, 'probity.config.ts'), 'export default { rules: [] }\n');

  const res = spawnSync(NODE, [path.join(copy, 'probity-wrapper.cjs'), '--agent', 'claude-code'], {
    input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command: 'ls' } }),
    encoding: 'utf8',
    env: { ...process.env, TDD_HOME_DIR: tmpRoot, TDD_PROJECTS_DIR: projectsDir, TDD_STATE_DIR: path.join(tmpRoot, 'state') },
  });
  assert.equal(res.status, 0);
  assert.deepEqual(JSON.parse(res.stdout), { fake: 'local-probity' });
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
