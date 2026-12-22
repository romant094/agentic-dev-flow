// The plan of one round: the fix each finding gets (Rulings 7 and 8, Ru3), from the scan record
// and the lock file. A transitive site goes refresh, parent, override, then major or none; the
// kinds the earlier plans tried decide the next one. The registry is read for the published
// versions of a site's package, for its safe target, and of each root ancestor, for a parent
// bump; OSV is read for every known advisory of a site's package (N1).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSchema, validateJson } from '../json-schema.mjs'
import { readSettings, depsOf } from '../settings.mjs'
import { Refusal } from './baseline.mjs'
import { readRecord, step, writeRecord } from './exec.mjs'
import { overrideKeys, parseLock, pnpmRoot, readLock, readText } from './lock.mjs'
import { COMMANDS, LOCKFILES, parseVersions } from './manager.mjs'
import { affects, compare, kindOf, lowestFixed, parse } from './semver.mjs'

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

// The lowest fix of one finding: the highest fix over its advisories, null when one has no fix.
// The plan raises it to the lowest safe version (safeTarget).
export function targetOf(finding) {
  if (!parse(finding.version) || (finding.affected ?? []).length === 0) return null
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

// The OSV query of every advisory of one npm package (https://google.github.io/osv.dev/post-v1-query/).
export const OSV_QUERY_URL = 'https://api.osv.dev/v1/query'
const shellQuote = (text) => `'${text.replace(/'/g, "'\\''")}'`
export const osvQuery = (name) => `curl -sS --fail -X POST -H 'Content-Type: application/json' --data ${shellQuote(JSON.stringify({ package: { name, ecosystem: 'npm' } }))} ${OSV_QUERY_URL}`

// Whether an OSV advisory list holds a version of the package: its explicit versions or one of
// its ranges. A withdrawn advisory holds none.
export function affectedBy(vulns, name, version) {
  const holds = (a) => (a.versions ?? []).includes(version) || (a.ranges ?? []).some((r) => r.type !== 'GIT' && affects(version, r.events ?? []))
  return vulns.some((v) => !v.withdrawn && (v.affected ?? []).some((a) => a.package?.ecosystem === 'npm' && a.package?.name === name && holds(a)))
}

// The lowest safe version (N1): the lowest published release at or above `lowest` (the fix of
// every advisory of the site) that no known advisory of the package holds. `versions` and
// `vulns` are what the registry and OSV gave. { target, failed }: with no such version, the
// target stays `lowest` and `failed` says why.
export function safeVersion(name, lowest, { versions, vulns }) {
  const candidates = versions.filter((v) => parse(v)?.pre.length === 0 && compare(v, lowest) >= 0).sort(compare)
  const safe = candidates.find((v) => !affectedBy(vulns, name, v))
  if (safe === undefined) return { target: lowest, failed: `no published version of ${name} from ${lowest} up is outside every known advisory` }
  return { target: safe, failed: null }
}

// `broken` maps a site key to the log of an earlier apply that it broke; `unchanged` maps a site
// key to the kind whose update left the lock as it was (Ru2). `top` is installedTop, `lock` the
// parsed lock file (lock.mjs). `parentsOf(name, version)` gives the root ancestors of a site that
// have a newer version in their major: { parents: [{ package, version, target }], failed } (a bare
// list is read as no failure). A failed registry check is kept in the entry as `parentCheck:
// "failed"` with `parentCheckReason`, and the next round asks again before an override.
// `safeTarget(name, lowest)` gives the lowest safe version at or above a site's lowest fix:
// { target, failed }. A raised target keeps the lowest fix as `lowestFix`; a failed check keeps
// the lowest fix as the target, with `targetCheck: "failed"` and `targetCheckReason`.
export function planFindings(scan, { pkg = {}, top = new Map(), manager = 'npm', hold = [], previous = null, broken = new Map(), unchanged = new Map(), lock = parseLock(manager, ''), parentsOf = () => [], safeTarget = (name, lowest) => ({ target: lowest, failed: null }) } = {}) {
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
    const lowest = targets.includes(null) ? null : targets.reduce((a, b) => (compare(b, a) > 0 ? b : a))
    const safe = lowest === null ? null : safeTarget(name, lowest)
    const target = safe === null ? null : safe.target
    const isDirect = isDirectSite(name, version)
    const entry = { key: site, keys: list.map((f) => f.key).sort(), package: name, version, target, kind: 'none', direct: isDirect, class: worst, gate: list.some((f) => f.gate) }
    if (safe !== null && target !== lowest) entry.lowestFix = lowest
    if (safe?.failed) {
      entry.targetCheck = 'failed'
      entry.targetCheckReason = safe.failed
    }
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

const logName = (name) => name.replace(/[^A-Za-z0-9.-]/g, '-')

// The published versions of a package, from the registry: one `versions` step per package and
// round, logged as r<n>-versions-<name>. { list, failed }: `failed` names the command that failed
// and its log, else null.
function versionsReader(root, change, round, { manager, runner }) {
  const known = new Map()
  return (name) => {
    if (!known.has(name)) {
      const ran = step(root, change, `r${round}-versions-${logName(name)}`, COMMANDS[manager].versions(name), { runner, keepStdout: true })
      known.set(name, ran.status === 0 ? { list: parseVersions(ran.stdout), failed: null } : { list: [], failed: `${ran.command}: exit ${ran.status}, log ${ran.log}` })
    }
    return known.get(name)
  }
}

// The lowest safe version of a site (N1), from the registry and OSV: one OSV query per package and
// round, logged as r<n>-osv-<name>. A failed or partial answer keeps the lowest fix.
function targetFinder(root, change, round, { runner, versionsOf }) {
  const known = new Map()
  const advisoriesOf = (name) => {
    if (!known.has(name)) {
      const ran = step(root, change, `r${round}-osv-${logName(name)}`, osvQuery(name), { runner, keepStdout: true })
      let failed = ran.status === 0 ? null : `the OSV query for ${name} (${OSV_QUERY_URL}): exit ${ran.status}, log ${ran.log}`
      let vulns = []
      if (failed === null) {
        try {
          const body = JSON.parse(ran.stdout)
          if (body?.next_page_token) failed = `OSV gave a partial answer for ${name} (next_page_token), log ${ran.log}`
          vulns = Array.isArray(body?.vulns) ? body.vulns : []
        } catch {
          failed = `OSV gave no JSON for ${name}, log ${ran.log}`
        }
      }
      known.set(name, { vulns, failed })
    }
    return known.get(name)
  }
  return (name, lowest) => {
    const published = versionsOf(name)
    if (published.failed) return { target: lowest, failed: published.failed }
    const osv = advisoriesOf(name)
    if (osv.failed) return { target: lowest, failed: osv.failed }
    return safeVersion(name, lowest, { versions: published.list, vulns: osv.vulns })
  }
}

// The root ancestors of a site with a newer version in their own major, from the lock file and the
// registry (versionsOf). Returns { parents, failed }: `failed` names the registry command that
// failed and its log, else null.
function parentFinder({ pkg, lock, versionsOf }) {
  const declared = new Set(DEP_FIELDS.flatMap((field) => Object.keys(pkg[field] ?? {})))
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
  const versionsOf = versionsReader(root, change, round, { manager, runner })
  const parentsOf = parentFinder({ pkg, lock, versionsOf })
  const safeTarget = targetFinder(root, change, round, { runner, versionsOf })
  const entries = planFindings(scan, { pkg, top: installedTop(root, manager), manager, lock, hold: depsOf(readSettings(root)).hold ?? [], previous, broken, unchanged, parentsOf, safeTarget })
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
