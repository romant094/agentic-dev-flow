import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  appendRecord,
  appendScripted,
  buildRecord,
  docEditsOf,
  ledgerPath,
  listRecords,
  parseFlags,
  readLedger,
  skillEditShas,
  unresolvedDebt
} from '../lib/ledger.mjs'
import { run } from '../ledger.mjs'
import { recordReviewMode, reviewModeOf } from '../lib/review-mode.mjs'
import { unplaced } from '../lib/archive.mjs'
import { readLedger as readMetricsLedger } from '../lib/metrics-records.mjs'

const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'ledger.mjs')
const host = () => mkdtempSync(join(tmpdir(), 'adf-ledger-'))
const now = '2026-10-01T10:00:00Z'

test('records a deviation with its rule and reason, numbered within its kind', () => {
  const r = buildRecord('deviation', { rule: 'wave-1 fan-out', reason: 'groups share a migration', task: '3' }, { now })
  assert.deepEqual(r, {
    id: 'deviation-1',
    kind: 'deviation',
    at: now,
    rule: 'wave-1 fan-out',
    reason: 'groups share a migration',
    task: '3'
  })
  const second = buildRecord('deviation', { rule: 'a', reason: 'b' }, { existing: [r, { id: 'debt-1', kind: 'debt' }], now })
  assert.equal(second.id, 'deviation-2')
})

test('refuses a record missing a field its kind requires, naming the field', () => {
  assert.throws(() => buildRecord('debt', { what: 'stubbed retry' }), /debt needs --reason/)
  assert.throws(() => buildRecord('deviation', { rule: 'x', reason: '   ' }), /needs --reason/)
})

test('refuses a field its kind does not take, instead of keeping prose it cannot place', () => {
  assert.throws(() => buildRecord('debt', { what: 'a', reason: 'b', note: 'c' }), /debt takes no --note; it takes --what, --reason, --task, --accepted/)
})

test('a ruling on a review finding names what the developer decided, dismissed or accepted', () => {
  const r = buildRecord('ruling', { finding: 'F3', as: 'dismissed', decision: 'the value is a constant' }, { now })
  assert.deepEqual([r.id, r.finding, r.as], ['ruling-1', 'F3', 'dismissed'])
  assert.throws(() => buildRecord('ruling', { finding: 'F3', as: 'fixed', decision: 'd' }), /--as must be one of: dismissed, accepted, fix/)
  assert.equal(buildRecord('ruling', { finding: 'F3', as: 'fix', decision: 'the null check is missing' }).as, 'fix')
  assert.throws(() => buildRecord('ruling', { check: 'review-slices', reason: 'r', as: 'accepted' }), /ruling takes no --as; it takes --check, --reason/)
  assert.throws(() => buildRecord('ruling', { finding: 'F3', decision: 'd', note: 'x' }), /ruling takes no --note; it takes --finding, --decision, --task/)
  assert.equal(buildRecord('ruling', { check: 'review-round-4', reason: 'one more' }).check, 'review-round-4')
})

