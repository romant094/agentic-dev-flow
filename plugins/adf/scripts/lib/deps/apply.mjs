// The update of one round: every loop entry of the plan in one batch, then the build and the
// whole suite. A failing batch is restored and bisected, so the tree ends with exactly the good
// entries applied (Ruling 7). An entry is good only when the lock file proves its update (Ru2).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { commitPaths } from '../commit.mjs'
import { CHANGES_DIR } from '../layout.mjs'
import { depsOf, readSettings } from '../settings.mjs'
import { Refusal } from './baseline.mjs'
import { changedPaths, depsSdd, logsDir, PNP_FILES, readRecord, step, writeRecord } from './exec.mjs'
import { refuseMain } from './isolate.mjs'
import { closedIn, overrideKeys, readLock } from './lock.mjs'
import { chooseManager, COMMANDS, declaredRange, LOCKFILES, OVERRIDE_FIELD, rangeStyle } from './manager.mjs'

// Halves the list: a passing half stays applied and is good, a failing single entry is bad.
// `tryBatch(list)` applies the list on top of what is good, runs it and restores on a failure.
export function bisect(entries, tryBatch) {
  const good = []
  const bad = []
  const walk = (list) => {
    if (list.length === 0) return
    if (tryBatch(list)) {
      good.push(...list)
      return
    }
    if (list.length === 1) {
      bad.push(list[0])
      return
    }
    const mid = Math.ceil(list.length / 2)
    walk(list.slice(0, mid))
    walk(list.slice(mid))
  }
  walk(entries)
  return { good, bad }
}

const readText = (path) => readFileSync(path, 'utf8')

// Sets one override key: `keys` is the path inside the override field, such as ['qs'] or npm's
// ['parent@1.0.0', 'qs']. An npm parent key that already overrides the parent itself keeps that
// value under ".".
function setOverride(pkg, field, keys, target) {
  let node = pkg
  for (const part of [...field, ...keys.slice(0, -1)]) {
    if (typeof node[part] === 'string') node[part] = { '.': node[part] }
    else if (node[part] === null || typeof node[part] !== 'object') node[part] = {}
    node = node[part]
  }
  node[keys.at(-1)] = target
}

