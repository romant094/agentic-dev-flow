// lib/deps/manager.mjs: the package manager of a project (Ruling 14) and its commands.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chooseManager, COMMANDS, OVERRIDE_FIELD, parseVersions, rangeStyle } from '../lib/deps/manager.mjs'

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
  assert.equal(COMMANDS.pnpm.set('lodash', '4.17.21', { workspaceRoot: true }), 'pnpm add -w lodash@4.17.21')
  assert.equal(COMMANDS.pnpm.refresh('lodash'), 'pnpm update -r lodash --depth Infinity')
  assert.equal(COMMANDS.pnpm.prodList, 'pnpm list --prod --depth Infinity --json -r')
  assert.equal(COMMANDS.yarn.install, 'yarn install')
  assert.deepEqual(OVERRIDE_FIELD.pnpm, ['pnpm', 'overrides'])
})

// Each form was checked by a real run (npm 10.9.8, pnpm 8.15.8, yarn 4.5.0): the declared range
// style stays and the lock file holds the target itself, not the newest version in range (P12).
test('set keeps the declared range style and pins the target', () => {
  const set = (m, style) => COMMANDS[m].set('lodash', '4.17.21', { style })
  assert.equal(set('npm', 'exact'), 'npm install --save-exact lodash@4.17.21')
  assert.equal(set('npm', 'caret'), 'npm install lodash@4.17.21')
  assert.equal(set('npm', 'tilde'), 'npm install --save-prefix=~ lodash@4.17.21')
  assert.equal(set('pnpm', 'exact'), 'pnpm add --save-exact lodash@4.17.21')
  assert.equal(set('pnpm', 'caret'), 'pnpm add lodash@4.17.21')
  assert.equal(set('pnpm', 'tilde'), 'pnpm add --save-prefix=~ lodash@4.17.21')
  assert.equal(set('yarn', 'exact'), 'yarn add lodash@4.17.21')
  assert.equal(set('yarn', 'caret'), 'yarn add lodash@^4.17.21 && yarn set resolution lodash@npm:^4.17.21 npm:4.17.21')
  assert.equal(set('yarn', 'tilde'), 'yarn add lodash@~4.17.21 && yarn set resolution lodash@npm:~4.17.21 npm:4.17.21')
  assert.equal(COMMANDS.npm.set('lodash', '4.17.21'), 'npm install lodash@4.17.21')
})

test('rangeStyle reads the declared range of the root manifest', () => {
  const pkg = { dependencies: { a: '1.2.3', b: '^1.2.3', c: '~1.2.3', d: '=1.2.3', e: '>=1.0.0', h: '1.x', i: '*', j: '<1.2.4' }, devDependencies: { f: '1.0.0' } }
  const styles = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((n) => rangeStyle(pkg, n, '1.2.5'))
  // Any other range keeps its text when the target satisfies it, else it becomes a caret (finding 8).
  assert.deepEqual(styles, ['exact', 'caret', 'tilde', 'exact', 'keep', 'exact', 'caret', 'keep', 'keep', 'caret'])
})

// yarn 4.5.0 (real run): `yarn set resolution` pins the lock descriptor of the declared range, so
// the manifest keeps `>=4.0.0`, `4.x` or `*`.
test('set with the keep style: yarn pins the declared descriptor, quoted for the shell', () => {
  assert.equal(COMMANDS.yarn.set('lodash', '4.17.20', { style: 'keep', range: '>=4.0.0' }), "yarn set resolution 'lodash@npm:>=4.0.0' npm:4.17.20")
})

test('the versions command and its JSON: npm and pnpm print an array or one string, yarn an object', () => {
  assert.equal(COMMANDS.npm.versions('mkdirp'), 'npm view mkdirp versions --json')
  assert.equal(COMMANDS.pnpm.versions('mkdirp'), 'pnpm view mkdirp versions --json')
  assert.equal(COMMANDS.yarn.versions('mkdirp'), 'yarn npm info mkdirp --fields versions --json')
  assert.deepEqual(parseVersions('["0.5.1","0.5.6"]'), ['0.5.1', '0.5.6'])
  assert.deepEqual(parseVersions('"1.0.0"'), ['1.0.0'])
  assert.deepEqual(parseVersions('{"name":"mkdirp","versions":["0.5.6","1.0.0"]}'), ['0.5.6', '1.0.0'])
  assert.deepEqual(parseVersions('not json'), [])
})
