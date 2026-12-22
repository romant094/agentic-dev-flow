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

describe('closedIn (Ru2)', () => {
  const lockOf = (...versions) => ({ versions: () => new Set(versions) })
  const site = { package: 'minimist', version: '0.0.8', target: '0.2.4' }

  it('closed when the site version is gone and every new copy is the target or newer', () => {
    assert.equal(closedIn(lockOf('0.0.8', '1.2.8'), lockOf('0.2.4', '1.2.8'), site), true)
    assert.equal(closedIn(lockOf('0.0.8'), lockOf('1.2.8'), site), true)
    assert.equal(closedIn(lockOf('0.0.8'), lockOf(), site), true)
    // Two sites of one package in one batch: 0.0.8 -> 0.2.4 and 1.2.0 -> 1.2.6.
    assert.equal(closedIn(lockOf('0.0.8', '1.2.0'), lockOf('0.2.4', '1.2.6'), { package: 'minimist', version: '1.2.0', target: '1.2.6' }), true)
  })

  it('open when the lock still holds the site, the new copy is below the target, or the lock never held it', () => {
    assert.equal(closedIn(lockOf('0.0.8'), lockOf('0.0.8'), site), false)
    assert.equal(closedIn(lockOf('0.0.8'), lockOf('0.0.10'), site), false)
    assert.equal(closedIn(lockOf(), lockOf(), site), false)
  })
})
