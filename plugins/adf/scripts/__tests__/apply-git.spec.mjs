// Group worktrees, change resolution and the dispatch guard, against real git repositories.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setBranches } from '../lib/branches.mjs'
import { addBaseCheck, addGroup, baseCheckPath, groupState, listGroups, mergeGroup, removeBaseCheck, removeGroup } from '../lib/groups.mjs'
import { compare, roundPaths, snapshot } from '../lib/guard.mjs'
import { ignoreLocalDirs } from '../lib/host-files.mjs'
import { appendScripted } from '../lib/ledger.mjs'
import { initRegistry } from '../lib/registry.mjs'
import { findChanges } from '../lib/resolve.mjs'
import { loadSchema } from '../lib/schema.mjs'
import { create } from '../lib/workspace.mjs'
import { run as forge } from '../forge.mjs'
import { mergeBaseOf } from '../lib/ingest.mjs'
import { rangeCommits } from '../lib/plan.mjs'
import { runPlanSymbols } from '../lib/plan-symbols-repo.mjs'
import { changeBase } from '../lib/provision.mjs'
import { resolveRange } from '../lib/review.mjs'
import { changeBaseRef } from '../lib/specs.mjs'
import { sweepInputs } from '../lib/sweep.mjs'
import { resolveBase } from '../lib/verify.mjs'

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const schema = loadSchema()

// A host on develop with one change in its own worktree, holding a tasks file.
function host() {
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), 'adf-apply-'))), 'host')
  execFileSync('git', ['init', '-q', '-b', 'develop', root])
  git(root, 'config', 'user.email', 't@example.com')
  git(root, 'config', 'user.name', 'T')
  writeFileSync(join(root, 'a.txt'), 'a\n')
  initRegistry(root, '1.2')
  setBranches(root, { integration: 'develop', protected: [] })
  ignoreLocalDirs(root)
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'init')
  const made = create(root, { change: 'add-x', branch: 'feat/add-x', base: 'integration' })
  const dir = join(made.root, 'adf', 'changes', 'add-x')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'tasks.md'), '- [x] 1.1 a\n- [ ] 1.2 b\n')
  git(made.root, 'add', '.')
  git(made.root, 'commit', '-q', '-m', 'propose')
  return { root, change: made.root }
}

function commitIn(dir, file, text) {
  writeFileSync(join(dir, file), text)
  git(dir, 'add', file)
  git(dir, 'commit', '-q', '-m', file)
  return git(dir, 'rev-parse', 'HEAD')
}

test('find reads every checkout and reports the change where it lives', () => {
  const { root, change } = host()
  const { changes } = findChanges(root, schema)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].name, 'add-x')
  assert.equal(changes[0].root, change)
  assert.equal(changes[0].branch, 'feat/add-x')
  assert.equal(changes[0].main, false)
  assert.equal(changes[0].completedTasks, 1)
  assert.deepEqual(findChanges(root, schema).unresolved, [])
  addGroup(change, { change: 'add-x', group: 1 })
  assert.equal(findChanges(change, schema).changes.length, 1, 'a group worktree is not a change of its own')
})

test('a group is made from the change branch at the main checkout, merged and removed', () => {
  const { root, change } = host()
  const made = addGroup(change, { change: 'add-x', group: 1 })
  const { provision, ...where } = made
  assert.deepEqual(where, { root: join(root, '.claude/worktrees/add-x--group-1'), branch: 'feat/add-x--group-1', from: 'feat/add-x' })
  assert.deepEqual([provision.ok, provision.state], [true, 'none'], 'no provision plugin: nothing is provisioned')
  assert.deepEqual(listGroups(change, 'add-x'), [{ group: 1, root: made.root }])
  assert.throws(() => addGroup(change, { change: 'add-x', group: 1 }), /already has a worktree/)
  commitIn(made.root, 'g1.txt', 'one\n')
  assert.throws(() => removeGroup(change, { change: 'add-x', group: 1 }), /not merged/)
  const merged = mergeGroup(change, { change: 'add-x', group: 1 })
  assert.equal(merged.merged, true)
  assert.equal(existsSync(join(change, 'g1.txt')), true)
  const removed = removeGroup(change, { change: 'add-x', group: 1 })
  assert.deepEqual([removed.removed, removed.branch, removed.teardown.state], [made.root, 'feat/add-x--group-1', 'none'])
  assert.deepEqual(listGroups(change, 'add-x'), [])
  assert.throws(() => addGroup(change, { change: 'add-x', group: 0 }), /not a positive number/)
})

