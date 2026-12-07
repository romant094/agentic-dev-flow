// Proves a dispatch wrote only where it was sent. Before a round every checkout of the repository
// but the dispatch targets is recorded (HEAD, branch and `git status`); after it each recorded
// checkout that moved is judged by where it is. A subagent that ran `git checkout` in the main
// checkout, or committed in another worktree of this change, is caught at the round that did it.
// Ignored files (the ledger, reply files) do not count. A round that names a dispatch the change's
// review mode refuses (lib/dispatch.mjs modeRefusal) is refused at snapshot.
//
// The rule for a moved checkout:
// - the main checkout fails, except a fast-forward of a protected branch (its reflog since the
//   snapshot holds only fast-forwards) with the status unchanged, such as a `git pull`;
// - a worktree of this change fails on any move: a checkout, not the main one, that holds this
//   change's directory (the change worktree and its group worktrees);
// - every other worktree (another change's, a worktree of no change, the base check) is
//   `foreign`, reported and not failed (#27, #43, #67): a commit, an uncommitted edit, a branch
//   switch, a rewind or its removal. It fails only when the move touches a path of the round,
//   and the report names those paths (`touched`). A worktree still on disk that git cannot read
//   fails: only a removed worktree is gone.
//
// The paths of a move are the files the new commits changed (`git diff --name-only` from the
// snapshot's HEAD to the new HEAD; an unreadable diff fails the move) and the paths of the `git
// status` entries in one record and not in the other. A rename gives both of its paths. Git reads
// both with `-z` and `core.quotePath=false`, so a path with characters that git quotes is compared
// as it is. The paths of the round are computed once, at snapshot (`roundPaths`): the Files entries
// of the tasks that the round's dispatches name, read as verify reads them (lib/plan.mjs
// taskMatchers) and matched with `pathMatcher`. A task dispatch names its task, a group dispatch
// the tasks of its group, and a dispatch with no task and no group every task of the plan
// (lib/plan.mjs dispatchTasks).
//
// The records proof: in the worktree of another active change, new commits on the branch it had
// at the snapshot are `foreign` even on a path of the round when that change's own records
// (`.superpowers/sdd/<other>/attempts.jsonl` and `ledger.jsonl` there) name every new commit, as
// an accepted impl or fix reply names its commits. The proof excuses only the files of those
// commits: an uncommitted edit of a path of the round still fails.
//
// A snapshot an earlier version wrote fails as before: with no `paths`, every move fails; with no
// branch recorded for a checkout, or with its status in the quoted form of `git status
// --porcelain`, every move of that checkout fails.
//
// Accepted costs: a parallel change that edits a file of the round in the same round stops it,
// and a stray write of our dispatch to a path that no task of the round names passes as
// `foreign`.
//
// The targets are computed from the round's dispatch names, by the rule that places each
// dispatch (lib/dispatch.mjs planDispatch), never listed by hand: a target typed wrong leaves
// the checkout it should watch unwatched, or watches the one the dispatch writes in.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isProtected, readBranches } from './branches.mjs'
import { attemptsFile } from './attempts.mjs'
import { ARCHIVE, CHANGES_DIR } from './changes.mjs'
import { frozenOf, ledgerPath } from './ledger.mjs'
import { parseName, planDispatch } from './dispatch.mjs'
import { mainCheckout } from './installed.mjs'
import { dispatchTasks, parsePlan } from './plan.mjs'
import { reviewModeOf } from './review-mode.mjs'
import { pathMatcher, plannedPaths } from './verify.mjs'
import { gitIn } from './workspace.mjs'
import { checkouts } from './resolve.mjs'

const real = (path) => realpathSync(path)
const GONE = 'the checkout is gone'
const UNREADABLE = 'git cannot read the checkout'

function state(root) {
  const git = gitIn(root)
  let branch = null
  try {
    branch = git('branch', '--show-current') || null
  } catch {
    // a detached HEAD or an old git: no branch
  }
  // Each entry ends in NUL and its paths are written as they are: git quotes no path.
  const status = git('-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all')
  return { head: git('rev-parse', 'HEAD'), branch, status }
}

// A status in the form `state` reads is empty or ends in NUL. An earlier version recorded the
// quoted `--porcelain` lines, which no compare can read the same way.
const readable = (status) => typeof status === 'string' && (status === '' || status.endsWith('\0'))

