// lib/deps/semver.mjs: precedence, the kind of a step, the lowest fixed version of an OSV range.
import { describe, it, test } from 'node:test'
import assert from 'node:assert/strict'
import { affects, compare, kindOf, lowestFixed, parse, satisfies } from '../lib/deps/semver.mjs'

test('compare orders by semver 2.0 precedence', () => {
  assert.equal(compare('1.2.3', '1.10.0'), -1)
  assert.equal(compare('1.0.0-rc.1', '1.0.0'), -1)
  assert.equal(compare('v2.0.0', '2.0.0'), 0)
  assert.equal(compare('1.0.0-alpha.2', '1.0.0-alpha.10'), -1)
  assert.equal(compare('1.0.0-alpha', '1.0.0-alpha.1'), -1)
})

test('parse drops build metadata and refuses a non-version', () => {
  assert.deepEqual(parse('v1.2.3-rc.1+build.5'), { major: 1, minor: 2, patch: 3, pre: ['rc', '1'] })
  assert.equal(parse('latest'), null)
})

test('kindOf names the step, and a 0.x minor step is major', () => {
  assert.equal(kindOf('1.2.3', '1.2.9'), 'patch')
  assert.equal(kindOf('1.2.3', '1.4.0'), 'minor')
  assert.equal(kindOf('1.2.3', '2.0.1'), 'major')
  assert.equal(kindOf('0.3.1', '0.4.0'), 'major')
  assert.equal(kindOf('0.0.3', '0.0.4'), 'major')
  assert.equal(kindOf('0.3.1', '0.3.2'), 'patch')
})

test('lowestFixed picks the fix of the range that holds the installed version', () => {
  assert.equal(lowestFixed('4.17.15', [{ introduced: '0' }, { fixed: '4.17.21' }]), '4.17.21')
  const two = [{ introduced: '0' }, { fixed: '1.2.6' }, { introduced: '1.3.0' }, { fixed: '1.3.2' }]
  assert.equal(lowestFixed('1.3.0', two), '1.3.2')
  assert.equal(lowestFixed('1.2.0', two), '1.2.6')
  assert.equal(lowestFixed('1.2.7', two), null)
  assert.equal(lowestFixed('1.0.0', [{ introduced: '0' }, { last_affected: '2.0.0' }]), null)
})

test('affects reads an OSV range: fixed excluded, last_affected included, an open interval stays open (N1)', () => {
  const lodash = [{ introduced: '4.17.23' }, { fixed: '4.18.1' }]
  assert.equal(affects('4.18.0', lodash), true)
  assert.equal(affects('4.18.1', lodash), false)
  assert.equal(affects('4.17.22', lodash), false)
  assert.equal(affects('1.0.0', [{ introduced: '0' }, { last_affected: '1.0.0' }]), true)
  assert.equal(affects('1.0.1', [{ introduced: '0' }, { last_affected: '1.0.0' }]), false)
  assert.equal(affects('9.9.9', [{ introduced: '2.0.0' }]), true)
  assert.equal(affects('1.9.9', [{ introduced: '2.0.0' }]), false)
  assert.equal(affects('1.3.1', [{ introduced: '0' }, { fixed: '1.2.6' }, { introduced: '1.3.0' }, { fixed: '1.3.2' }]), true)
  assert.equal(affects('1.2.9', [{ introduced: '0' }, { fixed: '1.2.6' }, { introduced: '1.3.0' }, { fixed: '1.3.2' }]), false)
})

// F4: the OSV schema recommends sorted events but does not require them; its reference
// pseudocode sorts them, and a version at or above every `limit` is outside the range.
test('affects and lowestFixed sort the events and honor limit, as the OSV reference pseudocode does (F4)', () => {
  const unsorted = [{ fixed: '1.3.2' }, { introduced: '1.3.0' }, { fixed: '1.2.6' }, { introduced: '0' }]
  assert.equal(affects('1.3.1', unsorted), true)
  assert.equal(affects('1.2.9', unsorted), false)
  assert.equal(affects('1.0.0', unsorted), true)
  assert.equal(lowestFixed('1.3.0', unsorted), '1.3.2')
  assert.equal(lowestFixed('1.0.0', unsorted), '1.2.6')
  assert.equal(lowestFixed('1.2.7', unsorted), null)
  const limited = [{ introduced: '0' }, { limit: '2.0.0' }]
  assert.equal(affects('1.9.9', limited), true)
  assert.equal(affects('2.0.0', limited), false)
  assert.equal(affects('3.0.0', [{ introduced: '0' }, { limit: '2.0.0' }, { limit: '4.0.0' }]), true)
  assert.equal(affects('5.0.0', [{ introduced: '0' }, { limit: '*' }]), true)
  assert.equal(lowestFixed('2.1.0', [{ introduced: '0' }, { fixed: '3.0.0' }, { limit: '2.0.0' }]), null)
})

describe('satisfies (Ru4, finding 8)', () => {
  it('reads comparators, x-ranges, stars, hyphens, carets, tildes and ||', () => {
    const yes = [['1.2.3', '>=1.0.0'], ['1.2.3', '1.x'], ['1.2.3', '1.2.x'], ['1.2.3', '*'], ['1.2.3', ''], ['1.2.3', 'x'], ['1.2.3', '1'], ['1.2.3', '>1.2.2 <2'], ['1.2.3', '1.0.0 - 1.2.3'], ['1.2.3', '1.0 - 1.2'], ['1.2.3', '^1.0.0'], ['0.2.5', '^0.2.1'], ['1.2.9', '~1.2.0'], ['2.0.0', '<1 || >=2'], ['1.2.3', '=1.2.3'], ['1.2.3', '<=1.2.3']]
    const no = [['2.0.0', '1.x'], ['1.3.0', '1.2.x'], ['1.2.3', '<1.2.3'], ['0.3.0', '^0.2.1'], ['1.3.0', '~1.2.0'], ['1.5.0', '<1 || >=2'], ['1.2.4', '1.0.0 - 1.2.3'], ['1.2.3', 'latest'], ['1.2.3', 'npm:other@1']]
    for (const [v, r] of yes) assert.equal(satisfies(v, r), true, `${v} ${r}`)
    for (const [v, r] of no) assert.equal(satisfies(v, r), false, `${v} ${r}`)
  })
})
