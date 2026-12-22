// The plan of one round: the fix each finding gets (Rulings 7 and 8, Ru3), from the scan record
// and the lock file. A transitive site goes refresh, parent, override, then major or none; the
// kinds the earlier plans tried decide the next one. The registry is read only for a parent bump:
// the newest version of each root ancestor in its own major.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSchema, validateJson } from '../json-schema.mjs'
import { readSettings, depsOf } from '../settings.mjs'
import { Refusal } from './baseline.mjs'
import { readRecord, step, writeRecord } from './exec.mjs'
import { overrideKeys, parseLock, pnpmRoot, readLock, readText } from './lock.mjs'
import { COMMANDS, LOCKFILES, parseVersions } from './manager.mjs'
import { compare, kindOf, lowestFixed, parse } from './semver.mjs'

const SCHEMA = join(import.meta.dirname, '..', '..', '..', 'schema', 'deps', 'plan.schema.json')
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies']
const CLASS_ORDER = ['kev', 'malicious', 'runtime-high', 'runtime-medium', 'runtime-low', 'dev']
const LOOP = new Set(['refresh', 'bump', 'parent', 'override'])
const TRANSITIVE = new Set(['refresh', 'parent', 'override'])

const safe = (fn) => {
  try {
    return fn()
  } catch {
    return null
  }
}

// The fix of one advisory: the first lowest fixed version over its ranges, or null.
const fixOf = (version, entry) => {
  for (const range of entry.ranges) {
    const fixed = safe(() => lowestFixed(version, range.events))
    if (fixed !== null && parse(fixed)) return fixed
  }
  return null
}

// The target of one finding: the highest fix over its advisories, null when one has no fix.
export function targetOf(finding) {
  if (!parse(finding.version) || finding.affected.length === 0) return null
  let target = null
  for (const entry of finding.affected) {
    const fix = fixOf(finding.version, entry)
    if (fix === null) return null
    if (target === null || compare(fix, target) > 0) target = fix
  }
  return target
}

// The versions installed at the top level, by package name, from the lock file: npm's
// `node_modules/<name>` entries, pnpm's root importer. Null for yarn, whose lock file has no
// top level.
export function installedTop(root, manager) {
  if (manager === 'yarn') return null
  const top = new Map()
  if (manager === 'pnpm') {
    const text = readText(join(root, LOCKFILES.pnpm))
    if (text === null) return top
    return pnpmRoot(text.split(/\r?\n/))
  }
  let lock
  try {
    lock = JSON.parse(readText(join(root, LOCKFILES.npm)) ?? '{}')
  } catch {
    return top
  }
  for (const [path, meta] of Object.entries(lock?.packages ?? {})) {
    const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(path)
    if (m && typeof meta?.version === 'string') top.set(m[1], meta.version)
  }
  for (const [name, meta] of Object.entries(lock?.dependencies ?? {})) if (!top.has(name) && typeof meta?.version === 'string') top.set(name, meta.version)
  return top
}

// The versions of each package among the findings of a scan.
const versionsOf = (findings) => {
  const out = new Map()
  for (const f of findings) out.set(f.package, new Set([...(out.get(f.package) ?? []), f.version]))
  return out
}

// direct(name, version): the root manifest names the package AND that version is the one at the
// top level. Yarn has no top level: a name the manifest names with one installed version among
// the findings.
export function directSite({ pkg = {}, top = new Map(), manager = 'npm', findings = [] }) {
  const names = new Set(DEP_FIELDS.flatMap((field) => Object.keys(pkg[field] ?? {})))
  const versions = versionsOf(findings)
  return (name, version) => {
    if (!names.has(name)) return false
    if (manager === 'yarn' || top === null) return (versions.get(name)?.size ?? 0) === 1
    return top.get(name) === version
  }
}

