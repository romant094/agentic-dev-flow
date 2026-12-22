// Covers status.mjs through `deps.mjs status`, and the records it reads: converge-r<n>.json and
// the rescanRound of apply-rulings-<n>.json.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run } from '../deps.mjs'
import { host } from './git-host.mjs'

const write = (path, value) => (mkdirSync(join(path, '..'), { recursive: true }), writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value)))
const PASS = { build: { status: 0 }, tests: { status: 0 } }

// `files` are record names under adf/changes/add-x/deps/; isolated is the sdd marker.
function audit(files, { isolated = true } = {}) {
  const { change } = host()
  if (isolated) write(join(change, '.superpowers/sdd/add-x/deps/isolated.json'), '{}')
  for (const [name, value] of Object.entries(files)) write(join(change, 'adf/changes/add-x/deps', name), value)
  return change
}
const at = (change) => run(['status', '--change', 'add-x', '--root', change])
const conv = (round, next) => ({ round, next, open: [], closed: [], introduced: [] })

describe('deps.mjs status', () => {
  it('no isolated.json is isolate', async () => {
    assert.deepEqual(await at(audit({}, { isolated: false })), { ok: true, step: 'isolate', round: null, scanRound: 1 })
  })

  it('isolated with no passing baseline is baseline', async () => {
    assert.equal((await at(audit({}))).step, 'baseline')
    assert.equal((await at(audit({ 'baseline.json': { build: { status: 1 }, tests: null } }))).step, 'baseline')
  })

  it('a passing baseline and no scan is scan of round 1', async () => {
    assert.deepEqual(await at(audit({ 'baseline.json': PASS })), { ok: true, step: 'scan', round: 1, scanRound: 1 })
  })

  it('a stop after scan before plan is plan', async () => {
    assert.deepEqual(await at(audit({ 'baseline.json': PASS, 'scan-r1.json': {} })), { ok: true, step: 'plan', round: 1, scanRound: 2 })
  })

  it('a stop after plan before apply is apply', async () => {
    assert.equal((await at(audit({ 'baseline.json': PASS, 'scan-r1.json': {}, 'plan-r1.json': {} }))).step, 'apply')
  })

  it('apply done and no next scan is the scan after the round, then converge of the round', async () => {
    assert.deepEqual(await at(audit({ 'baseline.json': PASS, 'scan-r1.json': {}, 'plan-r1.json': {}, 'apply-r1.json': {} })), { ok: true, step: 'scan', round: 1, scanRound: 2 })
  })

  it('both scans and no converge is converge', async () => {
    const out = await at(audit({ 'baseline.json': PASS, 'scan-r1.json': {}, 'plan-r1.json': {}, 'apply-r1.json': {}, 'scan-r2.json': {} }))
    assert.deepEqual(out, { ok: true, step: 'converge', round: 1, scanRound: 3 })
  })

  it('converge round continues with the plan of the next round', async () => {
    const base = { 'baseline.json': PASS, 'scan-r1.json': {}, 'plan-r1.json': {}, 'apply-r1.json': {}, 'scan-r2.json': {}, 'converge-r1.json': conv(1, 'round') }
    assert.deepEqual(await at(audit(base)), { ok: true, step: 'plan', round: 2, scanRound: 3 })
  })

  it('converge done is review', async () => {
    assert.equal((await at(audit({ 'baseline.json': PASS, 'scan-r1.json': {}, 'scan-r2.json': {}, 'converge-r1.json': conv(1, 'done') }))).step, 'review')
  })

  describe('after a converge that went to the residual', () => {
    const gate = { round: 2, manager: 'npm', findings: [{ key: 'a@1.0.0#G', package: 'a', version: '1.0.0', ids: ['G'], class: 'runtime-high', gate: true }] }
    const REPLY = { items: [{ key: 'a@1.0.0' }] }
    const RULED = { rulings: [{ key: 'a@1.0.0', kind: 'debt', note: '' }] }
    const base = { 'baseline.json': PASS, 'scan-r1.json': gate, 'scan-r2.json': gate, 'converge-r1.json': conv(1, 'residual') }

    it('no open gate site is review', async () => {
      assert.equal((await at(audit({ ...base, 'scan-r2.json': { round: 2, findings: [] } }))).step, 'review')
    })
    it('no reply is residual', async () => assert.equal((await at(audit(base))).step, 'residual'))
    it('a checked reply and no ruling is decide', async () => assert.equal((await at(audit({ ...base, 'residual.json': REPLY }))).step, 'decide'))
    const MAJOR = { rulings: [{ key: 'a@1.0.0', kind: 'major', note: '', run: 0 }] }
    it('a fix ruling with no apply is rulings', async () => assert.equal((await at(audit({ ...base, 'residual.json': REPLY, 'decisions.json': MAJOR }))).step, 'rulings'))
    it('a debt ruling closes the site for the gate: review, no apply (Ru6, P13)', async () => {
      assert.equal((await at(audit({ ...base, 'residual.json': REPLY, 'decisions.json': RULED }))).step, 'review')
    })
    it('rulings carried out and no rescan is rescan', async () => {
      const out = await at(audit({ ...base, 'residual.json': REPLY, 'decisions.json': MAJOR, 'apply-rulings-1.json': { rescanRound: 3, good: ['a@1.0.0'], bad: [] } }))
      assert.deepEqual(out, { ok: true, step: 'rescan', round: null, scanRound: 3 })
    })
    it('a rescan with a gate site that has no ruling is residual again', async () => {
      const fresh = { round: 3, manager: 'npm', findings: [{ key: 'n@1.0.0#N', package: 'n', version: '1.0.0', ids: ['N'], class: 'runtime-high', gate: true }] }
      assert.equal((await at(audit({ ...base, 'residual.json': REPLY, 'decisions.json': MAJOR, 'apply-rulings-1.json': { rescanRound: 3, good: ['a@1.0.0'], bad: [] }, 'scan-r3.json': fresh }))).step, 'residual')
    })
    it('a partial failure of apply --rulings demands the rescan first, then a new decision on the failed keys', async () => {
      const partial = { rescanRound: 3, good: [], bad: [{ key: 'a@1.0.0', log: 'l' }] }
      const files = { ...base, 'residual.json': REPLY, 'decisions.json': MAJOR, 'apply-rulings-1.json': partial }
      assert.deepEqual(await at(audit(files)), { ok: true, step: 'rescan', round: null, scanRound: 3 })
      assert.equal((await at(audit({ ...files, 'scan-r3.json': gate }))).step, 'decide')
    })
    it('a fix ruling carried out whose rescan still has the gate finding is decide, as report says (Ru6, P8)', async () => {
      const files = { ...base, 'residual.json': REPLY, 'decisions.json': MAJOR, 'apply-rulings-1.json': { rescanRound: 3, good: ['a@1.0.0'], bad: [] }, 'scan-r3.json': gate }
      assert.equal((await at(audit(files))).step, 'decide')
    })
    it('a new ruling after a run waits for the next run; a debt ruling after a run is review', async () => {
      const files = { ...base, 'residual.json': REPLY, 'apply-rulings-1.json': { rescanRound: 3, good: [], bad: [{ key: 'a@1.0.0', why: 'lock unchanged' }] }, 'scan-r3.json': gate }
      assert.equal((await at(audit({ ...files, 'decisions.json': { rulings: [{ key: 'a@1.0.0', kind: 'override', note: '', run: 1 }] } }))).step, 'rulings')
      assert.equal((await at(audit({ ...files, 'decisions.json': { rulings: [{ key: 'a@1.0.0', kind: 'debt', note: '', run: 1 }] } }))).step, 'review')
    })
    it('the rescan done is review', async () => {
      assert.equal((await at(audit({ ...base, 'residual.json': REPLY, 'decisions.json': MAJOR, 'apply-rulings-1.json': { rescanRound: 3, good: ['a@1.0.0'], bad: [] }, 'scan-r3.json': {} }))).step, 'review')
    })
  })
})