test('a ruling on an apply loop or sweep item names its subject, an id of that subject and what it decides', () => {
  const r = buildRecord('ruling', { subject: 'T2', finding: 'F3', as: 'accepted', decision: 'the plan mandates it' }, { now })
  assert.deepEqual([r.subject, r.finding, r.as], ['T2', 'F3', 'accepted'])
  assert.equal(buildRecord('ruling', { subject: 'final', finding: 'U1', as: 'dismissed', decision: 'checked on the bench' }).finding, 'U1')
  assert.equal(buildRecord('ruling', { subject: 'B', finding: 'F1', as: 'fix', decision: 'the plan is wrong' }).as, 'fix')
  assert.equal(buildRecord('ruling', { subject: 'sweep', finding: 'S2', as: 'dismissed', decision: 'the wire format differs' }).finding, 'S2')
  // An apply round's sweep finding carries the round (#52).
  assert.equal(buildRecord('ruling', { subject: 'sweep', finding: 'R2-S1', as: 'dismissed', decision: 'kept' }).finding, 'R2-S1')
  assert.throws(() => buildRecord('ruling', { subject: 'sweep', finding: 'R2-S1', as: 'fix', decision: 'd' }), /consolidated/)
  assert.throws(() => buildRecord('ruling', { subject: 'T2', finding: 'R2-S1', as: 'accepted', decision: 'd' }), /--finding must be a finding id/)
  assert.throws(() => buildRecord('ruling', { subject: 'T2', finding: 'F3', decision: 'd' }), /ruling needs --as/)
  assert.throws(() => buildRecord('ruling', { subject: 'task 2', finding: 'F3', as: 'accepted', decision: 'd' }), /--subject must be T<n>, a group letter, final or sweep/)
  assert.throws(() => buildRecord('ruling', { subject: 'T2', finding: 'S1', as: 'accepted', decision: 'd' }), /--finding must be a finding id such as F3/)
  assert.throws(() => buildRecord('ruling', { subject: 'sweep', finding: 'X1', as: 'dismissed', decision: 'd' }), /a sweep finding id such as S2/)
  // The sweep's subject also holds its consolidation's review loop.
  assert.equal(buildRecord('ruling', { subject: 'sweep', finding: 'F1', as: 'fix', decision: 'the export breaks a caller' }).finding, 'F1')
  // An unverifiable item ruled fix enters the fix loop (#28); a sweep finding is consolidated.
  assert.equal(buildRecord('ruling', { subject: 'T2', finding: 'U1', as: 'fix', decision: 'check it with a test' }).as, 'fix')
  assert.throws(() => buildRecord('ruling', { subject: 'sweep', finding: 'S1', as: 'fix', decision: 'd' }), /consolidated/)
  assert.throws(() => buildRecord('ruling', { subject: 'T2', finding: 'F3', as: 'accepted', decision: 'd', check: 'x' }), /ruling takes no --subject/)
})

test('refuses an unknown kind and a task that is not a task number', () => {
  assert.throws(() => buildRecord('dispatch', {}), /unknown kind "dispatch"; one of: session, deviation, debt, ruling, handoff, resolve/)
  assert.throws(
    () => buildRecord('debt', { what: 'a', reason: 'b', task: 'Task three' }),
    /--task must be a task number/
  )
  assert.throws(() => buildRecord('debt', { what: 'a', reason: 'b', task: '1.2.3' }), /--task must be a task number/)
  assert.equal(buildRecord('debt', { what: 'a', reason: 'b', task: '2.10' }, { now }).task, '2.10')
})

test('ledger records CODEX_THREAD_ID in codex', () => {
  const root = mkdtempSync(join(tmpdir(), 'adf-ledger-codex-'))
  const { record } = appendRecord(root, 'c', 'session', { phase: 'apply' }, { env: { ADF_RUNTIME: 'codex', CODEX_THREAD_ID: 'thread-1', CLAUDE_CODE_SESSION_ID: 'claude-1' } })
  assert.equal(record.sessionId, 'thread-1')
  assert.throws(() => appendRecord(root, 'c', 'session', { phase: 'apply' }, { env: { ADF_RUNTIME: 'codex', CLAUDE_CODE_SESSION_ID: 'claude-1' } }), /CODEX_THREAD_ID/)
})

test('takes the session id from the environment, never from the caller', () => {
  assert.throws(() => buildRecord('session', { phase: 'apply' }), /CLAUDE_CODE_SESSION_ID/)
  assert.throws(() => buildRecord('session', { phase: 'apply', sessionId: 'typed' }, { sessionId: 'abc' }), /session takes no --sessionId/)
  const r = buildRecord('session', { phase: 'apply' }, { sessionId: 'abc', now })
  assert.equal(r.sessionId, 'abc')
  assert.equal(buildRecord('debt', { what: 'a', reason: 'b' }, { sessionId: 'abc', now }).sessionId, 'abc')
})

