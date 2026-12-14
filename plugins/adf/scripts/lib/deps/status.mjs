// Where a dependency audit stands, from its records: the step a resume starts at. A script reads
// the records, so the session infers nothing from the files.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { depsSdd, readRecord, recordsDir } from './exec.mjs'

// The round numbers of the records named `<prefix>-r<n>.json`.
const roundsOf = (root, change, prefix) => {
  const dir = recordsDir(root, change)
  if (!existsSync(dir)) return []
  const pattern = new RegExp(`^${prefix}-r(\\d+)\\.json$`)
  return readdirSync(dir).map((f) => pattern.exec(f)).filter(Boolean).map((m) => Number(m[1]))
}
export const lastScanRound = (root, change) => Math.max(0, ...roundsOf(root, change, 'scan'))

const passed = (record) => record !== null && [record.build, record.tests].every((s) => s === null || s === undefined || s.status === 0) && record.tests != null

// `step` names a step of the skill: isolate, baseline, scan, plan, apply, converge, residual,
// decide, rulings, rescan or review. `round` is the round the loop command runs for (null outside
// the loop); `scanRound` is the round the next `scan` call takes.
export function status(root, change) {
  const out = (step, round = null, scanRound = lastScanRound(root, change) + 1) => ({ ok: true, step, round, scanRound })
  if (!existsSync(join(depsSdd(root, change), 'isolated.json'))) return out('isolate')
  if (!passed(readRecord(root, change, 'baseline.json'))) return out('baseline')
  const converged = roundsOf(root, change, 'converge')
  const c = Math.max(0, ...converged)
  const last = c > 0 ? readRecord(root, change, `converge-r${c}.json`) : null
  if (last?.next === 'done') return out('review')
  if (last?.next === 'residual') {
    if (readRecord(root, change, 'decisions.json') === null) return out(readRecord(root, change, 'residual.json') === null ? 'residual' : 'decide')
    const applied = readRecord(root, change, 'apply-rulings.json')
    if (applied === null) return out('rulings')
    const rescan = applied.rescanRound
    if (Number.isInteger(rescan) && readRecord(root, change, `scan-r${rescan}.json`) === null) return out('rescan', null, rescan)
    return out('review')
  }
  const n = c + 1
  const has = (prefix) => roundsOf(root, change, prefix).includes(n)
  if (!has('scan')) return out('scan', n, n)
  if (!has('plan')) return out('plan', n)
  if (!has('apply')) return out('apply', n)
  if (!roundsOf(root, change, 'scan').includes(n + 1)) return out('scan', n + 1, n + 1)
  return out('converge', n)
}
