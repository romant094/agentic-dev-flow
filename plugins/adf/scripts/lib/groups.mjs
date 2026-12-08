// Task groups that run in parallel get a worktree each, branched from the change branch, and
// are merged back into it one by one. Every path is rooted at the main checkout: run from
// inside the change worktree, a relative `.claude/worktrees/...` would nest the group inside
// it, where removing the change worktree strands the group.
//
// Each worktree made here is provisioned once git made it, and torn down before git removes it
// (lib/provision.mjs); a refused teardown leaves the worktree. A refused provisioning leaves the
// worktree made, and the result says so with `ok: false`.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { attemptsFile, parseEvents, readLog } from './attempts.mjs'
import { requireBranches } from './branches.mjs'
import { changeDir, META_FILE, readChangeMeta } from './changes.mjs'
import { parseGraph } from './dispatch.mjs'
import { mainCheckout } from './installed.mjs'
import { notClean, subjectState } from './loop.mjs'
import { planInputs } from './plan.mjs'
import { baseRef } from './plan-symbols.mjs'
import { prepareWorktree } from './prepare.mjs'
import { provisionWorktree, teardownWorktree } from './provision.mjs'
import { reviewModeOf } from './review-mode.mjs'
import { callRole } from './roles.mjs'
import { gitIn, WORKTREES_DIR } from './workspace.mjs'
import { CHANGES_DIR, COMMIT_SCOPE } from './layout.mjs'

const GROUP = /^[1-9]\d*$/

function attempt(git, ...args) {
  try {
    return git(...args)
  } catch {
    return null
  }
}

function changeBranch(git) {
  const branch = attempt(git, 'branch', '--show-current')
  if (!branch) throw new Error('the change worktree has no current branch; run this from the change worktree')
  return branch
}

function names(changeRoot, change, group) {
  if (!GROUP.test(String(group ?? ''))) throw new Error(`group "${group}" is not a positive number`)
  const git = gitIn(changeRoot)
  const branch = changeBranch(git)
  return {
    git,
    branch,
    groupBranch: `${branch}--group-${group}`,
    path: join(mainCheckout(changeRoot), WORKTREES_DIR, `${change}--group-${group}`)
  }
}

const isWorktree = (git, path) =>
  (attempt(git, 'worktree', 'list', '--porcelain') ?? '').split('\n').includes(`worktree ${path}`)

// The summary of a provisioning a result carries; the whole of it is in `report`.
const provisioned = (p) => ({ ok: p.ok, state: p.state, report: p.report, ...(p.error ? { error: p.error } : {}) })

// A provisioning that refused leaves the worktree it was given: the result is `ok: false`, with
// the command that provisions it again once the cause is fixed.
function withProvision(made, p, { change, kind, changeRoot }) {
  if (p.ok) return { ...made, provision: provisioned(p) }
  const again = `workspace.mjs provision --change ${change} --kind ${kind} --worktree "${made.root}" --root "${changeRoot}"`
  return { ok: false, error: `the ${kind} worktree is made at ${made.root}, but ${p.error}; fix the cause, then run ${again}`, ...made, provision: provisioned(p) }
}

export function addGroup(changeRoot, { change, group }, { core } = {}) {
  const { git, branch, groupBranch, path } = names(changeRoot, change, group)
  if (isWorktree(git, path)) throw new Error(`group ${group} of ${change} already has a worktree at ${path}`)
  if (attempt(git, 'rev-parse', '--verify', '--quiet', `refs/heads/${groupBranch}`)) {
    throw new Error(`branch ${groupBranch} already exists`)
  }
  git('worktree', 'add', path, '-b', groupBranch, 'HEAD')
  if (realpathSync(gitIn(path)('rev-parse', '--show-toplevel')) !== realpathSync(path)) {
    throw new Error(`the group worktree does not resolve to ${path}; stop`)
  }
  const p = provisionWorktree(changeRoot, { worktree: path, kind: 'group', change, ...planInputs(changeRoot, change) }, core)
  return withProvision({ root: path, branch: groupBranch, from: branch }, p, { change, kind: 'group', changeRoot })
}