test('resolves only a debt record that exists, to one of the named destinations', () => {
  const debt = buildRecord('debt', { what: 'a', reason: 'b' }, { now })
  assert.throws(
    () => buildRecord('resolve', { debt: 'debt-9', as: 'tech-debt', where: 'x' }, { existing: [debt] }),
    /no debt record/
  )
  assert.throws(
    () => buildRecord('resolve', { debt: 'debt-1', as: 'later', where: 'x' }, { existing: [debt] }),
    /--as must be one of: tech-debt, adf-debt, follow-up, accepted/
  )
  const resolve = buildRecord(
    'resolve',
    { debt: 'debt-1', as: 'tech-debt', where: 'tracker/T-12' },
    { existing: [debt], now }
  )
  assert.deepEqual(unresolvedDebt([debt, resolve]), [])
  assert.deepEqual(unresolvedDebt([debt]), [debt])
})

test('a resolve record written before the rename, as flow-debt, still closes its debt everywhere it is read', () => {
  const root = host()
  const change = 'legacy'
  mkdirSync(dirname(ledgerPath(root, change)), { recursive: true })
  const debt = { id: 'debt-1', kind: 'debt', at: now, what: 'a', reason: 'b' }
  const resolve = { id: 'resolve-1', kind: 'resolve', at: now, debt: 'debt-1', as: 'flow-debt', where: 'adf ledger' }
  writeFileSync(ledgerPath(root, change), `${JSON.stringify(debt)}\n${JSON.stringify(resolve)}\n`)
  assert.deepEqual(run(['list', '--change', change, '--root', root]).records, [debt, resolve])
  assert.deepEqual(run(['list', '--change', change, '--unresolved-debt', '--root', root]).records, [])
  assert.deepEqual(unplaced([debt, resolve], [], change), [])
  const metrics = readMetricsLedger(root, change)
  assert.deepEqual(metrics.value.unresolvedDebt, [])
  assert.deepEqual(metrics.value.counts, { debt: 1, resolve: 1 })
  assert.equal(run(['debt', '--change', change, '--what', 'c', '--reason', 'd', '--root', root], { env: {} }).record.id, 'debt-2')
})

test('resolve --finding places a review finding: an F<n> id, a destination, and no debt beside it', () => {
  const record = buildRecord('resolve', { finding: 'F3', as: 'follow-up', where: 'change add-y' }, { now })
  assert.deepEqual(record, { id: 'resolve-1', kind: 'resolve', at: now, finding: 'F3', as: 'follow-up', where: 'change add-y' })
  assert.throws(() => buildRecord('resolve', { finding: 'debt-1', as: 'accepted', where: 'x' }), /--finding must be a review finding id such as F3/)
  assert.throws(() => buildRecord('resolve', { finding: 'F3', as: 'later', where: 'x' }), /--as must be one of/)
  assert.throws(() => buildRecord('resolve', { finding: 'F3', as: 'accepted' }), /resolve needs --where/)
  assert.throws(() => buildRecord('resolve', { finding: 'F3', debt: 'debt-1', as: 'accepted', where: 'x' }), /resolve takes no --debt; it takes --finding, --as, --where/)
  const debt = buildRecord('debt', { what: 'a', reason: 'b' }, { now })
  assert.deepEqual(unresolvedDebt([debt, record]), [debt])
  const root = host()
  const out = run(['resolve', '--change', 'c', '--finding', 'F1', '--as', 'accepted', '--where', 'the developer accepted it', '--root', root], { env: {} })
  assert.equal(out.record.finding, 'F1')
})

test('reads the ledger back line by line', () => {
  const text = `${JSON.stringify({ id: 'debt-1', kind: 'debt' })}\n\n${JSON.stringify({ id: 'session-1', kind: 'session' })}\n`
  assert.deepEqual(
    readLedger(text).map((r) => r.id),
    ['debt-1', 'session-1']
  )
  assert.throws(() => readLedger('not json\n'), SyntaxError)
})

