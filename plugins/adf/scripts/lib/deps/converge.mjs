// The decision after a round: did the updates close gate findings, and is another round worth it.
import { Refusal } from './baseline.mjs'
import { readRecord, writeRecord } from './exec.mjs'

const gateKeys = (scan) => new Set(scan.findings.filter((f) => f.gate).map((f) => f.key))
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
  const introduced = [...now].filter((k) => !was.has(k)).sort()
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
  let next = 'round'
  if (open.length === 0) next = residual ? 'residual' : 'done'
  else if (round + 1 > maxRounds) next = 'residual'
  else if (open.some((k) => refreshing.has(k))) next = 'round'
  else if (closed.length === 0 || open.every((k) => parked.has(k))) next = 'residual'
  writeRecord(root, change, `converge-r${round}.json`, { round, next, open, closed, introduced })
  return { ok: true, next, open, closed, introduced }
}
