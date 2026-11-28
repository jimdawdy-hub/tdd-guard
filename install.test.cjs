'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const INSTALL = path.join(__dirname, 'install.cjs');

function install(home, ...extra) {
  return spawnSync(process.execPath, [INSTALL, '--home', home, '--no-npm', ...extra], {
    encoding: 'utf8',
  });
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function countTdd(obj) {
  return (JSON.stringify(obj).match(/tdd-session\.cjs|probity-wrapper\.cjs|antigravity-tdd-gate\.cjs/g) || []).length;
}

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tddguard-home-'));
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  const gsd = { type: 'command', command: 'node gsd-existing.js' };
  fs.writeFileSync(
    path.join(home, '.claude', 'settings.json'),
    JSON.stringify({ permissions: { allow: ['Bash(ls)'] }, hooks: { SessionStart: [{ hooks: [gsd] }] } }, null, 2),
  );
  fs.writeFileSync(
    path.join(home, '.codex', 'hooks.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [gsd] }] } }, null, 2),
  );
  return home;
}

test('installs files, skills, config and merges hooks without clobbering existing ones', () => {
  const home = makeHome();
  const res = install(home);
  assert.equal(res.status, 0, res.stderr);

  for (const f of ['tdd-session.cjs', 'probity-wrapper.cjs', 'antigravity-tdd-gate.cjs', 'codex-ai.cjs', 'tdd-state.cjs']) {
    assert.ok(fs.existsSync(path.join(home, '.agents', 'hooks', 'tdd', f)), f);
  }
  for (const s of ['tdd-guard', 'test-driven-development']) {
    assert.ok(fs.existsSync(path.join(home, '.agents', 'skills', s, 'SKILL.md')), s);
    for (const dir of ['.claude/skills', '.codex/skills', '.gemini/config/skills']) {
      const link = path.join(home, dir, s);
      assert.ok(fs.lstatSync(link).isSymbolicLink(), link);
      assert.ok(fs.existsSync(path.join(link, 'SKILL.md')), link);
    }
  }
  assert.ok(fs.existsSync(path.join(home, 'Projects', 'probity.config.ts')));

  const claude = readJson(path.join(home, '.claude', 'settings.json'));
  assert.deepEqual(claude.permissions, { allow: ['Bash(ls)'] });
  assert.ok(JSON.stringify(claude.hooks.SessionStart).includes('gsd-existing.js'));
  assert.ok(JSON.stringify(claude.hooks.SessionStart).includes('tdd-session.cjs'));
  assert.ok(JSON.stringify(claude.hooks.SessionStart).includes(process.execPath));
  assert.equal(claude.hooks.PreToolUse[0].matcher, 'Bash|Write|Edit|NotebookEdit');
  assert.ok(claude.hooks.UserPromptSubmit && claude.hooks.SubagentStart);

  const codex = readJson(path.join(home, '.codex', 'hooks.json'));
  assert.ok(JSON.stringify(codex.hooks.Stop).includes('gsd-existing.js'));
  assert.equal(codex.hooks.PreToolUse[0].matcher, '^(Bash|apply_patch|Edit|Write)$');
  assert.ok(JSON.stringify(codex.hooks.PreToolUse).includes('--agent codex'));

  const agy = readJson(path.join(home, '.gemini', 'config', 'hooks.json'));
  assert.ok(agy['tdd-guard'].PreToolUse && agy['tdd-guard'].PostToolUse && agy['tdd-guard'].PreInvocation);

  fs.rmSync(home, { recursive: true, force: true });
});

test('is idempotent and never duplicates hook entries', () => {
  const home = makeHome();
  assert.equal(install(home).status, 0);
  const first = [
    readJson(path.join(home, '.claude', 'settings.json')),
    readJson(path.join(home, '.codex', 'hooks.json')),
  ];
  assert.equal(install(home).status, 0);
  const second = [
    readJson(path.join(home, '.claude', 'settings.json')),
    readJson(path.join(home, '.codex', 'hooks.json')),
  ];
  assert.deepEqual(second, first);
  assert.equal(countTdd(second[0]), 4);
  assert.equal(countTdd(second[1]), 4);
  fs.rmSync(home, { recursive: true, force: true });
});

test('skips agents that are not installed and keeps an existing probity.config.ts unless --force', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tddguard-home-'));
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, 'Projects'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Projects', 'probity.config.ts'), '// mine\n');

  assert.equal(install(home).status, 0);
  assert.ok(fs.existsSync(path.join(home, '.claude', 'settings.json')));
  assert.ok(!fs.existsSync(path.join(home, '.codex')));
  assert.ok(!fs.existsSync(path.join(home, '.gemini')));
  assert.equal(fs.readFileSync(path.join(home, 'Projects', 'probity.config.ts'), 'utf8'), '// mine\n');

  assert.equal(install(home, '--force').status, 0);
  assert.notEqual(fs.readFileSync(path.join(home, 'Projects', 'probity.config.ts'), 'utf8'), '// mine\n');
  fs.rmSync(home, { recursive: true, force: true });
});

test('--uninstall removes only tdd-guard entries', () => {
  const home = makeHome();
  assert.equal(install(home).status, 0);
  assert.equal(install(home, '--uninstall').status, 0);

  const claude = readJson(path.join(home, '.claude', 'settings.json'));
  const codex = readJson(path.join(home, '.codex', 'hooks.json'));
  assert.equal(countTdd(claude), 0);
  assert.equal(countTdd(codex), 0);
  assert.ok(JSON.stringify(claude.hooks.SessionStart).includes('gsd-existing.js'));
  assert.ok(JSON.stringify(codex.hooks.Stop).includes('gsd-existing.js'));
  assert.ok(!fs.existsSync(path.join(home, '.claude', 'skills', 'tdd-guard')));
  fs.rmSync(home, { recursive: true, force: true });
});

test('--node overrides the node binary written into hook commands', () => {
  const home = makeHome();
  assert.equal(install(home, '--node', '/opt/stable/bin/node').status, 0);
  const claude = JSON.stringify(readJson(path.join(home, '.claude', 'settings.json')));
  assert.ok(claude.includes('\\"/opt/stable/bin/node\\" \\"'));
  assert.ok(!claude.includes(process.execPath));
  fs.rmSync(home, { recursive: true, force: true });
});
