// lib/plan-symbols-repo.mjs: the plan symbol check bound to a repository on disk, which the
// plan-symbols CLI and preflight share (a library imports libraries only).
import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { runPlanSymbols, USAGE } from '../lib/plan-symbols-repo.mjs'
import { run } from '../plan-symbols.mjs'
import { commitIn, git, host } from './git-host.mjs'

test('the CLI is the library runner: findings, a missing plan, a usage error', async () => {
  assert.equal(run, runPlanSymbols)
  const { change } = host({ 'plan.md': '# Plan\n\n### Task 1: x\n\n**Files:**\n- Modify: `src/none.ts`\n' })
  const found = await runPlanSymbols(['add-x', '--root', change])
  assert.equal(found.code, 1)
  assert.equal(found.result.findings.length > 0, true)
  assert.deepEqual(await runPlanSymbols(['other', '--root', change]), { code: 2, result: { ok: false, findings: [], error: 'adf/changes/other/plan.md does not exist' } })
  assert.deepEqual(await runPlanSymbols([]), { code: 2, result: { ok: false, findings: [], error: USAGE } })
})

// #75: the worktree holds a merged foreign branch and an untracked file; the fork point of the
// change's base holds neither.
test('a merged foreign branch and an untracked file are not at the fork point; a warning alone passes; no base is exit 2', async () => {
  const plan = [
    '# Plan',
    '',
    '### Task 1: x\n\n> Implements `tasks.md` 1.1.\n\n**Files:**\n- Modify: `src/other.ts` (`otherFn`)\n\n**Interfaces:**\n- Consumes: `otherFn` in `src/other.ts`.\n',
    '### Task 2: y\n\n> Implements `tasks.md` 1.2.\n\n**Files:**\n- Modify: `src/local.ts`\n',
    // A directory at the base, named with a trailing slash.
    '### Task 3: z\n\n> Implements `tasks.md` 1.3.\n\n**Files:**\n- Modify: `.claude/`\n'
  ].join('\n')
  const { root, change, dir } = host({ 'plan.md': plan, 'tasks.md': '- [ ] 1.1 a\n- [ ] 1.2 b\n- [ ] 1.3 c\n' })
  git(root, 'checkout', '-q', '-b', 'feat/other')
  commitIn(root, 'src/other.ts', 'export const otherFn = 1\n')
  git(root, 'checkout', '-q', 'develop')
  git(change, 'merge', '-q', '--no-ff', '-m', 'merge feat/other', 'feat/other')
  writeFileSync(join(change, 'src', 'local.ts'), 'export const localFn = 1\n')

  const rows = (r) => r.result.findings.map((f) => [f.task, f.kind, f.path])
  const propose = await runPlanSymbols(['add-x', '--root', change])
  assert.equal(propose.code, 1)
  // The path, the word and the symbol of Task 1; nothing for the directory of Task 3.
  assert.deepEqual(rows(propose), [
    [1, 'not-at-base', 'src/other.ts'],
    [1, 'not-at-base', 'src/other.ts'],
    [1, 'not-at-base', 'src/other.ts'],
    [2, 'not-at-base', 'src/local.ts']
  ])
  // At apply the branch's merge is its own change; the untracked file is not.
  const apply = await runPlanSymbols(['add-x', '--root', change, '--phase', 'apply'])
  assert.equal(apply.code, 1)
  assert.deepEqual(rows(apply), [[2, 'not-at-base', 'src/local.ts']])

  writeFileSync(join(dir, 'plan.md'), '# Plan\n\n### Task 1: x\n\n**Files:**\n- Modify: `.claude/adf-extensions.json` (`noSuchWord`)\n')
  const warned = await runPlanSymbols(['add-x', '--root', change])
  assert.equal(warned.code, 0)
  assert.equal(warned.result.ok, true)
  assert.deepEqual(
    warned.result.findings.map((f) => f.kind),
    ['content-missing']
  )

  writeFileSync(join(dir, '.adf.json'), '{}\n')
  const none = await runPlanSymbols(['add-x', '--root', change])
  assert.equal(none.code, 2)
  assert.match(none.result.error, /no "base" branch/)
})
