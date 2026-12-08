// workspace.mjs group-merge with the merge review's package, and group-finish.
import { strict as assert } from 'node:assert'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { recordDispatch, recordReply } from '../lib/attempts.mjs'
import { addGroup, groupState, listGroups, mergeGroup } from '../lib/groups.mjs'
import { appendScripted } from '../lib/ledger.mjs'
import { run } from '../workspace.mjs'
import { commitIn, git, host, superpowersHome } from './git-host.mjs'

const PLAN = '# Plan\n\n### Task 1: one\n'
const GRAPH_PLAN = [
  '# Plan',
  '',
  '## Execution Graph',
  '',
  '| Group | Tasks | Files | Wave |',
  '|---|---|---|---|',
  '| A | 1 | x | 1 |',
  '| B | 2, 3 | x | 1 |',
  '',
  ...[1, 2, 3].flatMap((n) => [`### Task ${n}: task ${n}`, '', '**Level:** integration', ''])
].join('\n')

// A clean review of `subject`, recorded as dispatch.mjs reply records it.
const clean = (change, name, subject) =>
  recordReply(change, 'add-x', { name, file: `${name}.json`, result: { subject, findings: [], open: [], toRule: [], deferred: [], unverifiable: [], result: 'clean' } })

test('group-merge returns the merge commit, its first parent and the package between them', () => {
  const { change } = host({ 'plan.md': PLAN })
  const home = superpowersHome()
  const group = addGroup(change, { change: 'add-x', group: 1 })
  commitIn(group.root, 'g1.txt', 'one\n')
  const before = git(change, 'rev-parse', 'HEAD')
  const out = run(['group-merge', '--change', 'add-x', '--group', '1', '--root', change, '--home', home])
  assert.equal(out.merged, true)
  assert.equal(out.already, false)
  assert.equal(out.firstParent, before)
  assert.equal(out.mergeCommit, git(change, 'rev-parse', 'HEAD'))
  assert.equal(out.package.ok, true, out.package.error)
  assert.equal(out.package.file, join(change, `.superpowers/sdd/add-x/review-${before.slice(0, 7)}..${out.mergeCommit.slice(0, 7)}.diff`))
  assert.match(readFileSync(out.package.file, 'utf8'), /g1\.txt/)
  const again = run(['group-merge', '--change', 'add-x', '--group', '1', '--root', change, '--home', home])
  assert.deepEqual([again.already, again.mergeCommit, again.firstParent], [true, out.mergeCommit, before])
})

test('after a conflict the resolver commits, and a second group-merge reports that merge', () => {
  const { change } = host({ 'plan.md': PLAN })
  const one = addGroup(change, { change: 'add-x', group: 1 })
  const two = addGroup(change, { change: 'add-x', group: 2 })
  commitIn(one.root, 'a.txt', 'one\n')
  commitIn(two.root, 'a.txt', 'two\n')
  mergeGroup(change, { change: 'add-x', group: 1 })
  const firstParent = git(change, 'rev-parse', 'HEAD')
  assert.equal(mergeGroup(change, { change: 'add-x', group: 2 }).merged, false)
  assert.throws(() => mergeGroup(change, { change: 'add-x', group: 2 }), /merge is in progress/)
  writeFileSync(join(change, 'a.txt'), 'both\n')
  git(change, 'add', 'a.txt')
  git(change, 'commit', '-q', '--no-edit')
  const done = run(['group-merge', '--change', 'add-x', '--group', '2', '--root', change, '--home', superpowersHome()])
  assert.deepEqual([done.merged, done.already, done.firstParent, done.mergeCommit], [true, true, firstParent, git(change, 'rev-parse', 'HEAD')])
  assert.equal(done.package.ok, true)
})

test('a package that cannot be cut leaves the merge standing and says why', () => {
  const { change } = host({ 'plan.md': PLAN })
  const group = addGroup(change, { change: 'add-x', group: 1 })
  commitIn(group.root, 'g1.txt', 'one\n')
  const out = run(['group-merge', '--change', 'add-x', '--group', '1', '--root', change, '--home', join(superpowersHome(), 'none')])
  assert.equal(out.merged, true)
  assert.equal(out.package.ok, false)
  assert.match(out.package.error, /not installed/)
})

