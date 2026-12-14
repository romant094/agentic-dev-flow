// The decision after a round: did the updates close gate findings, and is another round worth it.
import { Refusal } from './baseline.mjs'
import { readRecord } from './exec.mjs'

const gateKeys = (scan) => new Set(scan.findings.filter((f) => f.gate).map((f) => f.key))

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
  let residual = false
  for (let n = 1; n <= round; n += 1) if ((readRecord(root, change, `plan-r${n}.json`)?.residual ?? []).length > 0) residual = true
  let next = 'round'
  if (open.length === 0 && !residual) next = 'done'
  else if (closed.length === 0 || round + 1 > maxRounds) next = 'residual'
  return { ok: true, next, open, closed, introduced }
}
