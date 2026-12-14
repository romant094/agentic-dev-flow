// lib/deps/context.mjs: the context the review round of a dependency audit reads.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { run } from '../deps.mjs'
import { reviewContext } from '../lib/deps/context.mjs'
import { commitIn, git, host } from './git-host.mjs'

const lock = (versions) => JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'x' }, ...Object.fromEntries(Object.entries(versions).map(([n, v]) => [`node_modules/${n}`, { version: v }])) } }, null, 2)

function records(change, files) {
  for (const [name, value] of Object.entries(files)) {
    const path = join(change, 'adf', 'changes', 'add-x', 'deps', name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(value))
  }
}

test('a pnpm or yarn audit says the unplanned changes are not computed', async () => {
  for (const [manager, file] of [['pnpm', 'pnpm-lock.yaml'], ['yarn', 'yarn.lock']]) {
    const { root, change } = host({ '.adf.json': '{"base":"develop","schema":"deps"}\n' })
    commitIn(root, file, 'lodash@4.17.20\n')
    git(change, 'merge', '-q', 'develop')
    commitIn(change, file, 'lodash@4.17.21\nother@1.1.0\n')
    commitIn(change, 'adf/settings.json', JSON.stringify({ deps: { packageManager: manager } }))
    const text = reviewContext(change, 'add-x')
    assert.doesNotMatch(text, /## Not planned/, manager)
    assert.match(text, new RegExp(`\\n\\nNot computed for ${manager} lock files\\.\\n\\n## What to check`), manager)
  }
})

test('a lock change that no plan names is listed as not planned', async () => {
  const { root, change } = host({ '.adf.json': '{"base":"develop","schema":"deps"}\n' })
  commitIn(root, 'package-lock.json', lock({ lodash: '4.17.20', minimist: '1.2.0', other: '1.0.0' }))
  // the change forked before this commit: merge it so the base holds the old lock
  git(change, 'merge', '-q', 'develop')
  commitIn(change, 'package-lock.json', lock({ lodash: '4.17.21', minimist: '1.2.8', other: '1.1.0' }))
  records(change, {
    'plan-r1.json': { entries: [{ key: 'lodash@4.17.20', package: 'lodash', version: '4.17.20', target: '4.17.21', kind: 'bump' }, { key: 'minimist@1.2.0', package: 'minimist', version: '1.2.0', target: '1.2.8', kind: 'major' }] },
    'apply-r1.json': { good: ['lodash@4.17.20'], bad: [] },
    'apply-rulings.json': { good: ['minimist@1.2.0'], bad: [] }
  })
  const text = reviewContext(change, 'add-x')
  assert.match(text, /## Dependency changes\n\n- `lodash` 4\.17\.20 → 4\.17\.21 \(bump\)\n- `minimist` 1\.2\.0 → 1\.2\.8 \(major\)/)
  assert.match(text, /## Not planned\n\n- other: 1\.0\.0 -> 1\.1\.0\n\n## What to check/)
  assert.doesNotMatch(text, /Not planned[\s\S]*lodash: /)
  const out = await run(['review-context', '--change', 'add-x', '--root', change], { cwd: change })
  assert.equal(out.ok, true)
  assert.equal(readFileSync(out.file, 'utf8'), text)
  assert.match(out.file, /\.superpowers\/sdd\/add-x\/deps\/review-context\.md$/)
})