// Whether a group's merge needs its own scoped review, #31 option 1: the first rule that applies.
//   1. review mode `final-only`: skip; the final review reads every merge;
//   2. `empty`, the group committed nothing: skip; there is nothing to review;
//   3. no row of the plan's Execution Graph is numbered `group`: required;
//   4. the group has one task, T<t>, whose review loop is clean, and attempts.jsonl holds no event
//      named `fix <G>`, the resolver of a merge conflict: skip; the task review read every line
//      the merge brings;
//   5. else required: a resolver `fix <G>` is recorded, the group has another number of tasks, or
//      T<t>'s review loop is not clean.
// Returns { mergeReview: 'required' | 'skip', reason }. group-merge returns it; group-finish
// refuses a required merge review whose loop is not clean, and any recorded group loop that is
// not clean.
export function mergeReviewOf(changeRoot, { change, group, empty = false }) {
  const skip = (reason) => ({ mergeReview: 'skip', reason })
  const required = (reason) => ({ mergeReview: 'required', reason })
  if (reviewModeOf(changeRoot, change) === 'final-only') return skip('review mode final-only: the final review reads every merge')
  if (empty) return skip('the group committed nothing: there is nothing to review')
  const row = graphRow(changeRoot, change, group)
  if (!row) return required(`group ${group} is not in the plan's Execution Graph`)
  const { letter, tasks } = row
  const resolver = parseEvents(readLog(attemptsFile(changeRoot, change))).some((e) => e.name === `fix ${letter}`)
  const [t] = tasks
  const clean = tasks.length === 1 && subjectState(changeRoot, change, `T${t}`).state === 'clean'
  if (clean && !resolver) return skip(`group ${letter} has one task, T${t}, whose review loop is clean, and no resolver fix ${letter} is recorded`)
  if (resolver) return required(`a resolver fix ${letter} is recorded`)
  if (tasks.length !== 1) return required(`group ${letter} has ${tasks.length} tasks`)
  return required(`T${t}'s review loop is not clean`)
}

// The row of the plan's Execution Graph numbered `group` (lib/dispatch.mjs parseGraph), or
// undefined; a change with no plan.md has none.
function graphRow(changeRoot, change, group) {
  const file = join(changeDir(changeRoot, change), 'plan.md')
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  return parseGraph(text).find((g) => g.number === Number(group))
}

