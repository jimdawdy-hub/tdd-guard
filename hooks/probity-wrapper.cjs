#!/usr/bin/env node
'use strict';

// PreToolUse wrapper around @nizos/probity for Claude Code and Codex.
// 1. Short-circuits on PROBITY_INTERNAL=1 (prevents judge recursion).
// 2. Respects `/tdd off` (project or global).
// 3. Passes through outside ~/Projects/ unless a repo-local probity.config.* exists
//    (prevents Probity's fail-closed default from bricking home-dir / scratch sessions).
// 4. Invokes Probity's local/home/global binary directly (no npx startup latency).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  findProjectConfig,
  getEffectiveMode,
  parseCliArgs,
  resolveOptions,
  writeOut,
} = require('./tdd-state.cjs');

if (process.env.PROBITY_INTERNAL === '1') {
  process.exit(0);
}

const args = parseCliArgs(process.argv);
const vendor = args.agent || 'claude-code';

function resolveProbityBin(cwd, opts = {}) {
  if (process.env.PROBITY_BIN && fs.existsSync(process.env.PROBITY_BIN)) {
    return { mode: 'node-script', target: process.env.PROBITY_BIN };
  }

  const { homeDir } = resolveOptions(opts);
  // Probity installed beside these hooks (what install.cjs does) wins over a project/home install.
  const candidates = [path.join(__dirname, 'node_modules', '@nizos', 'probity', 'dist', 'bin.js')];
  if (cwd) {
    candidates.push(path.join(cwd, 'node_modules', '@nizos', 'probity', 'dist', 'bin.js'));
  }
  candidates.push(path.join(homeDir, 'node_modules', '@nizos', 'probity', 'dist', 'bin.js'));
  candidates.push(path.join(os.homedir(), 'node_modules', '@nizos', 'probity', 'dist', 'bin.js'));

  // Check Node global prefix lib/node_modules/@nizos/probity/dist/bin.js
  const nodePrefix = path.resolve(path.dirname(process.execPath), '..');
  candidates.push(
    path.join(nodePrefix, 'lib', 'node_modules', '@nizos', 'probity', 'dist', 'bin.js'),
  );
  candidates.push(
    path.join(os.homedir(), '.npm-global', 'lib', 'node_modules', '@nizos', 'probity', 'dist', 'bin.js'),
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { mode: 'node-script', target: candidate };
    }
  }

  return { mode: 'exec', target: 'probity' };
}

function readAllStdin() {
  try {
    return fs.readFileSync(0);
  } catch {
    return Buffer.alloc(0);
  }
}

const rawStdin = readAllStdin();
if (rawStdin.length === 0) {
  process.exit(0);
}

let payload = {};
try {
  payload = JSON.parse(rawStdin.toString('utf8').replace(/^\uFEFF/, ''));
} catch {
  // Let Probity handle malformed payloads if we're in a configured project.
  payload = {};
}

const cwd = payload.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();

// Escape hatch: /tdd off or /tdd global off
if (getEffectiveMode(cwd) === 'off') {
  process.exit(0);
}

// Only invoke Probity if a config exists in this project or ~/Projects/
const configPath = findProjectConfig(cwd);
if (!configPath) {
  process.exit(0);
}

const resolved = resolveProbityBin(cwd);
const spawnArgs = ['--agent', vendor, '--config', configPath];
const childEnv = { ...process.env, PROBITY_INTERNAL: '1', PROBITY_AGENT: vendor };

const result =
  resolved.mode === 'node-script'
    ? spawnSync(process.execPath, [resolved.target, ...spawnArgs], {
        input: rawStdin,
        cwd,
        env: childEnv,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
      })
    : spawnSync(resolved.target, spawnArgs, {
        input: rawStdin,
        cwd,
        env: childEnv,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
      });

if (result.stdout) writeOut(result.stdout);
if (result.stderr) fs.writeSync(2, result.stderr);
process.exit(typeof result.status === 'number' ? result.status : 0);