test('parses --field value pairs and refuses a bare word or a flag without a value', () => {
  assert.deepEqual(parseFlags(['--what', 'a', '--reason', 'b']), { what: 'a', reason: 'b' })
  assert.throws(() => parseFlags(['what']), /unexpected argument "what"/)
  assert.throws(() => parseFlags(['--what']), /--what needs a value/)
  assert.throws(() => parseFlags(['--what', '--reason', 'b']), /--what needs a value/)
})

test('appends to .superpowers/sdd/<change>/ledger.jsonl under the root and lists it back', () => {
  const root = host()
  const { record, path } = appendRecord(root, 'add-thing', 'debt', { what: 'a', reason: 'b' }, { env: {}, now })
  assert.equal(path, join(root, '.superpowers', 'sdd', 'add-thing', 'ledger.jsonl'))
  assert.equal(readFileSync(path, 'utf8'), `${JSON.stringify(record)}\n`)
  assert.deepEqual(listRecords(root, 'add-thing'), [record])
  assert.deepEqual(listRecords(root, 'other'), [])
  appendRecord(root, 'add-thing', 'resolve', { debt: 'debt-1', as: 'accepted', where: 'review' }, { env: {}, now })
  assert.deepEqual(listRecords(root, 'add-thing', { unresolvedOnly: true }), [])
  assert.equal(listRecords(root, 'add-thing').length, 2)
})

test('a refused record leaves the ledger untouched', () => {
  const root = host()
  assert.throws(() => appendRecord(root, 'c', 'debt', { what: 'a' }, { env: {} }), /debt needs --reason/)
  assert.equal(existsSync(ledgerPath(root, 'c')), false)
})

test('run refuses a missing kind, a missing --change, and reads the session id from env', () => {
  const root = host()
  assert.throws(() => run([], { env: {} }), /a kind is required/)
  assert.throws(() => run(['debt', '--what', 'a', '--reason', 'b', '--root', root], { env: {} }), /--change is required/)
  assert.throws(() => run(['session', '--change', 'c', '--phase', 'apply', '--root', root], { env: {} }), /CLAUDE_CODE_SESSION_ID/)
  const out = run(['session', '--change', 'c', '--phase', 'apply', '--root', root], { env: { CLAUDE_CODE_SESSION_ID: 's1' } })
  assert.equal(out.record.sessionId, 's1')
  assert.equal(run(['list', '--change', 'c', '--repo', root], { env: {} }).records.length, 1)
  assert.deepEqual(run(['list', '--change', 'c'], { env: {}, cwd: root }).records.map((r) => r.id), ['session-1'])
})

test('the CLI prints JSON and exits 1 on a refusal', () => {
  const root = host()
  const call = (...args) => {
    try {
      return { code: 0, out: JSON.parse(execFileSync('node', [cli, ...args, '--root', root], { encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_SESSION_ID: '' } })) }
    } catch (error) {
      return { code: error.status, out: JSON.parse(error.stdout) }
    }
  }
  const ok = call('debt', '--change', 'c', '--what', 'a', '--reason', 'b', '--task', '2')
  assert.equal(ok.code, 0)
  assert.equal(ok.out.ok, true)
  assert.equal(ok.out.record.id, 'debt-1')
  assert.deepEqual(call('list', '--change', 'c', '--unresolved-debt').out.records.map((r) => r.id), ['debt-1'])
  for (const [args, reason] of [
    [['dispatch', '--change', 'c'], /unknown kind/],
    [['debt', '--change', 'c', '--what', 'a'], /debt needs --reason/],
    [['debt', '--change', 'c', '--what', 'a', '--reason', 'b', '--note', 'n'], /takes no --note/],
    [['debt', '--change', 'c', '--what', 'a', '--reason', 'b', '--task', 'three'], /--task must be a task number/],
    [['session', '--change', 'c', '--phase', 'apply'], /CLAUDE_CODE_SESSION_ID/],
    [['resolve', '--change', 'c', '--debt', 'debt-1', '--as', 'later', '--where', 'x'], /--as must be one of/],
    [['resolve', '--change', 'c', '--debt', 'debt-7', '--as', 'accepted', '--where', 'x'], /no debt record "debt-7"/],
    [['debt', 'stray', '--change', 'c'], /unexpected argument "stray"/],
    [['debt', '--what'], /--what needs a value/],
    [['debt', '--what', 'a', '--reason', 'b'], /--change is required/]
  ]) {
    const refused = call(...args)
    assert.equal(refused.code, 1, args.join(' '))
    assert.equal(refused.out.ok, false)
    assert.match(refused.out.error, reason)
    assert.match(refused.out.usage, /^Usage:/)
  }
  assert.equal(readLedger(readFileSync(ledgerPath(root, 'c'), 'utf8')).length, 1)
})

