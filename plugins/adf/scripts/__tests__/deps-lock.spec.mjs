// Covers lock.mjs: the lock file as data, the override keys of a site and the proof of closure.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { closedIn, overrideKeys, parseLock } from '../lib/deps/lock.mjs'
import { NPM_LOCK, PNPM_LOCK, YARN_LOCK } from './deps-locks.mjs'

const LOCKS = { npm: NPM_LOCK, pnpm: PNPM_LOCK, yarn: YARN_LOCK }

describe('parseLock', () => {
  for (const manager of ['npm', 'pnpm', 'yarn']) {
    it(`${manager}: every installed copy, and the root dependency that leads to a site`, () => {
      const lock = parseLock(manager, LOCKS[manager])
      assert.deepEqual([...lock.versions('minimist')].sort(), ['0.0.8', '1.2.8'])
      assert.deepEqual(lock.ancestors('minimist', '0.0.8'), [{ package: 'mkdirp', version: '0.5.1' }])
      assert.deepEqual(lock.ancestors('minimist', '1.2.8'), [{ package: 'rc', version: '1.2.8' }])
      assert.deepEqual(lock.ancestors('mkdirp', '0.5.1'), [])
    })
  }

  it('npm: the copies that resolve to a site, and null when the root depends on it', () => {
    const lock = parseLock('npm', NPM_LOCK)
    assert.deepEqual(lock.parents('minimist', '0.0.8'), [{ package: 'mkdirp', version: '0.5.1' }])
    assert.deepEqual(lock.parents('minimist', '1.2.8'), [{ package: 'rc', version: '1.2.8' }])
    assert.equal(lock.parents('mkdirp', '0.5.1'), null)
  })

  // Lockfile v1 has no list of the root dependencies: every top-level copy is a candidate, and the
  // plan keeps the names that the root manifest declares.
  it('npm: a deeper ancestor and a lockfile v1 tree', () => {
    const v1 = JSON.stringify({ lockfileVersion: 1, dependencies: { mocha: { version: '3.5.3', requires: { mkdirp: '0.5.1' } }, mkdirp: { version: '0.5.1', requires: { minimist: '0.0.8' } }, minimist: { version: '0.0.8' } } })
    const lock = parseLock('npm', v1)
    assert.deepEqual([...lock.versions('minimist')], ['0.0.8'])
    assert.deepEqual(lock.ancestors('minimist', '0.0.8'), [{ package: 'mocha', version: '3.5.3' }, { package: 'mkdirp', version: '0.5.1' }])
  })

  it('yarn: the descriptors of the block that resolves a site', () => {
    const lock = parseLock('yarn', YARN_LOCK)
    assert.deepEqual(lock.descriptors('minimist', '1.2.8'), ['minimist@npm:^1.2.0', 'minimist@npm:^1.2.6'])
    assert.deepEqual(lock.descriptors('minimist', '0.0.8'), ['minimist@npm:0.0.8'])
  })

  it('pnpm: a lockfile v5 key and a v9 snapshot', () => {
    const v5 = parseLock('pnpm', ['lockfileVersion: 5.4', '', 'dependencies:', '  a: 1.0.0', '', 'packages:', '', '  /a/1.0.0:', '    dependencies:', '      b: 2.0.0_c@1.0.0', '', '  /b/2.0.0_c@1.0.0:', '    dev: false', ''].join('\n'))
    assert.deepEqual(v5.ancestors('b', '2.0.0'), [{ package: 'a', version: '1.0.0' }])
    const v9 = parseLock('pnpm', ["lockfileVersion: '9.0'", '', 'importers:', '', '  .:', '    dependencies:', '      a:', '        specifier: ^1.0.0', '        version: 1.0.0', '', 'packages:', '', '  a@1.0.0:', '    resolution: {integrity: x}', '', '  b@2.0.0:', '    resolution: {integrity: x}', '', 'snapshots:', '', '  a@1.0.0:', '    dependencies:', '      b: 2.0.0', '', '  b@2.0.0: {}', ''].join('\n'))
    assert.deepEqual(v9.ancestors('b', '2.0.0'), [{ package: 'a', version: '1.0.0' }])
  })

  it('an unreadable lock file holds nothing', () => {
    for (const manager of ['npm', 'pnpm', 'yarn']) assert.equal(parseLock(manager, 'lock0\n').versions('minimist').size, 0)
  })
})