// #48: a group whose tasks commit nothing, such as a bench pass, merges as an empty merge commit.
test('a group with no commit of its own merges as an empty merge commit and counts as merged', () => {
  const { change } = host()
  const bench = addGroup(change, { change: 'add-x', group: 1 })
  const coded = addGroup(change, { change: 'add-x', group: 2 })
  commitIn(coded.root, 'g2.txt', 'two\n')
  assert.equal(mergeGroup(change, { change: 'add-x', group: 2 }).merged, true)
  const tree = git(change, 'rev-parse', 'HEAD^{tree}')
  const merged = mergeGroup(change, { change: 'add-x', group: 1 })
  assert.deepEqual([merged.merged, merged.empty, merged.already], [true, true, false])
  assert.equal(git(change, 'log', '-1', '--format=%s'), "Merge branch 'feat/add-x--group-1' into feat/add-x")
  assert.deepEqual([git(change, 'rev-parse', 'HEAD^{tree}'), merged.firstParent], [tree, git(change, 'rev-parse', 'HEAD^1')])
  assert.equal(git(change, 'status', '--porcelain', '--untracked-files=no'), '')
  assert.deepEqual(groupState(change, 'add-x')(1), { merged: true, kept: true })
  // Called again, it reports the same merge; then the group is removed like any merged group.
  assert.deepEqual([mergeGroup(change, { change: 'add-x', group: 1 }).already, mergeGroup(change, { change: 'add-x', group: 1 }).mergeCommit], [true, merged.mergeCommit])
  assert.equal(removeGroup(change, { change: 'add-x', group: 1 }).removed, bench.root)
  // A group branch fast-forwarded into the change branch by hand moved since it was made: refused.
  const hand = addGroup(change, { change: 'add-x', group: 3 })
  commitIn(hand.root, 'g3.txt', 'three\n')
  git(change, 'merge', '-q', '--ff-only', 'feat/add-x--group-3')
  assert.throws(() => mergeGroup(change, { change: 'add-x', group: 3 }), /without a merge commit/)
})