test('group-finish removes the merged group and pushes through the forge role, none with no provider', () => {
  const { root, change } = host({ 'plan.md': GRAPH_PLAN })
  const group = addGroup(change, { change: 'add-x', group: 1 })
  commitIn(group.root, 'g1.txt', 'one\n')
  assert.throws(() => run(['group-finish', '--change', 'add-x', '--group', '1', '--root', change]), /not merged/)
  mergeGroup(change, { change: 'add-x', group: 1 })
  clean(change, 'T1 review', 'T1')
  const out = run(['group-finish', '--change', 'add-x', '--group', '1', '--root', change])
  const { teardown, ...removed } = out.removed
  assert.deepEqual(removed, { removed: join(root, '.claude/worktrees/add-x--group-1'), branch: 'feat/add-x--group-1' })
  assert.equal(teardown.state, 'none')
  assert.deepEqual(out.push, { state: 'none' })
  assert.equal(existsSync(group.root), false)
  assert.deepEqual(listGroups(change, 'add-x'), [])
  const kept = JSON.parse(readFileSync(join(change, '.superpowers/sdd/add-x/push.json'), 'utf8'))
  assert.deepEqual([kept.state, kept.group, kept.branch], ['none', 1, 'feat/add-x'])
  assert.deepEqual(groupState(change, 'add-x')(1), { merged: true, kept: false })
  assert.deepEqual(groupState(change, 'add-x')(2), { merged: false, kept: false })
})

test('group-merge says whether the merge needs its review; a one-task group with a clean loop and no resolver skips it (#31)', () => {
  const home = superpowersHome()
  const merge = (change, n) => run(['group-merge', '--change', 'add-x', '--group', String(n), '--root', change, '--home', home])
  const { change } = host({ 'plan.md': GRAPH_PLAN })
  const two = addGroup(change, { change: 'add-x', group: 2 })
  const one = addGroup(change, { change: 'add-x', group: 1 })
  commitIn(two.root, 'g2.txt', 'two\n')
  commitIn(one.root, 'g1.txt', 'one\n')
  const b = merge(change, 2)
  assert.deepEqual([b.merged, b.mergeReview, b.reason], [true, 'required', 'group B has 2 tasks'])
  assert.equal(b.package.ok, true, b.package.error)
  const a = merge(change, 1)
  assert.deepEqual([a.mergeReview, a.reason], ['required', "T1's review loop is not clean"])

  const second = host({ 'plan.md': GRAPH_PLAN }).change
  commitIn(addGroup(second, { change: 'add-x', group: 1 }).root, 'g1.txt', 'one\n')
  addGroup(second, { change: 'add-x', group: 2 })
  clean(second, 'T1 review', 'T1')
  const skipped = merge(second, 1)
  assert.deepEqual([skipped.merged, skipped.mergeReview, skipped.reason], [true, 'skip', 'group A has one task, T1, whose review loop is clean, and no resolver fix A is recorded'])
  assert.equal(skipped.package, undefined)
  const nothing = merge(second, 2)
  assert.deepEqual([nothing.empty, nothing.mergeReview, nothing.reason, nothing.package], [true, 'skip', 'the group committed nothing: there is nothing to review', undefined])

  const third = host({ 'plan.md': GRAPH_PLAN }).change
  commitIn(addGroup(third, { change: 'add-x', group: 1 }).root, 'g1.txt', 'one\n')
  clean(third, 'T1 review', 'T1')
  recordDispatch(third, 'add-x', 'fix A')
  const resolved = merge(third, 1)
  assert.deepEqual([resolved.mergeReview, resolved.reason], ['required', 'a resolver fix A is recorded'])
  assert.equal(resolved.package.ok, true, resolved.package.error)

  const final = host({ 'plan.md': GRAPH_PLAN }).change
  appendScripted(final, 'add-x', 'review-mode', { mode: 'final-only', source: 'settings' })
  commitIn(addGroup(final, { change: 'add-x', group: 2 }).root, 'g2.txt', 'two\n')
  const mode = merge(final, 2)
  assert.deepEqual([mode.mergeReview, mode.reason, mode.package], ['skip', 'review mode final-only: the final review reads every merge', undefined])
})