// A conflict leaves the merge in progress for the subagent that resolves it. A merge that is
// made, by this call or by the resolver's commit, reports the merge commit and its first parent:
// the range of the merge review. Called again once the resolver committed, it merges nothing and
// reports the same pair, with `already` true. Every result with `merged` true carries
// `mergeReview` and its `reason` (mergeReviewOf): `required`, the merge is done only when a
// scoped merge review leaves the group's loop clean, which group-finish checks; `skip`, the group
// is finished at once.
//
// A group whose tasks committed nothing, such as a developer's bench pass (#48), has a branch that
// never moved since addGroup made it. It is merged as an empty merge commit, HEAD's tree with the
// group's tip as second parent, so groupState reads the group as merged. When that tip is HEAD
// itself, git drops the duplicate parent and the merge would have one parent, and groupState
// would read the group as unmerged (#76). So the branch first gets one empty commit,
// `chore(adf): group <n> of <change> has no commits`, made without a hook, and the merge takes
// it as second parent. A rerun of group-merge heals a one-parent merge an earlier version made:
// its tip is then behind HEAD, and the merge made is a two-parent one. The result says
// `empty: true` (the group contributed nothing, see contributedNothing), and the empty range
// needs no merge review: its `mergeReview` is `skip`. A branch that moved and is in the change
// branch without a merge commit (a fast-forward by hand) is still refused.
//
// The merge stands when mergeReviewOf throws once it is made, such as on a ledger line that does
// not parse: the error names the merge commit, and a rerun of group-merge reports that merge.
export function mergeGroup(changeRoot, { change, group }) {
  const { git, branch, groupBranch } = names(changeRoot, change, group)
  if (attempt(git, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD')) {
    throw new Error('a merge is in progress in the change worktree; the resolver completes it, then run group-merge again')
  }
  const dirty = git('status', '--porcelain', '--untracked-files=no')
  if (dirty !== '') throw new Error(`the change worktree has uncommitted changes:\n${dirty}`)
  const tip = attempt(git, 'rev-parse', '--verify', '--quiet', `refs/heads/${groupBranch}`)
  if (!tip) throw new Error(`branch ${groupBranch} does not exist`)
  const made = (merge) => {
    let review
    try {
      review = mergeReviewOf(changeRoot, { change, group, empty: merge.empty === true })
    } catch (error) {
      throw new Error(`${groupBranch} is merged into ${branch} as ${merge.mergeCommit}, but whether the merge needs its review could not be read (${error.message}); run group-merge again once fixed`)
    }
    return { ...merge, ...review, prepare: prepareMerged(changeRoot) }
  }
  if (attempt(git, 'merge-base', '--is-ancestor', tip, 'HEAD') !== null) {
    const found = mergeOf(git, tip)
    if (found) return made({ merged: true, already: true, into: branch, branch: groupBranch, commit: found.mergeCommit, ...found, conflicts: [], ...(found.empty ? { empty: true } : {}) })
    if (!neverMoved(git, groupBranch)) throw new Error(`${groupBranch} is already in ${branch} without a merge commit; there is no merge to review`)
    const firstParent = git('rev-parse', 'HEAD')
    const second = firstParent === tip ? markEmpty(git, groupBranch, group, change, tip) : tip
    const empty = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-p', second, '-m', `Merge branch '${groupBranch}' into ${branch}`)
    git('merge', '--ff-only', '--quiet', empty)
    return made({ merged: true, already: false, empty: true, into: branch, branch: groupBranch, commit: empty, mergeCommit: empty, firstParent, conflicts: [] })
  }
  try {
    git('merge', '--no-ff', '--no-edit', groupBranch)
  } catch {
    const conflicts = (attempt(git, 'diff', '--name-only', '--diff-filter=U') ?? '').split('\n').filter(Boolean)
    if (conflicts.length === 0) throw new Error(`merging ${groupBranch} into ${branch} failed without a conflict`)
    return { merged: false, into: branch, branch: groupBranch, conflicts }
  }
  const mergeCommit = git('rev-parse', 'HEAD')
  const firstParent = git('rev-parse', 'HEAD^1')
  return made({ merged: true, already: false, into: branch, branch: groupBranch, commit: mergeCommit, mergeCommit, firstParent, conflicts: [], ...(contributedNothing(git, firstParent, tip) ? { empty: true } : {}) })
}

// The merge brought the group's inputs into the change worktree: the recipe's steps whose inputs
// changed run there (lib/prepare.mjs). The merge stands either way; a failed step is reported.
function prepareMerged(changeRoot) {
  const p = prepareWorktree(changeRoot)
  return { ok: p.ok, ran: p.ran, skipped: p.skipped, ...(p.error ? { error: p.error } : {}) }
}

// An empty commit on the group branch above its tip: the branch moves to it, and the merge takes it.
function markEmpty(git, groupBranch, group, change, tip) {
  const subject = `chore(${COMMIT_SCOPE}): group ${group} of ${change} has no commits`
  const made = git('commit-tree', `${tip}^{tree}`, '-p', tip, '-m', subject)
  git('update-ref', '-m', subject, `refs/heads/${groupBranch}`, made, tip)
  return made
}

// The group contributed nothing: the tip's tree is the tree of its merge base with the first
// parent. A conflict resolved by dropping every file of the group is not empty: the tip differs.
function contributedNothing(git, firstParent, tip) {
  const base = attempt(git, 'merge-base', firstParent, tip)
  const baseTree = base && attempt(git, 'rev-parse', `${base}^{tree}`)
  const tipTree = attempt(git, 'rev-parse', `${tip}^{tree}`)
  return Boolean(baseTree && tipTree && baseTree === tipTree)
}

// The merge commit on the change branch whose second parent is the group branch's tip; `empty`
// when the group contributed nothing.
function mergeOf(git, tip) {
  const rows = (attempt(git, 'log', '--merges', '--format=%H %P', 'HEAD') ?? '').split('\n').filter(Boolean)
  for (const row of rows) {
    const [mergeCommit, firstParent, ...others] = row.split(' ')
    if (!others.includes(tip)) continue
    return { mergeCommit, firstParent, ...(contributedNothing(git, firstParent, tip) ? { empty: true } : {}) }
  }
  return null
}

// The group branch never moved since addGroup made it: its reflog holds its creation alone.
function neverMoved(git, groupBranch) {
  const rows = (attempt(git, 'reflog', 'show', '--format=%gs', `refs/heads/${groupBranch}`) ?? '').split('\n').filter(Boolean)
  return rows.length === 1 && rows[0].startsWith('branch: Created from')
}

// A group branch the change branch does not hold is refused: a blocked group keeps its worktree.
function requireMerged(git, groupBranch) {
  if (attempt(git, 'merge-base', '--is-ancestor', groupBranch, 'HEAD') === null) {
    throw new Error(`${groupBranch} is not merged into the change branch; a blocked group keeps its worktree`)
  }
}

// Only a merged group is removed; a blocked group keeps its worktree and branch.
export function removeGroup(changeRoot, { change, group }, { core } = {}) {
  const { git, groupBranch, path } = names(changeRoot, change, group)
  requireMerged(git, groupBranch)
  let teardown = null
  if (isWorktree(git, path)) {
    teardown = teardownWorktree(changeRoot, { worktree: path, kind: 'group', change, branch: groupBranch }, core)
    if (!teardown.ok) throw new Error(`${teardown.error}\n${teardown.report}`)
    git('worktree', 'remove', path)
  }
  git('branch', '-d', groupBranch)
  return { removed: path, branch: groupBranch, ...(teardown ? { teardown: { state: teardown.state, report: teardown.report } } : {}) }
}

// Each group's state on disk, for the schedule: merged when the change branch holds the merge
// commit of its branch (the branch itself is deleted once its worktree is removed, so the merge
// subject is what remains), kept while its worktree exists. Returns `(n) => { merged, kept }`.
// Push the change branch through the forge role with the branch and the protected list read
// here, never typed. With no forge plugin the push state is `none`, which is not an error. The
// push result is kept in .superpowers/sdd/<change>/push.json for apply's report, with `extra`
// (the group a group-finish pushed). `core` is callRole's. Returns { state, plugin?, hint?, error? }.
export const PUSH_FILE = 'push.json'
export const pushPath = (changeRoot, change) => join(changeRoot, '.superpowers', 'sdd', change, PUSH_FILE)

export function pushChange(changeRoot, change, core, extra = {}) {
  const branches = requireBranches(changeRoot)
  const branch = changeBranch(gitIn(changeRoot))
  const result = callRole(changeRoot, 'forge', 'push', { change, branch, protected: branches.protected }, core)
  const push = { state: result.state, ...(result.plugin ? { plugin: result.plugin } : {}), ...(result.hint ? { hint: result.hint } : {}), ...(result.error ? { error: result.error } : {}) }
  const file = pushPath(changeRoot, change)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...extra, branch, ...push }, null, 2)}\n`, 'utf8')
  return push
}

// Once the merge needs no review, or its review passed: remove the group's worktree and branch,
// then push the change branch (pushChange). An unmerged group is refused first. Then the gate:
// a recorded group loop (its letter: a merge review ran) must be clean, whatever the rule says;
// when mergeReviewOf says `required`, the loop must also be recorded, and a group with no row in
// the Execution Graph is refused. `empty` is read from the merge commit of the group branch's
// tip, as group-merge reads it on a rerun.
export function finishGroup(changeRoot, { change, group }, core) {
  requireBranches(changeRoot)
  const { git, groupBranch } = names(changeRoot, change, group)
  requireMerged(git, groupBranch)
  const tip = git('rev-parse', '--verify', '--quiet', `refs/heads/${groupBranch}`)
  const { mergeReview, reason } = mergeReviewOf(changeRoot, { change, group, empty: mergeOf(git, tip)?.empty === true })
  const letter = graphRow(changeRoot, change, group)?.letter
  if (mergeReview === 'required' && !letter) throw new Error(`group ${group} is not finished: ${reason}`)
  const state = letter ? subjectState(changeRoot, change, letter) : null
  if (mergeReview === 'required' && state.state !== 'clean') {
    throw new Error(`group ${letter} is not finished: its merge review is required (${reason}), and ${notClean(state, change)}`)
  }
  if (state && state.state !== 'unreviewed' && state.state !== 'clean') {
    throw new Error(`group ${letter} is not finished: a merge review of ${letter} is recorded, and ${notClean(state, change)}`)
  }
  const removed = removeGroup(changeRoot, { change, group }, { core })
  return { removed, push: pushChange(changeRoot, change, core, { group: Number(group) }) }
}

export function groupState(changeRoot, change) {
  const git = gitIn(changeRoot)
  const branch = attempt(git, 'branch', '--show-current') ?? ''
  const merges = (attempt(git, 'log', '--merges', '--format=%s', 'HEAD') ?? '').split('\n')
  let kept = []
  try {
    kept = listGroups(changeRoot, change).map((g) => g.group)
  } catch {
    // not a repository: nothing is kept
  }
  return (n) => {
    const name = `${branch}--group-${n}`
    return { merged: Boolean(branch) && merges.some((s) => s === `Merge branch '${name}'` || s.startsWith(`Merge branch '${name}' into `)), kept: kept.includes(n) }
  }
}

export function listGroups(changeRoot, change) {
  const git = gitIn(changeRoot)
  const prefix = join(mainCheckout(changeRoot), WORKTREES_DIR, `${change}--group-`)
  return (attempt(git, 'worktree', 'list', '--porcelain') ?? '')
    .split('\n')
    .filter((line) => line.startsWith(`worktree ${prefix}`))
    .map((line) => {
      const path = line.slice('worktree '.length)
      return { group: Number(path.slice(prefix.length)), root: path }
    })
}

// The whole-suite run checks whether a failure is pre-existing in a throwaway, detached
// worktree of the change's base, never by stashing. The base is the change's metadata base,
// resolved as plan-symbols resolves it: the remote-tracking ref when it exists.
export function baseCheckPath(changeRoot, change) {
  return join(mainCheckout(changeRoot), WORKTREES_DIR, `${change}--base-check`)
}

function gitError(error) {
  const stderr = String(error?.stderr ?? '').trim()
  return stderr || error.message
}

export function addBaseCheck(changeRoot, { change }, { core } = {}) {
  if (!change) throw new Error('no change name')
  const git = gitIn(changeRoot)
  const meta = readChangeMeta(changeRoot, changeDir(changeRoot, change))
  if (!meta) {
    throw new Error(`cannot read ${CHANGES_DIR}/${change}/${META_FILE} in ${changeRoot}; run this from the change worktree`)
  }
  const ref = baseRef(meta, (name) => attempt(git, 'rev-parse', '--verify', '--quiet', name) !== null)
  const commit = attempt(git, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)
  if (!commit) throw new Error(`the base ref ${ref} of ${change} does not resolve to a commit`)
  const path = baseCheckPath(changeRoot, change)
  if (isWorktree(git, path)) {
    throw new Error(`${path} is already a worktree, a leftover from an earlier run; remove it first (base-check-remove)`)
  }
  try {
    git('worktree', 'add', '--detach', path, commit)
  } catch (error) {
    throw new Error(`git refused to add the base-check worktree: ${gitError(error)}`)
  }
  if (!isWorktree(git, path)) throw new Error(`the base-check worktree is not listed at ${path}; stop`)
  const p = provisionWorktree(changeRoot, { worktree: path, kind: 'base-check', change, files: planInputs(changeRoot, change).files }, core)
  return withProvision({ root: path, ref, commit: gitIn(path)('rev-parse', 'HEAD') }, p, { change, kind: 'base-check', changeRoot })
}

// Never forced: a base-check worktree git will not remove, or whose teardown refused, is reported
// and left.
export function removeBaseCheck(changeRoot, { change }, { core } = {}) {
  if (!change) throw new Error('no change name')
  const git = gitIn(changeRoot)
  const path = baseCheckPath(changeRoot, change)
  if (!isWorktree(git, path)) throw new Error(`${path} is not a worktree; there is no base check to remove`)
  const teardown = teardownWorktree(changeRoot, { worktree: path, kind: 'base-check', change }, core)
  if (!teardown.ok) throw new Error(`${teardown.error}; leave it and report it\n${teardown.report}`)
  try {
    git('worktree', 'remove', path)
  } catch (error) {
    throw new Error(`git refused to remove ${path}; leave it and report it: ${gitError(error)}`)
  }
  return { removed: path, teardown: { state: teardown.state, report: teardown.report } }
}