// A failed check that is not a command: its reason goes to a log like a step's output.
function guardStep(root, change, name, reason) {
  const file = join(logsDir(root, change), `${name}.log`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${reason}\n`)
  return { name, command: null, status: 1, log: relative(root, file), tail: [reason] }
}

// Makes the updates of the list on top of the tree: the manager's command for each entry, the
// override fields, and one install after the overrides. A set runs only for a direct entry
// (I4), or for the root ancestors of a parent entry, each in its declared range style (Ru4).
// Returns the failed step or null.
export function updateEntries(root, change, manager, label, list, run) {
  const pkgFile = join(root, 'package.json')
  const commands = COMMANDS[manager]
  const workspaceRoot = existsSync(join(root, 'pnpm-workspace.yaml'))
  // The steps of one set: a command, or `{ range }` that writes the declared range back (Ru4,
  // the keep style of npm and pnpm, followed by the install).
  const set = (name, target) => {
    const pkg = JSON.parse(readText(pkgFile))
    const style = rangeStyle(pkg, name, target)
    const declared = declaredRange(pkg, name)
    if (style !== 'keep') return [commands.set(name, target, { workspaceRoot, style })]
    if (manager === 'yarn') return [commands.set(name, target, { style, range: declared.range })]
    return [commands.set(name, target, { workspaceRoot, style: 'caret' }), { name, ...declared }, commands.install]
  }
  let overrides = false
  let n = 0
  for (const [i, entry] of list.entries()) {
    if (entry.kind === 'override') {
      // The last guard of every path that writes an override, on the lock as it is now: an
      // earlier entry of this list may have moved the site or added a second copy (Ru14).
      const lock = readLock(root, manager)
      const copies = lock.versions(entry.package)
      if (copies.size > 0 && !copies.has(entry.version)) continue
      const keys = overrideKeys(manager, lock, entry.package, entry.version)
      if (keys === null) return guardStep(root, change, `${label}-guard-${i + 1}`, `${entry.key}: no override key moves ${entry.package} ${entry.version} alone; the lock file holds ${[...copies].sort().join(', ')}; rule replace, fork, patch or debt`)
      const pkg = JSON.parse(readText(pkgFile))
      for (const k of keys) setOverride(pkg, OVERRIDE_FIELD[manager], k, entry.target)
      writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`)
      overrides = true
      continue
    }
    if (entry.kind !== 'refresh' && entry.kind !== 'parent' && entry.direct === false) throw new Refusal(`${entry.key} is transitive: a ${entry.kind} would add it as a direct dependency; rule override, replace or fork`)
    const commandsOf = entry.kind === 'refresh' ? [commands.refresh(entry.package)] : entry.kind === 'parent' ? entry.parents.flatMap((p) => set(p.package, p.target)) : set(entry.package, entry.target)
    for (const command of commandsOf) {
      if (typeof command !== 'string') {
        const pkg = JSON.parse(readText(pkgFile))
        pkg[command.field] = { ...(pkg[command.field] ?? {}), [command.name]: command.range }
        writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`)
        continue
      }
      n += 1
      const ran = run(`${label}-update-${n}`, command)
      if (ran.status !== 0) return ran
    }
  }
  if (overrides) {
    const ran = run(`${label}-install`, commands.install)
    if (ran.status !== 0) return ran
  }
  return null
}

export function applyBatch(root, change, round, entries, { runner, label: prefix = `r${round}` } = {}) {
  const settings = readSettings(root)
  const chosen = chooseManager(root, depsOf(settings).packageManager)
  if (!chosen.manager) throw new Refusal(chosen.refusal ?? chosen.ask.question)
  const manager = chosen.manager
  const commands = COMMANDS[manager]
  const suite = settings.wholeSuiteCommand
  if (!suite) throw new Refusal('wholeSuiteCommand is not set: run deps.mjs check, then set it')
  const build = depsOf(settings).buildCommand ?? null
  const pkgFile = join(root, 'package.json')
  const lockFile = join(root, LOCKFILES[manager])
  const steps = []
  const run = (name, command) => {
    const record = step(root, change, name, command, { runner })
    steps.push(record)
    return record
  }

  // One try: update, build and suite on top of the tree as it is. A failure restores the files
  // as they were before THIS try and reinstalls with the lock file. Returns the failed step or null.
  const attempt = (label, list) => {
    const before = { pkg: readText(pkgFile), lock: readText(lockFile) }
    let failed = updateEntries(root, change, manager, label, list, run)
    const check = (record) => {
      if (record.status !== 0) failed = record
      return failed === null
    }
    if (failed === null && build !== null) check(run(`${label}-build`, build))
    if (failed === null) check(run(`${label}-tests`, suite))
    if (failed === null) return null
    writeFileSync(pkgFile, before.pkg)
    writeFileSync(lockFile, before.lock)
    const restored = run(`${label}-restore`, commands.ci)
    if (restored.status !== 0) throw new Refusal(`the clean install after a failed update failed: exit ${restored.status}, log ${restored.log}`)
    return failed
  }

  // The batch on top of the tree: one try, then the bisect on a failure. Returns { good, bad }.
  const logs = new Map()
  let tries = 0
  const runBatch = (list, label) => {
    const first = attempt(label, list)
    if (first === null) return { good: list, bad: [] }
    if (list.length === 1) logs.set(list[0].key, first.log)
    const tryBatch = (part) => {
      if (part === list) return false
      tries += 1
      const failed = attempt(`${prefix}-bisect-${tries}`, part)
      if (failed !== null && part.length === 1) logs.set(part[0].key, failed.log)
      return failed === null
    }
    return bisect(list, tryBatch)
  }
  // Back to the start of the batch: package.json, the lock file and a clean install. The lock
  // file must then be the one of the start.
  // A malformed entry refuses before any step runs.
  for (const e of entries) if (e.kind === 'parent' && (!Array.isArray(e.parents) || e.parents.length === 0)) throw new Refusal(`${e.key}: a parent entry names no parents; run deps.mjs plan again`)
  const start = { pkg: readText(pkgFile), lock: readText(lockFile) }
  let restores = 0
  const restoreStart = () => {
    writeFileSync(pkgFile, start.pkg)
    writeFileSync(lockFile, start.lock)
    restores += 1
    const restored = run(`${prefix}-unchanged-restore${restores > 1 ? `-${restores}` : ''}`, commands.ci)
    if (restored.status !== 0) throw new Refusal(`the clean install after an update that changed nothing failed: exit ${restored.status}, log ${restored.log}`)
    if (readText(lockFile) !== start.lock) throw new Refusal(`the clean install changed ${LOCKFILES[manager]} after the restore, log ${restored.log}`)
  }

  // Proof of closure (Ru2): a good entry whose site the lock still holds, or holds below the
  // target, did nothing. Its edits must not reach the commit: the tree goes back to the start, and
  // the closed entries run again alone (each pass drops at least one entry), so the tree ends with
  // exactly the closed entries applied.
  const before = readLock(root, manager)
  const unchanged = []
  const failed = []
  let list = entries
  let label = prefix
  let pass = 1
  let closed = []
  while (list.length > 0) {
    const result = runBatch(list, label)
    failed.push(...result.bad)
    const after = readLock(root, manager)
    closed = result.good.filter((e) => closedIn(before, after, e))
    const open = result.good.filter((e) => !closed.includes(e))
    if (open.length === 0) break
    unchanged.push(...open)
    restoreStart()
    list = closed
    closed = []
    pass += 1
    label = `${prefix}-closed-${pass}`
  }
  const bad = [...failed.map((e) => ({ key: e.key, log: logs.get(e.key) })), ...unchanged.map((e) => ({ key: e.key, why: 'lock unchanged' }))]
  return { ok: bad.length === 0, steps, good: closed.map((e) => e.key), bad }
}

const MAX_IDS = 5

export function commitMessage(good, ids) {
  const shown = ids.slice(0, MAX_IDS).join(', ')
  const more = ids.length > MAX_IDS ? ` and ${ids.length - MAX_IDS} more` : ''
  return `fix(deps): update ${good.length} ${good.length === 1 ? 'package' : 'packages'} for ${shown}${more}`
}

export function apply(root, change, round, { runner } = {}) {
  refuseMain(root)
  if (!existsSync(join(depsSdd(root, change), 'isolated.json'))) throw new Refusal('the worktree is not isolated: run deps.mjs isolate first')
  const plan = readRecord(root, change, `plan-r${round}.json`)
  if (plan === null) throw new Refusal(`no plan record plan-r${round}.json: run deps.mjs plan --round ${round} first`)
  const manager = chooseManager(root, depsOf(readSettings(root)).packageManager).manager
  const batch = plan.loop.length === 0 ? { steps: [], good: [], bad: [] } : applyBatch(root, change, round, plan.loop, { runner })
  const record = { round, steps: batch.steps, good: batch.good, bad: batch.bad, commit: null }
  writeRecord(root, change, `apply-r${round}.json`, record)
  if (batch.good.length === 0) return { ok: true, ...record }
  const covered = new Set(plan.loop.filter((e) => batch.good.includes(e.key)).flatMap((e) => e.keys))
  const scan = readRecord(root, change, `scan-r${round}.json`)
  const ids = [...new Set((scan?.findings ?? []).filter((f) => covered.has(f.key)).flatMap((f) => f.ids))].sort()
  const message = commitMessage(batch.good, ids)
  const only = ['package.json', LOCKFILES[manager], ...changedPaths(root, PNP_FILES), join(CHANGES_DIR, change, 'deps', `apply-r${round}.json`)]
  const made = commitPaths(root, { only, message })
  return { ok: true, ...record, commit: made.commit }
}