describe('overrideKeys (Ru1)', () => {
  const one = { npm: JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { mkdirp: '0.5.1' } }, 'node_modules/mkdirp': { version: '0.5.1', dependencies: { minimist: '0.0.8' } }, 'node_modules/minimist': { version: '0.0.8' } } }) }

  it('one installed version: npm and yarn take the bare name, pnpm the version key', () => {
    assert.deepEqual(overrideKeys('npm', parseLock('npm', one.npm), 'minimist', '0.0.8'), [['minimist']])
    assert.deepEqual(overrideKeys('yarn', parseLock('yarn', ''), 'qs', '6.0.0'), [['qs']])
    assert.deepEqual(overrideKeys('pnpm', parseLock('pnpm', PNPM_LOCK), 'minimist', '0.0.8'), [['minimist@0.0.8']])
  })

  it('two installed versions: npm scopes the key to the parent, yarn to the lock descriptors', () => {
    assert.deepEqual(overrideKeys('npm', parseLock('npm', NPM_LOCK), 'minimist', '0.0.8'), [['mkdirp@0.5.1', 'minimist']])
    assert.deepEqual(overrideKeys('yarn', parseLock('yarn', YARN_LOCK), 'minimist', '1.2.8'), [['minimist@npm:^1.2.0'], ['minimist@npm:^1.2.6']])
  })

  it('no key moves the copy alone: the root depends on it, or yarn has no block for it', () => {
    const rootToo = JSON.parse(NPM_LOCK)
    rootToo.packages[''].dependencies.minimist = '0.0.8'
    assert.equal(overrideKeys('npm', parseLock('npm', JSON.stringify(rootToo)), 'minimist', '0.0.8'), null)
    assert.equal(overrideKeys('yarn', parseLock('yarn', YARN_LOCK), 'minimist', '0.0.9'), null)
  })
})

