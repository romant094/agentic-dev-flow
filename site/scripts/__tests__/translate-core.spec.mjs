import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fromMarked, hash, toMarked } from '../../src/translate/core.mjs'

const nodes = [
  { t: 'text', v: 'Run ' },
  { t: 'atom', id: 0 },
  { t: 'text', v: ', then read ' },
  { t: 'wrap', id: 1, children: [{ t: 'text', v: 'the ' }, { t: 'wrap', id: 2, children: [{ t: 'text', v: 'guide' }] }] },
  { t: 'text', v: '.' },
]
const ids = { atoms: new Set([0]), wraps: new Set([1, 2]) }

test('toMarked writes atoms and wraps as markers', () => {
  assert.equal(toMarked(nodes), 'Run ⟦0⟧, then read ⟦1⟧the ⟦2⟧guide⟦/2⟧⟦/1⟧.')
})

test('fromMarked reads back the same tree', () => {
  assert.deepEqual(fromMarked(toMarked(nodes), ids), nodes)
})

test('fromMarked reads a reordered translation', () => {
  const out = fromMarked('Прочти ⟦1⟧⟦2⟧гайд⟦/2⟧⟦/1⟧ после ⟦0⟧.', ids)
  assert.deepEqual(out, [
    { t: 'text', v: 'Прочти ' },
    { t: 'wrap', id: 1, children: [{ t: 'wrap', id: 2, children: [{ t: 'text', v: 'гайд' }] }] },
    { t: 'text', v: ' после ' },
    { t: 'atom', id: 0 },
    { t: 'text', v: '.' },
  ])
})

test('fromMarked refuses a lost marker', () => {
  assert.equal(fromMarked('Run, then read ⟦1⟧the ⟦2⟧guide⟦/2⟧⟦/1⟧.', ids), null)
})

test('fromMarked refuses a doubled marker', () => {
  assert.equal(fromMarked('⟦0⟧ ⟦0⟧ ⟦1⟧⟦2⟧x⟦/2⟧⟦/1⟧', ids), null)
})

test('fromMarked refuses crossed or unclosed wraps', () => {
  assert.equal(fromMarked('⟦0⟧ ⟦1⟧⟦2⟧x⟦/1⟧⟦/2⟧', ids), null)
  assert.equal(fromMarked('⟦0⟧ ⟦1⟧⟦2⟧x⟦/2⟧', ids), null)
})

test('fromMarked refuses an atom closed like a wrap and an unknown id', () => {
  assert.equal(fromMarked('⟦0⟧x⟦/0⟧ ⟦1⟧⟦2⟧x⟦/2⟧⟦/1⟧', ids), null)
  assert.equal(fromMarked('⟦0⟧ ⟦1⟧⟦2⟧x⟦/2⟧⟦/1⟧ ⟦7⟧', ids), null)
})

test('fromMarked accepts markers with spaces a model adds inside', () => {
  assert.deepEqual(fromMarked('⟦ 0 ⟧', { atoms: new Set([0]), wraps: new Set() }), [{ t: 'atom', id: 0 }])
})

test('hash is stable and differs by text', () => {
  assert.equal(hash('abc'), hash('abc'))
  assert.notEqual(hash('abc'), hash('abd'))
  assert.match(hash(''), /^[0-9a-z]+$/)
})
