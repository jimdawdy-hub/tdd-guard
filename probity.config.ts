import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { defineConfig, enforceTdd } from '@nizos/probity'

const require = createRequire(import.meta.url)

// On Codex, route Probity's AI validator through the host's up-to-date `codex` CLI
// (with --ephemeral and hooks disabled) because @openai/codex-sdk bundles an older
// binary that rejects newer ChatGPT-account models like gpt-6.1-sol.
const ai =
  process.env.PROBITY_AGENT === 'codex'
    ? require(path.join(os.homedir(), '.agents', 'hooks', 'tdd', 'codex-ai.cjs')).createCodexCliAgent()
    : undefined

export default defineConfig({
  ...(ai ? { ai } : {}),
  rules: [
    {
      files: [
        './**/*.{ts,tsx,js,jsx,mjs,cjs,py,go,rs,rb,php,cs,java,kt,swift,c,cc,cpp,h,hpp}',
        '!**/node_modules/**',
        '!**/.venv/**',
        '!**/venv/**',
        '!**/__pycache__/**',
        '!**/dist/**',
        '!**/build/**',
        '!**/.next/**',
        '!**/.nuxt/**',
        '!**/target/**',
        '!**/.git/**',
        '!**/.planning/**',
        '!**/*.d.ts',
        '!**/*.config.{ts,mts,js,mjs,cjs}',
        '!**/probity.config.{ts,mts,js,mjs}',
        // Exclude test files so Probity never triggers Catch-22 blocks on new tests
        // or slows down multi-assertion test updates; production writes still require
        // an observed failing test first.
        '!**/__tests__/**',
        '!**/test/**',
        '!**/tests/**',
        '!**/spec/**',
        '!**/specs/**',
        '!**/*.test.*',
        '!**/*.spec.*',
        '!**/*_test.*',
        '!**/test_*.*',
        '!**/conftest.py',
      ],
      rules: [enforceTdd()],
    },
  ],
})