// What a checkout other than the main one holds: { own: true } when it holds this change's
// directory, { changes } when it holds other active changes, {} when it holds none.
function holds(root, change) {
  let names = []
  try {
    names = readdirSync(join(root, CHANGES_DIR), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== ARCHIVE && !e.name.startsWith('.'))
      .map((e) => e.name)
  } catch {
    return {}
  }
  if (names.includes(change)) return { own: true }
  return names.length ? { changes: names.sort() } : {}
}

// The records of another change in its worktree that name its commits.
const recordFiles = (root, change) => [attemptsFile(root, change), ledgerPath(root, change)]

const attempt = (fn) => {
  try {
    return fn()
  } catch {
    return null
  }
}

// HEAD moved forward only: the new HEAD is the old one or descends from it.
const forward = (git, from, to) => from === to || attempt(() => git('merge-base', '--is-ancestor', from, to)) !== null

// Every move of HEAD since `from` is a fast-forward, by the reflog; false when the reflog does not
// reach `from`.
function fastForwards(git, from) {
  const rows = (attempt(() => git('reflog', 'show', '--format=%H%x09%gs', 'HEAD')) ?? '').split('\n').filter(Boolean)
  for (const row of rows) {
    const [sha, ...subject] = row.split('\t')
    if (sha === from) return true
    if (!/Fast-forward/.test(subject.join('\t'))) return false
  }
  return false
}

// The main checkout's move is foreign only as a fast-forward of a protected branch with the
// status unchanged.
function mainReason(root, before, after) {
  if (!before.branch || after.head === null || after.branch !== before.branch) return null
  if (after.head === before.head || after.status !== before.status) return null
  const git = gitIn(root)
  if (!forward(git, before.head, after.head)) return null
  const branches = readBranches(root)
  if (branches && isProtected(branches, before.branch) && fastForwards(git, before.head)) return `a fast-forward of ${before.branch} in the main checkout`
  return null
}

// New commits on the branch another active change's worktree had at the snapshot, each one
// named by that change's own records.
function recordsName(root, git, before, after) {
  if (!before.changes?.length || !before.branch || after.branch !== before.branch || after.head === before.head) return false
  if (!forward(git, before.head, after.head)) return false
  const commits = (attempt(() => git('rev-list', `${before.head}..${after.head}`)) ?? '').split('\n').filter(Boolean)
  const text = before.changes.flatMap((c) => recordFiles(root, c)).map((f) => attempt(() => readFileSync(f, 'utf8')) ?? '').join('\n')
  return commits.length > 0 && commits.every((sha) => text.includes(sha))
}

// The entries of a status: { entry, paths }. A rename or a copy is followed by its source path,
// so it gives both of its paths.
function statusEntries(status) {
  const parts = status.split('\0')
  const out = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (entry.length < 4) continue
    if (/[RC]/.test(entry.slice(0, 2))) {
      const source = parts[++i] ?? ''
      out.push({ entry: `${entry}\0${source}`, paths: [entry.slice(3), source] })
    } else out.push({ entry, paths: [entry.slice(3)] })
  }
  return out
}

// The paths of the status entries in one status and not in the other.
function statusPaths(before, after) {
  const was = statusEntries(before)
  const now = statusEntries(after)
  const missing = (list) => {
    const keys = new Set(list.map((e) => e.entry))
    return (e) => !keys.has(e.entry)
  }
  return [...was.filter(missing(now)), ...now.filter(missing(was))].flatMap((e) => e.paths)
}

// The verdict on a recorded checkout that moved: { reason } when the move is foreign,
// { touched } when it touched paths of the round, {} when it fails otherwise.
function verdict(root, before, after, paths) {
  if (!Array.isArray(paths) || !('branch' in before) || !readable(before.status)) return {}
  if (before.main) {
    const reason = mainReason(root, before, after)
    return reason ? { reason } : {}
  }
  if (before.own) return {}
  const where = before.changes?.length ? `the worktree of another change (${before.changes.join(', ')})` : 'a worktree of no change'
  if (after.head === null) return after.status === GONE ? { reason: `${where} is gone` } : {}
  const git = gitIn(root)
  const named = recordsName(root, git, before, after)
  let committed = []
  if (after.head !== before.head && !named) {
    committed = attempt(() => git('-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', '-z', before.head, after.head))?.split('\0').filter(Boolean)
    if (!committed) return {}
  }
  const covers = paths.map(pathMatcher)
  const touched = [...new Set([...committed, ...statusPaths(before.status, after.status)])].filter((p) => covers.some((c) => c(p))).sort()
  if (touched.length) return { touched }
  if (named) return { reason: `commits on ${before.branch} in the worktree of another active change: ${before.changes.join(', ')}'s own records name every new commit` }
  return { reason: `a move in ${where} that touches no path of the round` }
}

