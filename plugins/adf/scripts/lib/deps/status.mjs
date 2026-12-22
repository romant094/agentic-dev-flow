// Where a dependency audit stands, from its records: the step a resume starts at. A script reads
// the records, so the session infers nothing from the files.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { depsSdd, readRecord } from './exec.mjs'
import { lastScanRound, roundsOf, rulingSites } from './sites.mjs'

export { lastScanRound }

const passed = (record) => record !== null && [record.build, record.tests].every((s) => s === null || s === undefined || s.status === 0) && record.tests != null

// `step` names a step of the skill: isolate, baseline, scan, plan, apply, converge, residual,
// decide, staged, rulings, rescan or review. `round` is the round the loop command runs for (null outside
// the loop); `scanRound` is the round the next `scan` call takes.
export function status(root, change) {
  const out = (step, round = null, scanRound = lastScanRound(root, change) + 1) => ({ ok: true, step, round, scanRound })
  if (!existsSync(join(depsSdd(root, change), 'isolated.json'))) return out('isolate')
  if (existsSync(join(depsSdd(root, change), 'staged.json'))) return out('staged')
  if (!passed(readRecord(root, change, 'baseline.json'))) return out('baseline')
  const converged = roundsOf(root, change, 'converge')
  const c = Math.max(0, ...converged)
  const last = c > 0 ? readRecord(root, change, `converge-r${c}.json`) : null
  if (last?.next === 'done') return out('review')
  if (last?.next === 'residual') {
    const applied = readRecord(root, change, 'apply-rulings.json')
    const rescan = applied?.rescanRound
    if (Number.isInteger(rescan) && readRecord(root, change, `scan-r${rescan}.json`) === null) return out('rescan', null, rescan)
    const sites = rulingSites(root, change)
    // A ruling whose update failed is open again: its site needs a new ruling, on the rescan.
    const failed = new Set((applied?.bad ?? []).map((b) => b.key))
    const ruled = new Set((readRecord(root, change, 'decisions.json')?.rulings ?? []).map((r) => r.key).filter((k) => !failed.has(k)))
    if (sites.some((s) => !ruled.has(s.key))) {
      const judged = new Set((readRecord(root, change, 'residual.json')?.items ?? []).map((i) => i.key))
      return out(sites.every((s) => judged.has(s.key)) ? 'decide' : 'residual')
    }
    if (sites.length > 0 && applied === null) return out('rulings')
    return out('review')
  }
  const n = c + 1
  const has = (prefix) => roundsOf(root, change, prefix).includes(n)
  if (!has('scan')) return out('scan', n, n)
  if (!has('plan')) return out('plan', n)
  if (!has('apply')) return out('apply', n)
  // The scan after the round: `scan --round <scanRound>`, then `converge --round <round>`.
  if (!roundsOf(root, change, 'scan').includes(n + 1)) return out('scan', n, n + 1)
  return out('converge', n)
}
