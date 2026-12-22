// The sites that need the developer's ruling: every open gate site of the last scan, each with
// the reason the update loop left it open. `residual-input`, `decide`, `report` and `status` read
// this one list, so no step can ask for a ruling that another step refuses.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readRecord, recordsDir } from './exec.mjs'
import { overrideKeys, readLock } from './lock.mjs'
import { directSite, installedTop, targetOf } from './plan.mjs'
import { compare, kindOf } from './semver.mjs'

const CLASS_ORDER = ['kev', 'malicious', 'runtime-high', 'runtime-medium', 'runtime-low', 'dev']

// The round numbers of the records named `<prefix>-r<n>.json`.
export const roundsOf = (root, change, prefix) => {
  const dir = recordsDir(root, change)
  if (!existsSync(dir)) return []
  const pattern = new RegExp(`^${prefix}-r(\\d+)\\.json$`)
  return readdirSync(dir).map((f) => pattern.exec(f)).filter(Boolean).map((m) => Number(m[1]))
}
export const lastScanRound = (root, change) => Math.max(0, ...roundsOf(root, change, 'scan'))
export const lastPlanRound = (root, change) => Math.max(0, ...roundsOf(root, change, 'plan'))

const readPkg = (root) => {
  try {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  } catch {
    return {}
  }
}

// The fix of a site that no plan entry names: the highest target over its findings, null when
// one has none.
function fixOfSite(list, direct) {
  const targets = list.map((f) => (Array.isArray(f.affected) ? targetOf(f) : null))
  const target = targets.includes(null) ? null : targets.reduce((a, b) => (compare(b, a) > 0 ? b : a))
  if (target === null) return { target, kind: 'none' }
  if (kindOf(list[0].version, target) === 'major') return { target, kind: 'major' }
  return { target, kind: direct ? 'bump' : 'override' }
}

// [{ key, keys, package, version, target, kind, direct, class, why, log?, ids }], one per open
// gate site of the last scan. `why`: `major`, `none`, `broke-tests`, `override-ambiguous`,
// `lock-unchanged` (the last plan's residual, or a loop entry whose update left the lock as it
// was), `loop-exhausted` (a loop entry still open when the loop ended) or `introduced` (a site that
// the last plan does not name).
export function rulingSites(root, change) {
  const scanRound = lastScanRound(root, change)
  if (scanRound === 0) return []
  const scan = readRecord(root, change, `scan-r${scanRound}.json`)
  const planRound = lastPlanRound(root, change)
  const plan = planRound > 0 ? readRecord(root, change, `plan-r${planRound}.json`) : null
  const bad = new Map((planRound > 0 ? (readRecord(root, change, `apply-r${planRound}.json`)?.bad ?? []) : []).map((b) => [b.key, b]))
  const residual = new Map((plan?.residual ?? []).map((e) => [e.key, e]))
  const loop = new Map((plan?.loop ?? []).map((e) => [e.key, e]))
  const sites = new Map()
  for (const f of (scan?.findings ?? []).filter((x) => !x.rule)) {
    const site = `${f.package}@${f.version}`
    if (!sites.has(site)) sites.set(site, [])
    sites.get(site).push(f)
  }
  let direct = null
  let lock
  // An override that no key can scope to this copy alone is ambiguous, whichever step made it.
  const ambiguous = (item) => {
    if (item.kind !== 'override') return item
    const manager = scan.manager ?? 'npm'
    lock ??= readLock(root, manager)
    return overrideKeys(manager, lock, item.package, item.version) === null ? { ...item, why: 'override-ambiguous' } : item
  }
  const items = []
  for (const [site, list] of sites) {
    if (!list.some((f) => f.gate)) continue
    const keys = list.map((f) => f.key).sort()
    const ids = [...new Set(list.flatMap((f) => f.ids ?? []))].sort()
    const cls = list.map((f) => f.class).sort((a, b) => CLASS_ORDER.indexOf(a) - CLASS_ORDER.indexOf(b))[0]
    const base = { key: site, keys, package: list[0].package, version: list[0].version, class: cls, ids }
    const e = residual.get(site) ?? loop.get(site)
    if (e) {
      let why
      let log = e.broke
      if (residual.has(site)) why = e.broke ? 'broke-tests' : (e.why ?? (e.kind === 'major' ? 'major' : 'none'))
      else if (bad.get(site)?.why === 'lock unchanged') why = 'lock-unchanged'
      else if (bad.has(site)) {
        why = 'broke-tests'
        log = bad.get(site).log
      } else why = 'loop-exhausted'
      items.push(ambiguous({ ...base, target: e.target, kind: e.kind, direct: e.direct, why, ...(log ? { log } : {}) }))
      continue
    }
    direct ??= directSite({ pkg: readPkg(root), top: installedTop(root, scan.manager), manager: scan.manager, findings: scan.findings })
    const isDirect = direct(base.package, base.version)
    items.push(ambiguous({ ...base, ...fixOfSite(list, isDirect), direct: isDirect, why: 'introduced' }))
  }
  return items
}
