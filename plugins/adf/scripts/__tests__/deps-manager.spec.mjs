// lib/deps/manager.mjs: the package manager of a project (Ruling 14) and its commands.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chooseManager, COMMANDS, OVERRIDE_FIELD } from '../lib/deps/manager.mjs'

function project({ files = [], pkg } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'adf-deps-mgr-'))
  for (const f of files) writeFileSync(join(root, f), '')
  if (pkg) writeFileSync(join(root, 'package.json'), JSON.stringify(pkg))
  return root
}

test('one lock file decides', () => {
  assert.deepEqual(chooseManager(project({ files: ['pnpm-lock.yaml'] }), null), { manager: 'pnpm', source: 'lockfile', stale: [] })
})

test('the packageManager field wins over the lock files, and the other lock files are stale', () => {
  const root = project({ files: ['yarn.lock', 'package-lock.json'], pkg: { packageManager: 'yarn@4.1.0' } })
  assert.deepEqual(chooseManager(root, null), { manager: 'yarn', source: 'corepack', stale: ['package-lock.json'] })
})

test('two lock files and no field ask', () => {
  const r = chooseManager(project({ files: ['yarn.lock', 'package-lock.json'] }), null)
  assert.deepEqual(r.ask.options, ['npm', 'yarn'])
  assert.ok(r.ask.question)
})

test('the settings win over corepack', () => {
  const root = project({ files: ['yarn.lock'], pkg: { packageManager: 'yarn@4.1.0' } })
  assert.deepEqual(chooseManager(root, 'npm'), { manager: 'npm', source: 'settings', stale: ['yarn.lock'] })
})

test('a foreign packageManager and a missing lock file are refusals', () => {
  assert.equal(chooseManager(project({ pkg: { packageManager: 'bun@1.0.0' } }), null).refusal, 'packageManager "bun@1.0.0" is not npm, pnpm or yarn')
  assert.match(chooseManager(project(), null).refusal, /^no lock file at the root/)
})

test('commands and override fields exist for each manager', () => {
  assert.equal(COMMANDS.npm.set('lodash', '4.17.21'), 'npm install lodash@^4.17.21')
  assert.equal(COMMANDS.pnpm.set('lodash', '4.17.21'), 'pnpm add lodash@^4.17.21')
  assert.equal(COMMANDS.pnpm.set('lodash', '4.17.21', { workspaceRoot: true }), 'pnpm add -w lodash@^4.17.21')
  assert.equal(COMMANDS.yarn.set('lodash', '4.17.21', { workspaceRoot: true }), 'yarn add lodash@^4.17.21')
  assert.equal(COMMANDS.pnpm.refresh('lodash'), 'pnpm update -r lodash --depth Infinity')
  assert.equal(COMMANDS.pnpm.prodList, 'pnpm list --prod --depth Infinity --json -r')
  assert.equal(COMMANDS.yarn.install, 'yarn install')
  assert.deepEqual(OVERRIDE_FIELD.pnpm, ['pnpm', 'overrides'])
})