test('a malformed ledger line is refused, not skipped', () => {
  const root = host()
  mkdirSync(dirname(ledgerPath(root, 'c')), { recursive: true })
  writeFileSync(ledgerPath(root, 'c'), 'not json\n')
  assert.throws(() => run(['list', '--change', 'c', '--root', root], { env: {} }), SyntaxError)
})

test('a skill-edit record carries a commit sha and lists back for verify', () => {
  const root = host()
  const { record } = appendRecord(root, 'c', 'skill-edit', { sha: 'abc1234', message: 'docs(skills): x' }, { env: {}, now })
  assert.deepEqual(record, { id: 'skill-edit-1', kind: 'skill-edit', at: now, sha: 'abc1234', message: 'docs(skills): x' })
  assert.deepEqual(skillEditShas(listRecords(root, 'c')), ['abc1234'])
  assert.throws(() => buildRecord('skill-edit', {}), /skill-edit needs --sha/)
  assert.throws(() => buildRecord('skill-edit', { sha: 'abc1234', reason: 'r' }), /skill-edit takes no --reason/)
})

test('a doc-edit record carries the commit, the c4 reply and its files, and lists back for verify', () => {
  const root = host()
  const { record } = appendScripted(root, 'c', 'doc-edit', { sha: 'abc1234', reply: 'r.json', files: 'docs/a.md,lib/b.mjs' }, { env: {}, now })
  assert.deepEqual(record, { id: 'doc-edit-1', kind: 'doc-edit', at: now, sha: 'abc1234', reply: 'r.json', files: 'docs/a.md,lib/b.mjs' })
  assert.deepEqual(docEditsOf(listRecords(root, 'c')), [{ sha: 'abc1234', reply: 'r.json', files: ['docs/a.md', 'lib/b.mjs'] }])
  assert.throws(() => appendScripted(root, 'c', 'doc-edit', { sha: 'abc1234', reply: 'r.json' }, { env: {} }), /doc-edit needs files/)
})

test('a review-mode record carries the mode and its source', () => {
  const root = host()
  const { record } = appendScripted(root, 'c', 'review-mode', { mode: 'final-only', source: 'settings' }, { env: {}, now })
  assert.deepEqual(record, { id: 'review-mode-1', kind: 'review-mode', at: now, mode: 'final-only', source: 'settings' })
  assert.throws(() => appendScripted(root, 'c', 'review-mode', { mode: 'final-only' }, { env: {} }), /review-mode needs source/)
})

test('a recorded mode that is no review mode reads per-task, and a later preflight keeps the record', () => {
  const root = host()
  appendScripted(root, 'c', 'review-mode', { mode: 'lite', source: 'settings' }, { env: {}, now })
  assert.equal(reviewModeOf(root, 'c'), 'per-task')
  assert.deepEqual(recordReviewMode(root, 'c', { env: {} }), { mode: 'per-task', source: 'settings', recorded: false, id: 'review-mode-1' })
  assert.equal(listRecords(root, 'c').filter((r) => r.kind === 'review-mode').length, 1)
})