// `broken` maps a site key to the log of an earlier apply that it broke; `unchanged` maps a site
// key to the kind whose update left the lock as it was (Ru2). `top` is installedTop, `lock` the
// parsed lock file (lock.mjs). `parentsOf(name, version)` gives the root ancestors of a site that
// have a newer version in their major: { parents: [{ package, version, target }], failed } (a bare
// list is read as no failure). A failed registry check is kept in the entry as `parentCheck:
// "failed"` with `parentCheckReason`, and the next round asks again before an override.
export function planFindings(scan, { pkg = {}, top = new Map(), manager = 'npm', hold = [], previous = null, broken = new Map(), unchanged = new Map(), lock = parseLock(manager, ''), parentsOf = () => [] } = {}) {
  const findings = scan.findings.filter((x) => !x.rule)
  const isDirectSite = directSite({ pkg, top, manager, findings: scan.findings })
  const tried = new Map()
  // The sites whose last planned entry could not ask the registry: parent was not really tried.
  const recheck = new Set()
  for (const e of previous?.entries ?? []) {
    if (TRANSITIVE.has(e.kind)) tried.set(e.key, new Set([...(tried.get(e.key) ?? []), e.kind]))
    if (e.parentCheck === 'failed') recheck.add(e.key)
    else recheck.delete(e.key)
  }
  const groups = new Map()
  for (const f of findings) {
    const site = `${f.package}@${f.version}`
    if (!groups.has(site)) groups.set(site, [])
    groups.get(site).push(f)
  }
  const entries = []
  for (const [site, list] of groups) {
    const { package: name, version } = list[0]
    const worst = list.map((f) => f.class).sort((a, b) => CLASS_ORDER.indexOf(a) - CLASS_ORDER.indexOf(b))[0]
    const targets = list.map(targetOf)
    const target = targets.includes(null) ? null : targets.reduce((a, b) => (compare(b, a) > 0 ? b : a))
    const isDirect = isDirectSite(name, version)
    const entry = { key: site, keys: list.map((f) => f.key).sort(), package: name, version, target, kind: 'none', direct: isDirect, class: worst, gate: list.some((f) => f.gate) }
    if (target !== null) {
      const cap = hold.find((h) => h.package === name && h.maxMajor < parse(target).major)
      const major = kindOf(version, target) === 'major'
      const kinds = tried.get(site) ?? new Set()
      if (cap) entry.held = cap.reason
      if (isDirect || cap) entry.kind = major || cap ? 'major' : 'bump'
      else {
        // A parent bump comes when no in-range fix is left: after a refresh, or for a major target;
        // and again when the last round could not ask the registry.
        const wanted = !kinds.has('parent') && (recheck.has(site) || (!kinds.has('override') && (major || kinds.has('refresh'))))
        const found = wanted ? parentsOf(name, version) : { parents: [], failed: null }
        const { parents, failed } = Array.isArray(found) ? { parents: found, failed: null } : found
        if (failed) {
          entry.parentCheck = 'failed'
          entry.parentCheckReason = failed
        }
        if (parents.length > 0) {
          entry.kind = 'parent'
          entry.parents = parents
        } else if (major) entry.kind = 'major'
        else entry.kind = kinds.size > 0 ? 'override' : 'refresh'
      }
    }
    // No override key moves this copy alone (lock.mjs overrideKeys).
    if (entry.kind === 'override' && overrideKeys(manager, lock, name, version) === null) entry.why = 'override-ambiguous'
    // The same update again would leave the lock as it is.
    if (unchanged.get(site) === entry.kind && !entry.why) entry.why = 'lock-unchanged'
    if (broken.has(site)) entry.broke = broken.get(site)
    if (entry.gate || LOOP.has(entry.kind)) entries.push(entry)
  }
  return entries
}

// The root ancestors of a site with a newer version in their own major, from the lock file and the
// registry: one `versions` step per package, logged as r<n>-versions-<name>. Returns { parents,
// failed }: `failed` names the registry command that failed and its log, else null.
function parentFinder(root, change, round, { manager, pkg, lock, runner }) {
  const declared = new Set(DEP_FIELDS.flatMap((field) => Object.keys(pkg[field] ?? {})))
  const known = new Map()
  const versionsOf = (name) => {
    if (!known.has(name)) {
      const ran = step(root, change, `r${round}-versions-${name.replace(/[^A-Za-z0-9.-]/g, '-')}`, COMMANDS[manager].versions(name), { runner, keepStdout: true })
      known.set(name, ran.status === 0 ? { list: parseVersions(ran.stdout), failed: null } : { list: [], failed: `${ran.command}: exit ${ran.status}, log ${ran.log}` })
    }
    return known.get(name)
  }
  return (name, version) => {
    const parents = []
    const failed = []
    for (const a of lock.ancestors(name, version).filter((x) => declared.has(x.package) && parse(x.version ?? '') !== null)) {
      const { list, failed: why } = versionsOf(a.package)
      if (why) failed.push(why)
      const same = list.filter((v) => parse(v)?.pre.length === 0 && compare(v, a.version) > 0 && kindOf(a.version, v) !== 'major')
      const target = same.reduce((x, y) => (x === null || compare(y, x) > 0 ? y : x), null)
      if (target !== null) parents.push({ package: a.package, version: a.version, target })
    }
    return { parents, failed: failed.length > 0 ? failed.join('; ') : null }
  }
}

export function plan(root, change, round, { runner } = {}) {
  const scan = readRecord(root, change, `scan-r${round}.json`)
  if (scan === null) throw new Refusal(`no scan record scan-r${round}.json: run deps.mjs scan --round ${round} first`)
  let pkg
  try {
    pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  } catch (error) {
    throw new Refusal(`package.json of ${root} is unreadable: ${error.message}`)
  }
  // Every kind an earlier plan tried for a site; the bad entries of every earlier apply.
  const roundsBefore = Array.from({ length: round - 1 }, (_, k) => k + 1)
  const previous = { entries: roundsBefore.flatMap((k) => readRecord(root, change, `plan-r${k}.json`)?.entries ?? []) }
  const broken = new Map()
  const unchanged = new Map()
  for (const k of roundsBefore) {
    const kinds = new Map((readRecord(root, change, `plan-r${k}.json`)?.entries ?? []).map((e) => [e.key, e.kind]))
    for (const b of readRecord(root, change, `apply-r${k}.json`)?.bad ?? []) {
      if (b.why === 'lock unchanged') unchanged.set(b.key, kinds.get(b.key))
      else if (!broken.has(b.key)) broken.set(b.key, b.log)
    }
  }
  const manager = scan.manager ?? 'npm'
  const lock = readLock(root, manager)
  const parentsOf = parentFinder(root, change, round, { manager, pkg, lock, runner })
  const entries = planFindings(scan, { pkg, top: installedTop(root, manager), manager, lock, hold: depsOf(readSettings(root)).hold ?? [], previous, broken, unchanged, parentsOf })
  const parked = (e) => !LOOP.has(e.kind) || e.broke || e.why
  const record = {
    round,
    entries,
    loop: entries.filter((e) => !parked(e)),
    residual: entries.filter(parked)
  }
  const errors = validateJson(readSchema(SCHEMA), record)
  if (errors.length > 0) throw new Error(`plan record does not match its schema: ${errors.join('; ')}`)
  writeRecord(root, change, `plan-r${round}.json`, record)
  return { ok: true, ...record }
}
