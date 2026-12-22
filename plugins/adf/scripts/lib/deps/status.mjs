// Where a dependency audit stands, from its records: the step a resume starts at. A script reads
// the records, so the session infers nothing from the files.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { depsSdd, readRecord, recordsDir } from './exec.mjs'
import { lastScanRound, roundsOf, rulingSites } from './sites.mjs'

export { lastScanRound }

// The ruling kinds that change the code or the lock: `apply --rulings` carries them out.
export const FIX_KINDS = new Set(['major', 'override', 'patch', 'fork', 'replace'])
// The kinds that close a gate finding with no update (Ru6).
export const ACCEPT_KINDS = new Set(['debt', 'not_affected'])
// The states of a site that need a (new) ruling.
export const OPEN_STATES = new Set(['unruled', 'failed', 'unclosed'])

// The numbers n of the apply-rulings-<n>.json records, one per `apply --rulings` run (Ru5).
export const rulingRuns = (root, change) => {
  const dir = recordsDir(root, change)
  if (!existsSync(dir)) return []
  return readdirSync(dir).map((f) => /^apply-rulings-(\d+)\.json$/.exec(f)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b)
}
export const rulingRecord = (n) => `apply-rulings-${n}.json`

// What is open (Ru6): the one function `status`, `report` and `decide` read. Each gate site of
// the last scan (sites.mjs) with its ruling and its state:
// - unruled: no ruling;
// - accepted: a debt or not_affected ruling; it closes the site for the gate;
// - pending: a fix ruling that no `apply --rulings` run has carried out yet;
// - failed: the last run that carried the fix ruling out names it bad;
// - unclosed: a run carried the fix ruling out and the rescan still has the site.
// A ruling records `run`, the number of runs when it was made; the runs after it carry it out.
// `rescan` is the scan round the last run asks for, while that scan is missing, else null.
export function openState(root, change) {
  const runs = rulingRuns(root, change).map((n) => ({ n, record: readRecord(root, change, rulingRecord(n)) ?? {} }))
  const lastRun = runs.at(-1)?.record
  const rescan = Number.isInteger(lastRun?.rescanRound) && readRecord(root, change, `scan-r${lastRun.rescanRound}.json`) === null ? lastRun.rescanRound : null
  const rulings = new Map((readRecord(root, change, 'decisions.json')?.rulings ?? []).map((r) => [r.key, r]))
  const sites = rulingSites(root, change).map((site) => {
    const ruling = rulings.get(site.key) ?? null
    let state
    if (ruling === null) state = 'unruled'
    else if (ACCEPT_KINDS.has(ruling.kind)) state = 'accepted'
    else {
      const after = runs.filter((r) => r.n > (ruling.run ?? 0))
      const last = after.findLast((r) => [...(r.record.good ?? []), ...(r.record.code ?? []), ...(r.record.bad ?? []).map((b) => b.key)].includes(site.key))
      if (last === undefined) state = 'pending'
      else if ((last.record.bad ?? []).some((b) => b.key === site.key)) state = 'failed'
      else state = 'unclosed'
    }
    return { ...site, ruling, state }
  })
  return { sites, runs: runs.length === 0 ? 0 : runs.at(-1).n, rescan }
}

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
    const { sites, rescan } = openState(root, change)
    if (rescan !== null) return out('rescan', null, rescan)
    // A site whose ruling failed or did not close it needs a new ruling, on the rescan.
    const open = sites.filter((s) => OPEN_STATES.has(s.state))
    if (open.length > 0) {
      const judged = new Set((readRecord(root, change, 'residual.json')?.items ?? []).map((i) => i.key))
      return out(open.every((s) => judged.has(s.key)) ? 'decide' : 'residual')
    }
    if (sites.some((s) => s.state === 'pending')) return out('rulings')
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