test('group-finish refuses a required merge review whose loop is not clean, and finishes once it is', () => {
  const finish = (change, n) => run(['group-finish', '--change', 'add-x', '--group', String(n), '--root', change])
  const { change } = host({ 'plan.md': GRAPH_PLAN })
  const group = addGroup(change, { change: 'add-x', group: 2 })
  commitIn(group.root, 'g2.txt', 'two\n')
  mergeGroup(change, { change: 'add-x', group: 2 })
  assert.throws(() => finish(change, 2), /group B is not finished: its merge review is required \(group B has 2 tasks\), and no accepted review of B is recorded/)
  assert.equal(existsSync(group.root), true)
  assert.deepEqual(listGroups(change, 'add-x'), [{ group: 2, root: group.root }])
  clean(change, 'merge-review B', 'B')
  assert.equal(finish(change, 2).removed.removed, group.root)
  assert.equal(existsSync(group.root), false)

  const final = host({ 'plan.md': GRAPH_PLAN }).change
  appendScripted(final, 'add-x', 'review-mode', { mode: 'final-only', source: 'settings' })
  const g2 = addGroup(final, { change: 'add-x', group: 2 })
  commitIn(g2.root, 'g2.txt', 'two\n')
  mergeGroup(final, { change: 'add-x', group: 2 })
  assert.equal(finish(final, 2).removed.removed, g2.root)

  const bare = host({ 'plan.md': PLAN }).change
  commitIn(addGroup(bare, { change: 'add-x', group: 1 }).root, 'g1.txt', 'one\n')
  mergeGroup(bare, { change: 'add-x', group: 1 })
  assert.throws(() => finish(bare, 1), /group 1 is not finished: group 1 is not in the plan's Execution Graph/)
})

test('a merge whose review rule cannot be read stands, and the error names the merge commit and the rerun', () => {
  const { change } = host({ 'plan.md': GRAPH_PLAN })
  commitIn(addGroup(change, { change: 'add-x', group: 1 }).root, 'g1.txt', 'one\n')
  const ledger = join(change, '.superpowers/sdd/add-x/ledger.jsonl')
  mkdirSync(dirname(ledger), { recursive: true })
  writeFileSync(ledger, 'not json\n')
  let message = ''
  try {
    mergeGroup(change, { change: 'add-x', group: 1 })
  } catch (error) {
    message = error.message
  }
  const head = git(change, 'rev-parse', 'HEAD')
  assert.equal(git(change, 'log', '-1', '--format=%s'), "Merge branch 'feat/add-x--group-1' into feat/add-x")
  assert.match(message, new RegExp(`^feat/add-x--group-1 is merged into feat/add-x as ${head}, but whether the merge needs its review could not be read \\(.+\\); run group-merge again once fixed$`))
  writeFileSync(ledger, '')
  const again = mergeGroup(change, { change: 'add-x', group: 1 })
  assert.deepEqual([again.already, again.mergeCommit, again.mergeReview], [true, head, 'required'])
})

test('group-finish of a group that committed nothing passes with no review', () => {
  const { change } = host({ 'plan.md': GRAPH_PLAN })
  const group = addGroup(change, { change: 'add-x', group: 2 })
  const merged = mergeGroup(change, { change: 'add-x', group: 2 })
  assert.deepEqual([merged.empty, merged.mergeReview], [true, 'skip'])
  const out = run(['group-finish', '--change', 'add-x', '--group', '2', '--root', change])
  assert.equal(out.removed.removed, group.root)
  assert.equal(existsSync(group.root), false)
})

test('group-finish refuses a recorded merge review whose loop is not clean, whatever the rule says', () => {
  const finish = (change, n) => run(['group-finish', '--change', 'add-x', '--group', String(n), '--root', change])
  const { change } = host({ 'plan.md': GRAPH_PLAN })
  const group = addGroup(change, { change: 'add-x', group: 1 })
  commitIn(group.root, 'g1.txt', 'one\n')
  clean(change, 'T1 review', 'T1')
  assert.equal(mergeGroup(change, { change: 'add-x', group: 1 }).mergeReview, 'skip')
  // A merge review that ran anyway, as an apply started before the rule does, left F1 open.
  const finding = { id: 'F1', severity: 'important', category: 'correctness', file: 'g1.txt', line: 1, title: 'A wrong value', body: 'The value is wrong.' }
  recordReply(change, 'add-x', { name: 'merge-review A', file: 'merge-review-A.json', result: { subject: 'A', findings: [finding], open: ['F1'], toRule: [], deferred: [], unverifiable: [], result: 'fix' } })
  assert.throws(() => finish(change, 1), /group A is not finished: a merge review of A is recorded, and A is not clean \(open F1\)/)
  assert.equal(existsSync(group.root), true)
  const reReview = { subject: 'A', previous: [{ id: 'F1', status: 'addressed' }], addressed: ['F1'], findings: [], open: [], toRule: [], deferred: [], outOfScope: [], result: 'clean' }
  recordReply(change, 'add-x', { name: 're-review A r1', file: 're-review-A-r1.json', result: reReview })
  assert.equal(finish(change, 1).removed.removed, group.root)
})
