'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const CONFIG_BASENAME = 'probity.config';
const CONFIG_EXTENSIONS = ['ts', 'mts', 'js', 'mjs'];
const VALID_PROJECT_MODES = new Set(['on', 'off', 'refactor']);
const VALID_GLOBAL_MODES = new Set(['on', 'off']);

function normalizePath(p) {
  if (!p) return '';
  return path.resolve(p);
}

function resolveOptions(opts = {}) {
  const homeDir = normalizePath(opts.homeDir || process.env.TDD_HOME_DIR || os.homedir());
  const projectsDir = normalizePath(
    opts.projectsDir || process.env.TDD_PROJECTS_DIR || path.join(homeDir, 'Projects'),
  );
  const stateDir = path.resolve(
    opts.stateDir || process.env.TDD_STATE_DIR || path.join(__dirname, 'state'),
  );
  return { homeDir, projectsDir, stateDir };
}

function isInsideDir(targetPath, parentDir) {
  const rel = path.relative(parentDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function findGitRoot(cwd) {
  if (!cwd) return null;
  try {
    const res = spawnSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1500,
    });
    if (res.status === 0 && res.stdout.trim()) {
      return normalizePath(res.stdout.trim());
    }
  } catch {
    // Not a git repo or git unavailable
  }
  return null;
}

function projectKey(cwd) {
  const norm = normalizePath(cwd || process.cwd());
  const root = findGitRoot(norm) || norm;
  return crypto.createHash('sha256').update(root).digest('hex').slice(0, 16);
}

/**
 * Walks up from `cwd` looking for `probity.config.{ts,mts,js,mjs}`.
 * Stops strictly below `homeDir` (and `/`) so home-dir sessions never fail closed,
 * while sessions inside `projectsDir` naturally inherit `projectsDir/probity.config.*`
 * unless shadowed by a repo-local config.
 */
function findProjectConfig(cwd, opts = {}) {
  if (!cwd) return null;
  const { homeDir } = resolveOptions(opts);
  let dir = normalizePath(cwd);

  if (dir === homeDir) return null;

  while (true) {
    for (const ext of CONFIG_EXTENSIONS) {
      const candidate = path.join(dir, `${CONFIG_BASENAME}.${ext}`);
      if (fs.existsSync(candidate)) return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir || parent === homeDir) return null;
    dir = parent;
  }
}

function isTddScoped(cwd, opts = {}) {
  if (!cwd) return false;
  const { projectsDir } = resolveOptions(opts);
  const norm = normalizePath(cwd);
  if (isInsideDir(norm, projectsDir) && norm !== projectsDir) return true;
  return Boolean(findProjectConfig(norm, opts));
}

function readTextFile(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return null;
  }
}

function writeTextFile(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, value, 'utf8');
  fs.renameSync(tmp, filePath);
}

function globalModeFile(opts = {}) {
  return path.join(resolveOptions(opts).stateDir, 'global-mode');
}

function projectModeFile(cwd, opts = {}) {
  return path.join(resolveOptions(opts).stateDir, `project-${projectKey(cwd)}.mode`);
}

function getGlobalMode(opts = {}) {
  const val = readTextFile(globalModeFile(opts));
  return VALID_GLOBAL_MODES.has(val) ? val : 'on';
}

function setGlobalMode(mode, opts = {}) {
  if (!VALID_GLOBAL_MODES.has(mode)) throw new Error(`Invalid global mode: ${mode}`);
  writeTextFile(globalModeFile(opts), mode);
}

function getProjectMode(cwd, opts = {}) {
  const val = readTextFile(projectModeFile(cwd, opts));
  return VALID_PROJECT_MODES.has(val) ? val : null;
}

function setProjectMode(cwd, mode, opts = {}) {
  if (!VALID_PROJECT_MODES.has(mode)) throw new Error(`Invalid project mode: ${mode}`);
  writeTextFile(projectModeFile(cwd, opts), mode);
}

function getEffectiveMode(cwd, opts = {}) {
  if (getGlobalMode(opts) === 'off') return 'off';
  return getProjectMode(cwd, opts) || 'on';
}

function agyStateFile(conversationId, opts = {}) {
  const hash = crypto
    .createHash('sha256')
    .update(String(conversationId || 'default'))
    .digest('hex')
    .slice(0, 16);
  return path.join(resolveOptions(opts).stateDir, `agy-${hash}.json`);
}

function readAgyState(conversationId, opts = {}) {
  const file = agyStateFile(conversationId, opts);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      phase: parsed.phase || 'NEEDS_RED',
      touchedProdFiles: Array.isArray(parsed.touchedProdFiles) ? parsed.touchedProdFiles : [],
      lastTestFile: parsed.lastTestFile || null,
      lastPromptHash: parsed.lastPromptHash || null,
      pendingRun: parsed.pendingRun || null,
    };
  } catch {
    return {
      phase: 'NEEDS_RED',
      touchedProdFiles: [],
      lastTestFile: null,
      lastPromptHash: null,
      pendingRun: null,
    };
  }
}

function writeAgyState(conversationId, stateObj, opts = {}) {
  writeTextFile(agyStateFile(conversationId, opts), JSON.stringify(stateObj, null, 2));
}

function hashText(text) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex');
}

function getTddInstructions({ agent, configPath }) {
  const gateLabel =
    agent === 'antigravity'
      ? 'A deterministic PreToolUse TDD gate is active in this workspace'
      : `Probity (${configPath ? path.basename(configPath) : 'probity.config.ts'}) is actively gating file writes in this workspace`;

  const cmdHint = agent === 'codex' ? '`$tdd-guard off`' : '`/tdd-guard off`';
  return [
    `[TDD-GUARD ACTIVE] ${gateLabel}.`,
    'Follow strict Red-Green-Refactor for all logic changes and bug fixes (see the `test-driven-development` skill):',
    '1. RED: Write ONE focused failing test first and run the repository test command to observe a real failure before touching production code.',
    '2. GREEN: Write the minimal production code required to pass that test, then re-run tests to confirm green.',
    '3. REFACTOR: Clean up only while tests are green, then re-run tests.',
    'Do not draft implementation code before observing a failing test—PreToolUse will block the write.',
    `Escape hatches: the user can run ${cmdHint} (or \`/tdd-guard refactor\` on Antigravity) to temporarily disable enforcement, or reply in-session to override a specific Probity block.`,
  ].join('\n');
}

function writeOut(text) {
  if (text) fs.writeSync(1, text);
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--') && i + 1 < argv.length) {
      out[token.slice(2)] = argv[i + 1];
      i++;
    }
  }
  return out;
}

module.exports = {
  agyStateFile,
  findProjectConfig,
  getEffectiveMode,
  getGlobalMode,
  getProjectMode,
  getTddInstructions,
  hashText,
  isInsideDir,
  isTddScoped,
  normalizePath,
  parseCliArgs,
  projectKey,
  readAgyState,
  resolveOptions,
  setGlobalMode,
  setProjectMode,
  writeAgyState,
  writeOut,
};
