// The review mode a change's apply runs in, recorded once per change: a scripted `review-mode`
// ledger record { mode, source } (lib/ledger.mjs SCRIPTED). `per-task` reviews each task and
// each group merge, then the whole change; `final-only` reviews the whole change once.
//
// The first `preflight.mjs --phase apply` that passes every other check writes the record, after
// `sdd.mjs init` and before the session record, so a refused preflight writes nothing. Its
// sources, in this order:
//   an existing record   wins, and nothing is written
//   in-flight            `per-task`: attempts.jsonl holds an event of an apply role (a key of
//                        lib/dispatch.mjs APPLY_SCHEMAS), so the change's apply started before
//                        the record existed
//   settings             the change worktree's adf/settings.json sets `reviewMode`
//   default              `per-task`: the key is null or absent
// A failed read or write throws, and the preflight refuses. Every later script reads the record,
// so a later edit of the key never moves a change in flight, and an apply round keeps the mode.
// A read with no record, or a record whose mode is not in REVIEW_MODES, gives `per-task`: a quick
// change runs no apply preflight and has no record.
import { attemptsFile, parseEvents, readLog } from './attempts.mjs'
import { APPLY_SCHEMAS, parseName, REVIEW_MODES } from './dispatch.mjs'
import { appendScripted, readRecords } from './ledger.mjs'
import { readSettings } from './settings.mjs'

export { REVIEW_MODES }
export const REVIEW_MODE_KIND = 'review-mode'
const PER_TASK = REVIEW_MODES[0]

// The first review-mode record of a ledger: { mode, source, id, at }, or null.
export function recordedMode(records) {
  const record = records.find((r) => r.kind === REVIEW_MODE_KIND)
  return record ? { mode: record.mode, source: record.source, id: record.id, at: record.at } : null
}

const known = (mode) => (REVIEW_MODES.includes(mode) ? mode : PER_TASK)

// The mode a change runs in: its recorded mode, else `per-task`.
export function reviewModeOf(root, change) {
  return known(recordedMode(readRecords(root, change))?.mode)
}

// An apply dispatch already logged for the change: its apply started before the record existed.
function applyStarted(root, change) {
  return parseEvents(readLog(attemptsFile(root, change))).some((event) => Object.keys(APPLY_SCHEMAS).includes(parseName(event.name)?.role))
}

// Records the change's mode once, from the sources above: { mode, source, recorded, id };
// `recorded` is false when a record existed.
export function recordReviewMode(root, change, { env = process.env, now } = {}) {
  const existing = recordedMode(readRecords(root, change))
  if (existing) return { mode: known(existing.mode), source: existing.source, recorded: false, id: existing.id }
  let fields
  if (applyStarted(root, change)) fields = { mode: PER_TASK, source: 'in-flight' }
  else {
    const set = readSettings(root).reviewMode
    fields = set === null ? { mode: PER_TASK, source: 'default' } : { mode: set, source: 'settings' }
  }
  const { record } = appendScripted(root, change, REVIEW_MODE_KIND, fields, { env, now })
  return { ...fields, recorded: true, id: record.id }
}