test('a group with no commits whose tip is HEAD gets an empty commit first, so its merge has two parents and counts as merged', () => {
  const { change } = host()
  const bench = addGroup(change, { change: 'add-x', group: 1 })
  const before = git(change, 'rev-parse', 'HEAD')
  const tree = git(change, 'rev-parse', 'HEAD^{tree}')
  const merged = mergeGroup(change, { change: 'add-x', group: 1 })
  assert.deepEqual([merged.merged, merged.empty, merged.already], [true, true, false])
  assert.equal(git(change, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, 3)
  assert.equal(git(change, 'log', '-1', '--format=%s', 'HEAD^2'), 'chore(adf): group 1 of add-x has no commits')
  assert.equal(git(change, 'rev-parse', 'HEAD^2^'), before)
  assert.equal(git(change, 'rev-parse', 'feat/add-x--group-1'), git(change, 'rev-parse', 'HEAD^2'))
  assert.equal(git(change, 'rev-parse', 'HEAD^{tree}'), tree)
  assert.equal(groupState(change, 'add-x')(1).merged, true)
  assert.equal(git(bench.root, 'status', '--porcelain'), '')
  const again = mergeGroup(change, { change: 'add-x', group: 1 })
  assert.deepEqual([again.already, again.empty, again.mergeCommit], [true, true, merged.mergeCommit])
  assert.equal(removeGroup(change, { change: 'add-x', group: 1 }).removed, bench.root)
})

test('a one-parent merge commit an earlier version made heals on a rerun of group-merge', () => {
  const { change } = host()
  addGroup(change, { change: 'add-x', group: 1 })
  const tip = git(change, 'rev-parse', 'HEAD')
  const x = git(change, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-p', 'HEAD', '-m', "Merge branch 'feat/add-x--group-1' into feat/add-x")
  git(change, 'merge', '-q', '--ff-only', x)
  assert.equal(groupState(change, 'add-x')(1).merged, false)
  const merged = mergeGroup(change, { change: 'add-x', group: 1 })
  assert.deepEqual([merged.merged, merged.empty], [true, true])
  assert.deepEqual(git(change, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1), [x, tip])
  assert.equal(groupState(change, 'add-x')(1).merged, true)
})

test('a conflicting merge lists the files and stays in progress for the resolver', () => {
  const { change } = host()
  const one = addGroup(change, { change: 'add-x', group: 1 })
  const two = addGroup(change, { change: 'add-x', group: 2 })
  commitIn(one.root, 'a.txt', 'one\n')
  commitIn(two.root, 'a.txt', 'two\n')
  assert.equal(mergeGroup(change, { change: 'add-x', group: 1 }).merged, true)
  const second = mergeGroup(change, { change: 'add-x', group: 2 })
  assert.deepEqual({ merged: second.merged, conflicts: second.conflicts }, { merged: false, conflicts: ['a.txt'] })
  assert.equal(existsSync(join(change, '.git')) && git(change, 'rev-parse', '-q', '--verify', 'MERGE_HEAD') !== '', true)
})

test('a conflict resolved by dropping all of the group is not empty, on the merge and on a rerun', () => {
  const { change } = host()
  const one = addGroup(change, { change: 'add-x', group: 1 })
  const two = addGroup(change, { change: 'add-x', group: 2 })
  commitIn(one.root, 'a.txt', 'one\n')
  commitIn(two.root, 'a.txt', 'two\n')
  mergeGroup(change, { change: 'add-x', group: 1 })
  assert.equal(mergeGroup(change, { change: 'add-x', group: 2 }).merged, false)
  git(change, 'checkout', '--ours', 'a.txt')
  git(change, 'add', 'a.txt')
  git(change, 'commit', '-q', '--no-edit')
  assert.equal(git(change, 'rev-parse', 'HEAD^{tree}'), git(change, 'rev-parse', 'HEAD^1^{tree}'))
  const again = mergeGroup(change, { change: 'add-x', group: 2 })
  assert.deepEqual([again.merged, again.already, again.empty], [true, true, undefined])
})

test('a rerun after the empty commit was made but not merged reports the merge as empty', () => {
  const { change } = host()
  addGroup(change, { change: 'add-x', group: 1 })
  const tip = git(change, 'rev-parse', 'HEAD')
  const e = git(change, 'commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'chore(adf): group 1 of add-x has no commits')
  git(change, 'update-ref', 'refs/heads/feat/add-x--group-1', e, tip)
  const merged = mergeGroup(change, { change: 'add-x', group: 1 })
  assert.deepEqual([merged.merged, merged.already, merged.empty], [true, false, true])
})

test('the guard passes a dispatch that wrote only in its target, and names any other checkout it touched', () => {
  const { root, change } = host()
  const group = addGroup(change, { change: 'add-x', group: 1 })
  const watched = snapshot(change, { change: 'add-x', targets: [group.root], paths: [] }).watched.sort()
  assert.deepEqual(watched, [change, root].sort())
  commitIn(group.root, 'g.txt', 'g\n')
  assert.deepEqual(compare(change, { change: 'add-x' }), { ok: true, targets: [group.root], changed: [], foreign: [] })
  writeFileSync(join(root, 'stray.txt'), 'x\n')
  const after = compare(change, { change: 'add-x' })
  assert.equal(after.ok, false)
  assert.deepEqual(after.changed.map((c) => c.root), [root])
  assert.throws(() => compare(change, { change: 'other' }), /no snapshot/)
  assert.throws(() => snapshot(change, { change: 'add-x', targets: [] }), /dispatch targets/)
  assert.throws(() => snapshot(change, { change: 'add-x', targets: [group.root] }), /paths of the round/)
})

// Another change, add-b, in its own worktree with its records directory, and a worktree of no
// change, fix-y.
function neighbours(root) {
  const other = create(root, { change: 'add-b', branch: 'feat/add-b', base: 'integration' }).root
  mkdirSync(join(other, 'adf/changes/add-b'), { recursive: true })
  commitIn(other, 'adf/changes/add-b/tasks.md', '- [ ] 1.1 b\n')
  const records = join(other, '.superpowers', 'sdd', 'add-b')
  mkdirSync(records, { recursive: true })
  const stray = create(root, { change: 'fix-y', branch: 'fix/fix-y', base: 'integration' }).root
  return { other, records, stray }
}

const byRoot = (rows) => [...rows].sort((a, b) => a[0].localeCompare(b[0]))

// #27, #43, #67: a move the round could not cause is reported as foreign, not as a change.
test('the guard reports a move in another change\'s worktree or a worktree of no change as foreign when it touches no path of the round', () => {
  const { root, change } = host()
  const { other, stray } = neighbours(root)
  const round = () => snapshot(change, { change: 'add-x', targets: [change], paths: ['src/a.ts'] })
  const reasonOf = (result, dir) => result.foreign.find((f) => f.root === dir)?.reason
  // A commit in another change's worktree, an untracked file in a worktree of no change, and a
  // pull that fast-forwards develop in the main checkout.
  round()
  commitIn(other, 'b.txt', 'b\n')
  writeFileSync(join(stray, 'wip.txt'), 'w\n')
  git(root, 'merge', '-q', '--ff-only', 'feat/add-b')
  const first = compare(change, { change: 'add-x' })
  assert.deepEqual([first.ok, first.changed], [true, []])
  assert.match(reasonOf(first, other), /a move in the worktree of another change \(add-b\) that touches no path of the round/)
  assert.match(reasonOf(first, stray), /a move in a worktree of no change that touches no path of the round/)
  assert.match(reasonOf(first, root), /fast-forward of develop/)
  // A rewind and an uncommitted file in another change's worktree, a branch switch in a worktree
  // of no change.
  round()
  git(other, 'reset', '-q', '--hard', 'HEAD~1')
  writeFileSync(join(other, 'wip.txt'), 'w\n')
  git(stray, 'checkout', '-q', '-b', 'fix/elsewhere')
  const second = compare(change, { change: 'add-x' })
  assert.equal(second.ok, true)
  assert.deepEqual(second.foreign.map((f) => f.root).sort(), [other, stray].sort())
  // A commit in the main checkout still fails: the round may have made it.
  round()
  commitIn(root, 'm.txt', 'm\n')
  const third = compare(change, { change: 'add-x' })
  assert.deepEqual([third.ok, third.changed.map((c) => c.root)], [false, [root]])
})

test('a move in another worktree on a path of the round fails, and the report names the paths it touched', () => {
  const { root, change } = host()
  const { other, records, stray } = neighbours(root)
  for (const dir of [other, stray]) mkdirSync(join(dir, 'src', 'lib'), { recursive: true })
  const round = () => snapshot(change, { change: 'add-x', targets: [change], paths: ['src/a.ts', 'src/lib/'] })
  const touched = (result) => byRoot(result.changed.map((c) => [c.root, c.touched]))
  // A commit of a file of the round, and a new file in a directory of the round.
  round()
  commitIn(other, 'src/a.ts', 'a\n')
  writeFileSync(join(stray, 'src/lib/x.ts'), 'x\n')
  const caught = compare(change, { change: 'add-x' })
  assert.equal(caught.ok, false)
  assert.deepEqual(touched(caught), byRoot([[other, ['src/a.ts']], [stray, ['src/lib/x.ts']]]))
  assert.deepEqual(caught.foreign, [])
  // A rename of a file of the round touches it.
  round()
  git(other, 'mv', 'src/a.ts', 'src/c.ts')
  assert.deepEqual(touched(compare(change, { change: 'add-x' })), [[other, ['src/a.ts']]])
  git(other, 'mv', 'src/c.ts', 'src/a.ts')
  // Commits that the other change's own records name are foreign, even on a file of the round.
  round()
  const sha = commitIn(other, 'src/a.ts', 'b\n')
  writeFileSync(join(records, 'attempts.jsonl'), `${JSON.stringify({ event: 'valid', name: 'T1 impl', result: { commits: [{ sha }] } })}\n`)
  const named = compare(change, { change: 'add-x' })
  assert.equal(named.ok, true)
  assert.match(named.foreign.find((f) => f.root === other).reason, /add-b's own records name every new commit/)
  // An uncommitted edit of a file of the round fails.
  round()
  writeFileSync(join(other, 'src/a.ts'), 'c\n')
  assert.deepEqual(touched(compare(change, { change: 'add-x' })), [[other, ['src/a.ts']]])
  // A committed rename touches the file it renamed.
  git(other, 'checkout', '--', 'src/a.ts')
  round()
  git(other, 'mv', 'src/a.ts', 'src/d.ts')
  git(other, 'commit', '-q', '-m', 'rename')
  assert.deepEqual(touched(compare(change, { change: 'add-x' })), [[other, ['src/a.ts']]])
})

test('a removed worktree that is not this change\'s is foreign, an unreadable one fails; a snapshot with no paths, no branch or an old status fails every move', () => {
  const { root, change } = host()
  const { stray } = neighbours(root)
  const round = () => snapshot(change, { change: 'add-x', targets: [change], paths: ['src/a.ts'] })
  round()
  git(root, 'worktree', 'remove', '--force', stray)
  const gone = compare(change, { change: 'add-x' })
  assert.equal(gone.ok, true)
  assert.match(gone.foreign.find((f) => f.root === stray).reason, /a worktree of no change is gone/)
  // A snapshot an earlier version wrote: no paths, or no branch for a checkout.
  const loose = create(root, { change: 'fix-z', branch: 'fix/fix-z', base: 'integration' }).root
  const file = join(change, '.superpowers/sdd/add-x/guard.json')
  const rewrite = (edit) => {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    edit(saved)
    writeFileSync(file, JSON.stringify(saved))
  }
  round()
  rewrite((saved) => delete saved.paths)
  commitIn(loose, 'z1.txt', 'z\n')
  assert.deepEqual(compare(change, { change: 'add-x' }).changed.map((c) => c.root), [loose])
  round()
  rewrite((saved) => delete saved.watched[loose].branch)
  commitIn(loose, 'z2.txt', 'z\n')
  assert.deepEqual(compare(change, { change: 'add-x' }).changed.map((c) => c.root), [loose])
  // A status recorded in the form of an earlier version fails, even when nothing moved.
  writeFileSync(join(loose, 'wip.txt'), 'w\n')
  round()
  rewrite((saved) => (saved.watched[loose].status = '?? wip.txt'))
  assert.deepEqual(compare(change, { change: 'add-x' }).changed.map((c) => c.root), [loose])
  // A worktree that git cannot read, still on disk, fails: it is not gone.
  round()
  writeFileSync(join(loose, '.git'), 'gitdir: /nonexistent\n')
  const unread = compare(change, { change: 'add-x' })
  assert.deepEqual([unread.ok, unread.changed.map((c) => c.root), unread.foreign], [false, [loose], []])
})

test('a worktree on a detached HEAD follows the rule of the other worktrees', () => {
  const { root, change } = host()
  const { stray } = neighbours(root)
  mkdirSync(join(stray, 'src'), { recursive: true })
  git(stray, 'checkout', '-q', '--detach')
  const round = () => snapshot(change, { change: 'add-x', targets: [change], paths: ['src/a.ts'] })
  round()
  assert.equal(JSON.parse(readFileSync(join(change, '.superpowers/sdd/add-x/guard.json'), 'utf8')).watched[stray].branch, null)
  commitIn(stray, 'b.txt', 'b\n')
  const free = compare(change, { change: 'add-x' })
  assert.deepEqual([free.ok, free.foreign.map((f) => f.root)], [true, [stray]])
  round()
  commitIn(stray, 'src/a.ts', 'a\n')
  assert.deepEqual(compare(change, { change: 'add-x' }).changed.map((c) => [c.root, c.touched]), [[stray, ['src/a.ts']]])
})

// Git quotes a path with characters outside ASCII; the guard reads the path as it is.
test('a move on a path of the round that git quotes fails: a commit, an untracked file, a rename', () => {
  const { root, change } = host()
  const { other, stray } = neighbours(root)
  for (const dir of [other, stray]) mkdirSync(join(dir, 'src'), { recursive: true })
  const round = () => snapshot(change, { change: 'add-x', targets: [change], paths: ['src/é.ts'] })
  const touched = (result) => byRoot(result.changed.map((c) => [c.root, c.touched]))
  round()
  commitIn(other, 'src/é.ts', 'e\n')
  writeFileSync(join(stray, 'src/é.ts'), 'x\n')
  assert.deepEqual(touched(compare(change, { change: 'add-x' })), byRoot([[other, ['src/é.ts']], [stray, ['src/é.ts']]]))
  round()
  git(other, 'mv', 'src/é.ts', 'src/ü.ts')
  assert.deepEqual(touched(compare(change, { change: 'add-x' })), [[other, ['src/é.ts']]])
})

test('a worktree with no readable change is listed as unresolved, never dropped', () => {
  const { root } = host()
  create(root, { change: 'fix-y', branch: 'fix/fix-y', base: 'integration' })
  assert.deepEqual(findChanges(root, schema).unresolved, [{ root: join(root, '.claude/worktrees/fix-y'), branch: 'fix/fix-y' }])
})

test('a failed git read stops the group scripts and is reported by the guard', () => {
  const { root, change } = host()
  git(change, 'checkout', '-q', '--detach')
  assert.throws(() => addGroup(change, { change: 'add-x', group: 1 }), /no current branch/)
  git(change, 'checkout', '-q', 'feat/add-x')
  const group = addGroup(change, { change: 'add-x', group: 1 })
  snapshot(change, { change: 'add-x', targets: [change], paths: [] })
  execFileSync('git', ['-C', change, 'worktree', 'remove', '--force', group.root])
  const after = compare(change, { change: 'add-x' })
  assert.equal(after.ok, false)
  assert.deepEqual(after.changed.map((c) => [c.root, c.after.status]), [[group.root, 'the checkout is gone']])
  assert.equal(root.length > 0, true)
})

test('group listing is per change: another change\'s group worktree is not listed', () => {
  const { root, change } = host()
  const other = create(root, { change: 'add-b', branch: 'feat/add-b', base: 'integration' })
  const theirs = addGroup(other.root, { change: 'add-b', group: 1 })
  const ours = addGroup(change, { change: 'add-x', group: 2 })
  assert.deepEqual(listGroups(change, 'add-x'), [{ group: 2, root: ours.root }])
  assert.deepEqual(listGroups(other.root, 'add-b'), [{ group: 1, root: theirs.root }])
})

// The change's metadata names its base; the change branch moves on past it.
function withBase(change, base = 'develop') {
  writeFileSync(join(change, 'adf/changes/add-x/.adf.json'), `${JSON.stringify({ base })}\n`)
  git(change, 'add', '.')
  git(change, 'commit', '-q', '-m', 'meta')
}

test('a base check is a detached worktree of the base commit, refused twice, removed once', () => {
  const { root, change } = host()
  withBase(change)
  const base = git(root, 'rev-parse', 'develop')
  assert.notEqual(git(change, 'rev-parse', 'HEAD'), base)
  const path = baseCheckPath(change, 'add-x')
  assert.equal(path, join(root, '.claude/worktrees/add-x--base-check'))
  const { provision, ...made } = addBaseCheck(change, { change: 'add-x' })
  assert.deepEqual(made, { root: path, ref: 'develop', commit: base })
  assert.equal(provision.state, 'none')
  assert.equal(git(path, 'rev-parse', 'HEAD'), base)
  assert.equal(git(path, 'branch', '--show-current'), '', 'the base check is detached')
  assert.throws(() => addBaseCheck(change, { change: 'add-x' }), /already a worktree, a leftover/)
  assert.deepEqual(removeBaseCheck(change, { change: 'add-x' }).removed, path)
  assert.equal(existsSync(path), false)
  assert.throws(() => removeBaseCheck(change, { change: 'add-x' }), /not a worktree/)
})

test('a base check prefers the remote-tracking base and refuses an unreadable change', () => {
  const { root, change } = host()
  assert.throws(() => addBaseCheck(change, { change: 'add-x' }), /cannot read adf\/changes\/add-x\/\.adf\.json/)
  withBase(change)
  const first = git(root, 'rev-list', '--max-parents=0', 'develop')
  commitIn(root, 'later.txt', 'later\n')
  git(root, 'update-ref', 'refs/remotes/origin/develop', first)
  const made = addBaseCheck(change, { change: 'add-x' })
  assert.deepEqual([made.ref, made.commit], ['origin/develop', first])
  removeBaseCheck(change, { change: 'add-x' })
  writeFileSync(join(change, 'adf/changes/add-x/.adf.json'), '{}\n')
  assert.throws(() => addBaseCheck(change, { change: 'add-x' }), /no "base" branch/)
})

test('a change an earlier flow created, with .openspec.yaml and no .adf.json, has the integration branch as its base everywhere', () => {
  const { root, change } = host()
  const dir = join(change, 'adf/changes/add-x')
  writeFileSync(join(dir, '.openspec.yaml'), 'schema: sdd\ncreated: 2026-10-20\n')
  writeFileSync(join(dir, 'plan.md'), '# Plan\n')
  git(change, 'add', '.')
  git(change, 'commit', '-q', '-m', 'in flight')
  const base = git(root, 'rev-parse', 'develop')
  const gitAt = (...args) => git(change, ...args)
  assert.equal(addBaseCheck(change, { change: 'add-x' }).commit, base)
  removeBaseCheck(change, { change: 'add-x' })
  assert.equal(sweepInputs(change, 'add-x').base, 'develop')
  assert.deepEqual(changeBase(change, 'add-x'), { ref: 'develop', commit: base })
  assert.equal(rangeCommits(change, 'add-x').commits.length, 2)
  assert.deepEqual(resolveBase(change, 'add-x', gitAt), { ref: 'develop' })
  assert.equal(changeBaseRef(change, 'add-x'), 'develop')
  assert.equal(mergeBaseOf(change, dir), base)
  assert.equal(resolveRange(change, { change: 'add-x' }).base, base)
  return runPlanSymbols(['add-x', '--root', change, '--phase', 'apply']).then((r) => {
    assert.equal(r.result.error, undefined, JSON.stringify(r.result))
    assert.equal(forge(['open', '--change', 'add-x', '--title', 't', '--root', change]).state, 'none')
  })
})

test('a dirty base check is never force-removed', () => {
  const { change } = host()
  withBase(change)
  const { root: path } = addBaseCheck(change, { change: 'add-x' })
  writeFileSync(join(path, 'a.txt'), 'changed\n')
  assert.throws(() => removeBaseCheck(change, { change: 'add-x' }), /git refused to remove/)
  assert.equal(existsSync(join(path, 'a.txt')), true)
  assert.equal(git(change, 'worktree', 'list', '--porcelain').includes(`worktree ${path}`), true)
})

// The plan host of the guard's snapshot: Tasks 1 and 2 in the wave-1 groups A and B, each group
// in its own worktree.
async function guardHost() {
  const { host: planHost } = await import('./git-host.mjs')
  const task = (n) => [`### Task ${n}: t${n}`, '', `> Implements \`tasks.md\` 1.${n}.`, '', '**Files:**', `- Modify: \`src/t${n}.ts\``, '', '**Level:** integration', ''].join('\n')
  const graph = '## Execution Graph\n\n| Group | Tasks | Files | Wave |\n|---|---|---|---|\n| A | 1 | x | 1 |\n| B | 2 | x | 1 |\n\n---\n'
  const { root, change } = planHost({ 'plan.md': `# Plan\n\n${graph}\n${task(1)}\n${task(2)}` })
  const a = addGroup(change, { change: 'add-x', group: 1 })
  const b = addGroup(change, { change: 'add-x', group: 2 })
  return { root, change, a, b }
}

test('guard.mjs snapshot computes its targets from the round\'s dispatch names', async () => {
  const { run } = await import('../guard.mjs')
  const { root, change, a, b } = await guardHost()
  const snap = run(['snapshot', '--change', 'add-x', '--dispatch', 'T1 impl', '--dispatch', 'T2 review', '--dispatch', 'investigate auth', '--root', change])
  assert.deepEqual(snap.dispatches, ['T1 impl', 'T2 review', 'investigate auth'])
  assert.deepEqual(snap.targets.map((t) => realpathSync(t)), [a.root, b.root, change].map((t) => realpathSync(t)))
  assert.deepEqual(snap.watched, [root])
  assert.deepEqual(snap.paths, ['src/t1.ts', 'src/t2.ts'])
  assert.deepEqual(roundPaths(change, 'add-x', ['T1 fix r1']), ['src/t1.ts'])
  assert.deepEqual(roundPaths(change, 'add-x', ['merge-review B']), ['src/t2.ts'])
  assert.deepEqual(roundPaths(change, 'add-x', ['final-review']), ['src/t1.ts', 'src/t2.ts'])
  writeFileSync(join(root, 'stray.txt'), 'x\n')
  const after = run(['compare', '--change', 'add-x', '--root', change])
  assert.deepEqual([after.ok, after.dispatches, after.changed.map((c) => c.root)], [false, ['T1 impl', 'T2 review', 'investigate auth'], [root]])
  assert.throws(() => run(['snapshot', '--change', 'add-x', '--root', change]), /--dispatch/)
  assert.throws(() => run(['snapshot', '--change', 'add-x', '--dispatch', 'T1 implement', '--root', change]), /fixed form/)
  assert.throws(() => run(['snapshot', '--change', 'add-x', '--dispatch', 'T9 impl', '--root', change]), /Task 9 is not in the plan/)
})

test('in review mode final-only guard.mjs snapshot refuses a round that names a task review or a merge review', async () => {
  const { run } = await import('../guard.mjs')
  const { change } = await guardHost()
  appendScripted(change, 'add-x', 'review-mode', { mode: 'final-only', source: 'settings' })
  const snapshotOf = (...names) => run(['snapshot', '--change', 'add-x', ...names.flatMap((n) => ['--dispatch', n]), '--root', change])
  assert.throws(() => snapshotOf('T1 impl', 'T2 review'), /T2 review does not run in review mode final-only/)
  assert.throws(() => snapshotOf('merge-review B'), /merge-review B does not run in review mode final-only/)
  assert.equal(snapshotOf('T1 impl', 'final-review').targets.length, 2)
})