describe('closedIn (Ru2): the installed version at the site is the target or newer', () => {
  const npm = (packages) => parseLock('npm', JSON.stringify({ lockfileVersion: 3, packages }))
  // The root depends on a and b; a pins qs 1.0.0 (nested), b takes qs ^1.0.1 (top level).
  const BEFORE = { '': { dependencies: { a: '^1.0.0', b: '^1.0.0' } }, 'node_modules/a': { version: '1.0.0', dependencies: { qs: '1.0.0' } }, 'node_modules/a/node_modules/qs': { version: '1.0.0' }, 'node_modules/b': { version: '1.0.0', dependencies: { qs: '^1.0.1' } }, 'node_modules/qs': { version: '1.0.1' } }
  const site = { package: 'qs', version: '1.0.0', target: '1.0.4', direct: false }
  const after = (over) => {
    const packages = structuredClone(BEFORE)
    for (const [path, meta] of Object.entries(over)) {
      if (meta === null) delete packages[path]
      else packages[path] = meta
    }
    return npm(packages)
  }

  it('a transitive site is closed when every copy its root ancestors reach is the target or newer', () => {
    assert.equal(closedIn(npm(BEFORE), after({ 'node_modules/a/node_modules/qs': { version: '1.0.4' } }), site), true)
    assert.equal(closedIn(npm(BEFORE), after({ 'node_modules/a': { version: '1.1.0' }, 'node_modules/a/node_modules/qs': null }), site), true)
  })

  it('a transitive site that moved to an existing copy below the target is open (finding 3)', () => {
    assert.equal(closedIn(npm(BEFORE), after({ 'node_modules/a/node_modules/qs': null }), site), false)
  })

  // Re-review R1: root a reaches b -> minimist ^1.2.0 (the site, 1.2.0) and c -> minimist 0.0.8,
  // a copy of another site that the update does not touch.
  it('a copy of another site below the target under the same root does not keep the site open (npm)', () => {
    const tree = (v) => npm({ '': { dependencies: { a: '^1.0.0' } }, 'node_modules/a': { version: '1.0.0', dependencies: { b: '^1.0.0', c: '^1.0.0' } }, 'node_modules/b': { version: '1.0.0', dependencies: { minimist: '^1.2.0' } }, 'node_modules/minimist': { version: v }, 'node_modules/c': { version: '1.0.0', dependencies: { minimist: '0.0.8' } }, 'node_modules/c/node_modules/minimist': { version: '0.0.8' } })
    const mm = { package: 'minimist', version: '1.2.0', target: '1.2.6', direct: false }
    assert.equal(closedIn(tree('1.2.0'), tree('1.2.8'), mm), true)
    assert.equal(closedIn(tree('1.2.0'), tree('1.2.3'), mm), false)
  })

  it('a copy of another site below the target under the same root does not keep the site open (pnpm, yarn)', () => {
    const pnpm = (v) => parseLock('pnpm', ["lockfileVersion: '6.0'", '', 'dependencies:', '  a:', '    specifier: ^1.0.0', '    version: 1.0.0', '', 'packages:', '', '  /a@1.0.0:', '    dependencies:', '      b: 1.0.0', '      c: 1.0.0', '', '  /b@1.0.0:', '    dependencies:', `      minimist: ${v}`, '', '  /c@1.0.0:', '    dependencies:', '      minimist: 0.0.8', '', `  /minimist@${v}:`, '    dev: false', '', '  /minimist@0.0.8:', '    dev: false', ''].join('\n'))
    const yarn = (v) => parseLock('yarn', ['"app@workspace:.":', '  version: 0.0.0-use.local', '  dependencies:', '    a: "npm:^1.0.0"', '', '"a@npm:^1.0.0":', '  version: 1.0.0', '  dependencies:', '    b: "npm:^1.0.0"', '    c: "npm:^1.0.0"', '', '"b@npm:^1.0.0":', '  version: 1.0.0', '  dependencies:', '    minimist: "npm:^1.2.0"', '', '"c@npm:^1.0.0":', '  version: 1.0.0', '  dependencies:', '    minimist: "npm:0.0.8"', '', '"minimist@npm:^1.2.0":', `  version: ${v}`, '', '"minimist@npm:0.0.8":', '  version: 0.0.8', ''].join('\n'))
    const mm = { package: 'minimist', version: '1.2.0', target: '1.2.6', direct: false }
    for (const lock of [pnpm, yarn]) {
      assert.equal(closedIn(lock('1.2.0'), lock('1.2.8'), mm), true)
      assert.equal(closedIn(lock('1.2.0'), lock('1.2.3'), mm), false)
    }
  })

  it('a transitive site that the lock still holds, or moved below the target, is open', () => {
    assert.equal(closedIn(npm(BEFORE), npm(BEFORE), site), false)
    assert.equal(closedIn(npm(BEFORE), after({ 'node_modules/a/node_modules/qs': { version: '1.0.2' } }), site), false)
    assert.equal(closedIn(parseLock('npm', ''), parseLock('npm', ''), site), false)
  })

  // A real yarn 4.5.0 case (review finding 1): the root pins lodash 4.17.15 and async 2.6.4 takes
  // ^4.17.14, which shares the root's block. `yarn add lodash@4.17.20` moves the root descriptor
  // only; the async copy stays 4.17.15 and is its own transitive site.
  const yarnLodash = (root, blocks) => parseLock('yarn', ['__metadata:', '  version: 8', '', '"app@workspace:.":', '  version: 0.0.0-use.local', '  dependencies:', '    async: "npm:2.6.4"', `    lodash: "npm:${root}"`, '', '"async@npm:2.6.4":', '  version: 2.6.4', '  dependencies:', '    lodash: "npm:^4.17.14"', '', ...blocks, ''].join('\n'))
  const yBefore = yarnLodash('4.17.15', ['"lodash@npm:4.17.15, lodash@npm:^4.17.14":', '  version: 4.17.15'])
  const yAfter = yarnLodash('4.17.20', ['"lodash@npm:4.17.20":', '  version: 4.17.20', '', '"lodash@npm:^4.17.14":', '  version: 4.17.15'])

  it('a direct bump is closed on the root copy, though a transitive copy keeps the old version (finding 1)', () => {
    const direct = { package: 'lodash', version: '4.17.15', target: '4.17.20', direct: true }
    assert.equal(closedIn(yBefore, yAfter, direct), true)
    assert.equal(closedIn(yBefore, yBefore, direct), false)
    assert.equal(closedIn(yBefore, yAfter, { ...direct, direct: false }), false)
  })

  it('pnpm: the root importer and the ancestors give the versions', () => {
    const pnpm = (rootV, mkdirpDep) => parseLock('pnpm', ["lockfileVersion: '6.0'", '', 'dependencies:', '  mkdirp:', '    specifier: 0.5.1', `    version: ${rootV}`, '', 'packages:', '', `  /mkdirp@${rootV}:`, '    dependencies:', `      minimist: ${mkdirpDep}`, '', `  /minimist@${mkdirpDep}:`, '    dev: false', ''].join('\n'))
    const mm = { package: 'minimist', version: '0.0.8', target: '0.2.4', direct: false }
    assert.equal(closedIn(pnpm('0.5.1', '0.0.8'), pnpm('0.5.6', '1.2.8'), mm), true)
    assert.equal(closedIn(pnpm('0.5.1', '0.0.8'), pnpm('0.5.1', '0.0.8'), mm), false)
  })
})