function guardFile(root, change) {
  return join(root, '.superpowers', 'sdd', change, 'guard.json')
}

function readPlan(root, change) {
  try {
    return readFileSync(join(root, CHANGES_DIR, change, 'plan.md'), 'utf8')
  } catch {
    return null
  }
}

function partsOf(name) {
  const parts = parseName(name)
  if (!parts) throw new Error(`"${name}" is not a dispatch name in the fixed form`)
  return parts
}

// The worktree of each dispatch of a round, from its fixed-form name: [{ name, worktree }].
export function targetsOf(root, change, names) {
  if (!Array.isArray(names) || names.length === 0) throw new Error('name the dispatches of the round (--dispatch)')
  // No plan: a task or group dispatch then refuses, naming the missing plan.
  const planText = readPlan(root, change)
  const main = mainCheckout(root)
  const frozen = frozenOf(root, change)
  const reviewMode = reviewModeOf(root, change)
  return names.map((name) => ({ name, worktree: planDispatch({ change, ...partsOf(name) }, { root, main, planText, exists: existsSync, frozen, reviewMode }).worktree }))
}

// The paths of a round: the Files entries of the tasks its dispatches name, sorted and unique;
// none without a plan.
export function roundPaths(root, change, names) {
  const parts = names.map(partsOf)
  const planText = readPlan(root, change)
  if (planText === null) return []
  const numbers = new Set(parts.flatMap((p) => dispatchTasks(planText, p)))
  const tasks = parsePlan(planText).tasks.filter((t) => numbers.has(t.number))
  return [...new Set(tasks.flatMap((t) => plannedPaths(t.text).paths))].sort()
}

export function snapshot(root, { change, targets, dispatches, paths }) {
  if (!Array.isArray(targets) || targets.length === 0) throw new Error('name the dispatch targets (--dispatch)')
  if (!Array.isArray(paths)) throw new Error('name the paths of the round (roundPaths)')
  const skip = new Set(targets.map(real))
  const watched = {}
  for (const c of [...checkouts(root), ...groupCheckouts(root)]) {
    if (skip.has(real(c.root))) continue
    watched[c.root] = { ...state(c.root), ...(c.main ? { main: true } : holds(c.root, change)) }
  }
  const file = guardFile(root, change)
  mkdirSync(dirname(file), { recursive: true })
  const names = dispatches ? { dispatches } : {}
  writeFileSync(file, `${JSON.stringify({ ...names, targets, paths, watched }, null, 2)}\n`)
  return { ...names, watched: Object.keys(watched), targets, paths }
}

export function compare(root, { change }) {
  let saved
  try {
    saved = JSON.parse(readFileSync(guardFile(root, change), 'utf8'))
  } catch {
    throw new Error(`no snapshot for ${change}; run snapshot before the dispatch`)
  }
  const changed = []
  const foreign = []
  for (const [path, before] of Object.entries(saved.watched)) {
    let after
    try {
      after = state(path)
    } catch {
      after = { head: null, status: existsSync(path) ? UNREADABLE : GONE }
    }
    // A branch switch on one commit is a move too, where the snapshot recorded the branch.
    const sameBranch = !('branch' in before) || after.branch === before.branch
    if (after.head === before.head && after.status === before.status && sameBranch) continue
    const { reason, touched } = verdict(path, before, after, saved.paths)
    if (reason) foreign.push({ root: path, reason, before, after })
    else changed.push({ root: path, before, after, ...(touched ? { touched } : {}) })
  }
  return { ok: changed.length === 0, ...(saved.dispatches ? { dispatches: saved.dispatches } : {}), targets: saved.targets, changed, foreign }
}

// Group worktrees are skipped when a phase resolves a change. A group worktree of another change
// is checked like any other worktree of that change: its move is `foreign` unless it touches a
// path of the round.
function groupCheckouts(root) {
  const porcelain = gitIn(root)('worktree', 'list', '--porcelain')
  return porcelain
    .split('\n')
    .filter((l) => l.startsWith('worktree ') && /--group-\d+$/.test(l))
    .map((l) => ({ root: l.slice('worktree '.length) }))
}
