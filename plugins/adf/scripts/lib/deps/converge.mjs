// The decision after a round: did the updates close gate findings, and is another round worth it.
import { Refusal } from './baseline.mjs'
import { readRecord, writeRecord } from './exec.mjs'
import { targetOf } from './plan.mjs'
import { compare, kindOf } from './semver.mjs'

const gateKeys = (scan) => new Set(scan.findings.filter((f) => f.gate).map((f) => f.key))
// The site of a finding, `<package>@<version>`: its key up to the advisory id.
const siteOf = (f) => (f.package && f.version ? `${f.package}@${f.version}` : String(f.key).split('#')[0])

// The sites of a scan, of any class, whose findings all have a fix and whose highest fix is a
// patch or minor step: the policy closes such a finding (N2).
function minorFixSites(scan) {
  const bySite = new Map()
  for (const f of scan.findings.filter((x) => !x.rule)) bySite.set(siteOf(f), [...(bySite.get(siteOf(f)) ?? []), f])
  const out = []
  for (const [site, list] of bySite) {
    const targets = list.map(targetOf)
    if (targets.includes(null)) continue
    const target = targets.reduce((a, b) => (compare(b, a) > 0 ? b : a))
    if (kindOf(list[0].version, target) !== 'major') out.push(site)
  }
  return out
}
// A refresh or a parent bump that left the lock as it was (Ru2) has a next kind to try (Ru3).
const STEPS_ON = new Set(['refresh', 'parent'])
const goesOn = (plan, bad) => bad.why === 'lock unchanged' && STEPS_ON.has((plan?.entries ?? []).find((e) => e.key === bad.key)?.kind)

export function converge(root, change, round, { maxRounds }) {
  const before = readRecord(root, change, `scan-r${round}.json`)
  if (before === null) throw new Refusal(`no scan record scan-r${round}.json: run deps.mjs scan --round ${round} first`)
  const after = readRecord(root, change, `scan-r${round + 1}.json`)
  if (after === null) throw new Refusal(`no scan record scan-r${round + 1}.json: run deps.mjs scan --round ${round + 1} first`)
  const was = gateKeys(before)
  const now = gateKeys(after)
  const closed = [...was].filter((k) => !now.has(k)).sort()
  // The new sites of every class (N2).
  const sitesBefore = new Set(before.findings.map(siteOf))
  const introduced = [...new Set(after.findings.map(siteOf))].filter((s) => !sitesBefore.has(s)).sort()
  const open = [...now].sort()
  const present = new Set(after.findings.map((f) => f.key))
  let residual = false
  for (let n = 1; n <= round; n += 1) {
    const plan = readRecord(root, change, `plan-r${n}.json`)
    if ((plan?.residual ?? []).length > 0) residual = true
    // A failed update goes to the residual while its findings are still open.
    for (const bad of readRecord(root, change, `apply-r${n}.json`)?.bad ?? []) {
      if (goesOn(plan, bad)) continue
      const keys = (plan?.entries ?? []).find((e) => e.key === bad.key)?.keys ?? []
      if (keys.some((k) => present.has(k))) residual = true
    }
  }
  // A round cannot close a finding whose site this round's plan put in the residual.
  const plan = readRecord(root, change, `plan-r${round}.json`)
  const parked = new Set((plan?.residual ?? []).flatMap((e) => e.keys ?? []))
  // A refresh or a parent bump that did not close its finding has not had its next round yet
  // (Ruling 7, Ru3).
  const broke = new Set((readRecord(root, change, `apply-r${round}.json`)?.bad ?? []).filter((b) => !goesOn(plan, b)).map((b) => b.key))
  const refreshing = new Set((plan?.loop ?? []).filter((e) => STEPS_ON.has(e.kind) && !broke.has(e.key)).flatMap((e) => e.keys ?? []))
  // A site whose registry check failed tries the parent bump again next round.
  for (const e of plan?.entries ?? []) if (e.parentCheck === 'failed') for (const k of e.keys ?? []) refreshing.add(k)
  // The open sites of any class with a patch or minor fix that no plan of the audit judged (N2).
  const tried = new Set()
  // A site a plan judged major or none (its `skipped`) has no patch or minor fix to try (F1).
  for (let n = 1; n <= round; n += 1) {
    const judged = readRecord(root, change, `plan-r${n}.json`)
    for (const e of [...(judged?.entries ?? []), ...(judged?.skipped ?? [])]) tried.add(e.key)
  }
  const untried = minorFixSites(after).filter((s) => !tried.has(s)).sort()
  // The open sites of any class whose registry or OSV check failed in this round's plan, skipped
  // ones too: the next round asks again while rounds remain (wave 3b). `unsafe` is an answer.
  const failedCheck = new Set([...(plan?.entries ?? []), ...(plan?.skipped ?? [])].filter((e) => e.parentCheck === 'failed' || e.targetCheck === 'failed').map((e) => e.key))
  const recheck = [...new Set(after.findings.filter((f) => !f.rule).map(siteOf))].filter((s) => failedCheck.has(s)).sort()
  let next = 'round'
  if ((untried.length > 0 || recheck.length > 0) && round + 1 <= maxRounds) next = 'round'
  else if (open.length === 0) next = residual ? 'residual' : 'done'
  else if (round + 1 > maxRounds) next = 'residual'
  else if (open.some((k) => refreshing.has(k))) next = 'round'
  else if (closed.length === 0 || open.every((k) => parked.has(k))) next = 'residual'
  writeRecord(root, change, `converge-r${round}.json`, { round, next, open, closed, introduced, untried, recheck })
  return { ok: true, next, open, closed, introduced, untried, recheck }
}
