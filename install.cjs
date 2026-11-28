#!/usr/bin/env node
'use strict';

// Idempotent installer for tdd-guard. See README.md.
//   node install.cjs [--home DIR] [--agents claude,codex,antigravity] [--node PATH] [--no-npm] [--force] [--uninstall]

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n) => {
  const i = argv.indexOf(`--${n}`);
  return i === -1 ? undefined : argv[i + 1];
};

const REPO = __dirname;
const HOME = path.resolve(opt('home') || os.homedir());
const NODE = opt('node') || process.execPath;
const HOOKS_DIR = path.join(HOME, '.agents', 'hooks', 'tdd');
const SKILLS = ['tdd-guard', 'test-driven-development'];
const MARKER = /tdd-session\.cjs|probity-wrapper\.cjs|antigravity-tdd-gate\.cjs/;
const UNINSTALL = flag('uninstall');

const AGENTS = {
  claude: { dir: '.claude', skills: '.claude/skills' },
  codex: { dir: '.codex', skills: '.codex/skills' },
  antigravity: { dir: '.gemini/config', skills: '.gemini/config/skills' },
};
const wanted = opt('agents') ? opt('agents').split(',') : Object.keys(AGENTS);
const agents = wanted.filter((a) => AGENTS[a] && fs.existsSync(path.join(HOME, AGENTS[a].dir)));

const log = (m) => console.log(m);
const cmd = (script, extra) => `"${NODE}" "${path.join(HOOKS_DIR, script)}" ${extra}`;

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(p, obj) {
  if (fs.existsSync(p) && !fs.existsSync(`${p}.bak-tdd-guard`)) fs.copyFileSync(p, `${p}.bak-tdd-guard`);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `${JSON.stringify(obj, null, 2)}\n`);
}

// Drops every handler we own from a list of {hooks:[...]} groups; removes emptied groups.
function strip(list) {
  return (list || [])
    .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !MARKER.test(h.command || '')) }))
    .filter((g) => g.hooks.length > 0);
}

// Claude Code and Codex share the same hooks schema: { hooks: { Event: [{matcher?, hooks:[...]}] } }.
function mergeGrouped(hooks, entries) {
  for (const ev of new Set([...Object.keys(hooks), ...entries.map((e) => e.event)])) {
    const mine = UNINSTALL ? [] : entries.filter((e) => e.event === ev);
    const next = [
      ...strip(hooks[ev]),
      ...mine.map((e) => ({ ...(e.matcher ? { matcher: e.matcher } : {}), hooks: [{ type: 'command', command: e.command, timeout: e.timeout }] })),
    ];
    if (next.length) hooks[ev] = next;
    else delete hooks[ev];
  }
  return hooks;
}

function wire(agent) {
  const session = (a, ev) => ({ event: ev, command: cmd('tdd-session.cjs', `--agent ${a} --event ${ev}`), timeout: 5 });
  const wrapper = (a, matcher) => ({ event: 'PreToolUse', matcher, command: cmd('probity-wrapper.cjs', `--agent ${a}`), timeout: 60 });
  const entries = (a, matcher) => [
    session(a, 'SessionStart'),
    session(a, 'SubagentStart'),
    session(a, 'UserPromptSubmit'),
    wrapper(a, matcher),
  ];

  if (agent === 'claude') {
    const file = path.join(HOME, '.claude', 'settings.json');
    const cfg = readJson(file, {});
    cfg.hooks = mergeGrouped(cfg.hooks || {}, entries('claude-code', 'Bash|Write|Edit|NotebookEdit'));
    writeJson(file, cfg);
  } else if (agent === 'codex') {
    const file = path.join(HOME, '.codex', 'hooks.json');
    const cfg = readJson(file, {});
    cfg.hooks = mergeGrouped(cfg.hooks || {}, entries('codex', '^(Bash|apply_patch|Edit|Write)$'));
    writeJson(file, cfg);
  } else {
    // Antigravity: our own named hook; SessionStart/PreInvocation are flat lists, tool events are grouped.
    const file = path.join(HOME, '.gemini', 'config', 'hooks.json');
    const cfg = readJson(file, {});
    if (UNINSTALL) delete cfg['tdd-guard'];
    else {
      const handler = (script, extra) => ({ type: 'command', command: cmd(script, extra), timeout: 5 });
      const gate = (ev, matcher) => [{ matcher, hooks: [handler('antigravity-tdd-gate.cjs', `--event ${ev}`)] }];
      const flat = (ev) => [handler('tdd-session.cjs', `--agent antigravity --event ${ev}`)];
      cfg['tdd-guard'] = {
        SessionStart: flat('SessionStart'),
        PreInvocation: flat('PreInvocation'),
        PreToolUse: gate('PreToolUse', 'write_file|edit_file'),
        PostToolUse: gate('PostToolUse', 'run_command'),
      };
    }
    writeJson(file, cfg);
  }
  log(`${UNINSTALL ? 'unwired' : 'wired'} ${agent}`);
}

function linkSkills(agent) {
  for (const s of SKILLS) {
    const link = path.join(HOME, AGENTS[agent].skills, s);
    fs.rmSync(link, { force: true });
    if (UNINSTALL) continue;
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.join(HOME, '.agents', 'skills', s), link);
  }
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) fs.copyFileSync(path.join(from, f), path.join(to, f));
}

if (!agents.length) {
  console.error(`No supported agent config dirs found under ${HOME} (looked for: ${wanted.map((a) => AGENTS[a]?.dir).join(', ')}).`);
  process.exit(1);
}

if (!UNINSTALL) {
  copyDir(path.join(REPO, 'hooks'), HOOKS_DIR);
  for (const s of SKILLS) copyDir(path.join(REPO, 'skills', s), path.join(HOME, '.agents', 'skills', s));
  log(`copied hooks -> ${HOOKS_DIR}`);

  const cfgDest = path.join(HOME, 'Projects', 'probity.config.ts');
  if (!fs.existsSync(cfgDest) || flag('force')) {
    fs.mkdirSync(path.dirname(cfgDest), { recursive: true });
    fs.copyFileSync(path.join(REPO, 'probity.config.ts'), cfgDest);
    log(`wrote ${cfgDest}`);
  } else {
    log(`kept existing ${cfgDest} (use --force to overwrite)`);
  }

  if (!flag('no-npm')) {
    log('installing @nizos/probity (needs Node >= 22)...');
    const r = spawnSync('npm', ['install', '--prefix', HOOKS_DIR, '--no-audit', '--no-fund', '@nizos/probity@^1'], { stdio: 'inherit' });
    if (r.status !== 0) {
      console.error('npm install failed; install @nizos/probity manually (see README).');
      process.exit(1);
    }
  }
}

for (const a of agents) {
  wire(a);
  linkSkills(a);
}
log(UNINSTALL ? 'done (hook scripts and ~/Projects/probity.config.ts left in place)' : 'done. Restart your agents, then trust the new hooks in Codex via /hooks.');
