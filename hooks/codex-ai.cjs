'use strict';

// Custom Probity AI adapter for OpenAI Codex that shells out to the host's
// up-to-date `codex` CLI instead of @openai/codex-sdk's bundled older binary
// (which fails on newer ChatGPT-account models like gpt-6.1-sol).
// Runs --ephemeral with hooks disabled and low reasoning effort.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function resolveCodexBin() {
  if (process.env.CODEX_BIN && fs.existsSync(process.env.CODEX_BIN)) {
    return process.env.CODEX_BIN;
  }
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'codex'),
    '/usr/local/bin/codex',
    '/opt/homebrew/bin/codex',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'codex';
}

function parseVerdict(text) {
  const trimmed = String(text || '').trim();
  const candidates = [
    trimmed,
    trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim(),
  ];

  // Also try extracting the last balanced JSON object if prose precedes it
  const lastBrace = trimmed.lastIndexOf('}');
  if (lastBrace !== -1) {
    let depth = 0;
    for (let i = lastBrace; i >= 0; i--) {
      if (trimmed[i] === '}') depth++;
      else if (trimmed[i] === '{') {
        depth--;
        if (depth === 0) {
          candidates.push(trimmed.slice(i, lastBrace + 1));
          break;
        }
      }
    }
  }

  for (const cand of candidates) {
    if (!cand) continue;
    try {
      const parsed = JSON.parse(cand);
      if (
        parsed &&
        (parsed.kind === 'pass' || parsed.kind === 'violation') &&
        typeof parsed.reason === 'string'
      ) {
        return { kind: parsed.kind, reason: parsed.reason };
      }
    } catch {
      // try next candidate
    }
  }

  return {
    kind: 'violation',
    reason: `could not parse verdict from codex validator: ${trimmed.slice(0, 500)}`,
  };
}

function createCodexCliAgent() {
  return {
    async reason(prompt) {
      const tmpOut = path.join(
        os.tmpdir(),
        `probity-codex-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`,
      );
      try {
        const res = spawnSync(
          resolveCodexBin(),
          [
            'exec',
            '--ephemeral',
            '--skip-git-repo-check',
            '--sandbox',
            'read-only',
            '-c',
            'approval_policy="never"',
            '-c',
            'features.hooks=false',
            '-c',
            'model_reasoning_effort="low"',
            '-c',
            'web_search="disabled"',
            '-o',
            tmpOut,
            '-',
          ],
          {
            input: String(prompt || ''),
            encoding: 'utf8',
            timeout: 55000,
            maxBuffer: 10 * 1024 * 1024,
            env: { ...process.env, PROBITY_INTERNAL: '1' },
          },
        );

        let text = '';
        if (fs.existsSync(tmpOut)) {
          text = fs.readFileSync(tmpOut, 'utf8');
        }
        if (!text && res.status !== 0) {
          const errMsg = (res.stderr || res.stdout || `codex exited ${res.status}`).trim();
          return { kind: 'violation', reason: `codex validator error: ${errMsg.slice(0, 500)}` };
        }
        return parseVerdict(text || res.stdout || '');
      } finally {
        try {
          fs.unlinkSync(tmpOut);
        } catch {
          // ignore cleanup errors
        }
      }
    },
  };
}

module.exports = { createCodexCliAgent, parseVerdict, resolveCodexBin };
