// What deps.mjs prints for each command (Ruling Ru11): { ok, report, ...small fields, file }. The
// record stays on disk and is never printed: `file` names it, relative to the root. `report` is a
// few lines a session shows as they are. The commands return their full results to the code that
// calls them (`run`); only the CLI shortens them here.
import { isAbsolute, join, relative } from 'node:path'
import { CHANGES_DIR } from '../layout.mjs'
import { rulingRecord, rulingRuns } from './status.mjs'

const short = (sha) => (typeof sha === 'string' ? sha.slice(0, 7) : null)
const list = (items) => (items.length === 0 ? 'none' : items.join(', '))
const badText = (b) => `${b.key} (${b.why ?? `log ${b.log}`})`
const stepText = (s) => (s === null || s === undefined ? null : `${s.name} exit ${s.status}, log ${s.log}`)

// The moves of a parent bump: `<parent> <from> -> <to>, ...` (N4, F5).
export const parentMoves = (e) => (e.parents ?? []).map((p) => `${p.package} ${p.version} -> ${p.target}`).join(', ')

// One block per judged item: what step 8 of the skill asks the developer.
function judgments(items) {
  return items.flatMap((i) => {
    const options = [...i.options].sort((a, b) => (b.kind === i.recommend) - (a.kind === i.recommend))
    return [
      `${i.key}: reachable ${i.reachable} - ${i.reachableWhy}`,
      ...(i.breaking.length === 0 ? ['  breaking: none'] : i.breaking.map((b) => `  breaking: ${b.change}${b.files.length ? ` (${b.files.join(', ')})` : ''}`)),
      ...(typeof i.edits === 'boolean' ? [`  code edits: ${i.edits ? 'yes' : 'no'}`] : []),
      ...options.map((o) => `  ${o.kind === i.recommend ? '* ' : ''}${o.kind} (${o.effort}): ${o.what}`),
      ...(i.justification ? [`  justification: ${i.justification}`] : [])
    ]
  })
}

function gateSites(findings) {
  const count = new Map()
  for (const f of findings.filter((x) => x.gate)) {
    const site = `${f.package}@${f.version}`
    count.set(site, (count.get(site) ?? 0) + 1)
  }
  return [...count].map(([site, n]) => (n > 1 ? `${site} (${n})` : site))
}

// `command` and `values` are the parsed command line; `root` the resolved root.
export function brief(command, values, root, result) {
  const change = values.change
  const deps = change ? join(CHANGES_DIR, change, 'deps') : null
  const at = (file) => (isAbsolute(file) ? relative(root, file) : file)
  // A refusal the command threw: { ok: false, refusal } and nothing else.
  if (result.ok === false && Object.keys(result).every((k) => k === 'ok' || k === 'refusal')) return { ok: false, report: result.refusal, refusal: result.refusal }
  switch (command) {
    case 'check': {
      const lines = [
        `Package manager: ${result.manager ?? 'none'}${result.source ? ` (${result.source})` : ''}; osv-scanner: ${result.tools?.osvScanner ?? 'not found'}.`,
        ...(result.missing.length ? [`Missing: ${result.missing.map((m) => m.key).join(', ')}.`] : []),
        ...(result.expired.length ? [`Expired: ${result.expired.map((e) => `${e.kind} ${e.key} (until ${e.until})`).join(', ')}.`] : []),
        ...(result.unpushed ? [`The integration branch ${result.integration} has commits that origin/${result.integration} does not: a new change forks from origin, so push it first.`] : []),
        ...(result.ask ? [result.ask.question] : []),
        ...(result.refusal ? [result.refusal] : [])
      ]
      return { ok: result.ok, report: lines.join('\n'), ...pick(result, ['manager', 'source', 'stale', 'missing', 'expired', 'integration', 'unpushed', 'ask', 'refusal']) }
    }
    case 'settings': {
      const what = result.debtRoot !== undefined ? `The debt root ${result.debtRoot} is recorded` : 'The deps settings are recorded'
      return { ok: true, report: `${what}${result.commit ? `; commit ${short(result.commit)}` : ''}.`, ...pick(result, ['deps', 'debtRoot', 'commit']) }
    }
    case 'isolate':
      if (!result.ok) return { ok: false, report: result.report }
      return { ok: true, report: `Removed ${result.removed.length} node_modules; ${stepText(result.install)}.` }
    case 'baseline':
      return { ok: result.ok, report: result.report ?? `Baseline at ${short(result.commit)}: ${[stepText(result.build), stepText(result.tests)].filter(Boolean).join('; ')}.`, file: join(deps, 'baseline.json') }
    case 'tests':
      return { ok: result.ok, report: `${result.command} at ${short(result.commit)}: exit ${result.status}.${result.output ? `\n${result.output}` : ''}`, status: result.status, commit: result.commit }
    case 'scan': {
      // Each count names its unit: a finding is one advisory at one site (N5).
      const gate = gateSites(result.findings)
      const counts = { findings: result.findings.length, sites: new Set(result.findings.map((f) => `${f.package}@${f.version}`)).size, gateFindings: result.findings.filter((f) => f.gate).length, gateSites: gate.length }
      const lines = [
        `Scan round ${result.round}: ${counts.findings} finding(s) at ${counts.sites} site(s); in the gate ${counts.gateFindings} finding(s) at ${counts.gateSites} site(s); enrichment KEV ${result.enrichment.kev}, EPSS ${result.enrichment.epss}.`,
        `Gate: ${list(gate)}.`,
        ...(result.stale.length ? [`Stale lock files: ${result.stale.join(', ')}.`] : []),
        ...result.notes,
        ...(result.expired.length ? [`Expired: ${result.expired.map((e) => `${e.kind} ${e.key}`).join(', ')}.`] : [])
      ]
      return { ok: true, report: lines.join('\n'), round: result.round, ...counts, file: join(deps, `scan-r${result.round}.json`) }
    }
    case 'plan': {
      // A parent bump moves the parents, not the site: the line names their moves only (N4).
      const move = (e) => (e.parents ? ` (${parentMoves(e)})` : e.target ? ` ${e.target}` : '')
      // A raised target names its evidence (F7): the advisory that sets the lowest fix and those
      // that hold the releases passed over.
      const raised = (e) => (e.lowestFix ? ` (the lowest fix ${e.lowestFix.version}, set by ${e.lowestFix.advisory}, is held by ${list(e.unsafeBy ?? [])})` : '')
      const check = (e) => `${raised(e)}${e.targetCheck ? ` (safe target: ${e.targetCheckReason})` : ''}`
      const line = (e) => `- ${e.key}: ${e.kind}${move(e)}${e.kind === 'parent' ? '' : check(e)}`
      const parked = (e) => `${line(e)}${e.why ? `, ${e.why}` : ''}${e.broke ? ', broke the tests' : ''}`
      const lines = [`Plan round ${result.round}: ${result.loop.length} site(s) in the loop, ${result.residual.length} to the residual.`, ...result.loop.map(line), ...result.residual.map((e) => `${parked(e)} (residual)`)]
      return { ok: true, report: lines.join('\n'), round: result.round, loop: result.loop.length, residual: result.residual.length, file: join(deps, `plan-r${result.round}.json`) }
    }
    case 'apply': {
      if (values.rulings) {
        // Only a run with nothing to carry out writes no record; it says what comes next.
        if (result.next !== undefined) return { ok: result.ok, report: result.next, commit: null, next: result.next }
        // A staged run whose build or suite failed writes no record: its refusal names the log.
        if (result.good === undefined) return { ok: false, report: result.refusal, refusal: result.refusal }
        const n = Math.max(0, ...rulingRuns(root, change))
        const report = `Rulings run ${n}: good ${list(result.good)}${result.code?.length ? `, code ${list(result.code)}` : ''}, bad ${list(result.bad.map(badText))}; commit ${short(result.commit) ?? 'none'}.${result.refusal ? `\n${result.refusal}` : ''}`
        return { ok: result.ok, report, ...pick(result, ['good', 'code', 'bad', 'commit', 'rescanRound', 'refusal']), file: join(deps, rulingRecord(n)) }
      }
      const report = `Apply round ${result.round}: good ${list(result.good)}, bad ${list(result.bad.map(badText))}; commit ${short(result.commit) ?? 'none'}.`
      return { ok: result.ok, report, round: result.round, good: result.good, bad: result.bad, commit: result.commit, file: join(deps, `apply-r${result.round}.json`) }
    }
    case 'stage':
      if (!result.ok) return { ok: false, report: result.refusal, refusal: result.refusal }
      return { ok: true, report: `Staged ${list(result.keys)}. ${result.next}`, keys: result.keys, next: result.next }
    case 'unstage':
      return { ok: true, report: `Unstaged ${list(result.keys)}; ${stepText(result.install)}.`, keys: result.keys }
    case 'residual-input':
      if (result.empty) return { ok: true, empty: true, report: 'No open item: the residual is empty.', next: result.next }
      return { ok: true, report: `${result.items} item(s) for ${result.name}: ${at(result.file)}.`, ...pick(result, ['file', 'name', 'agent', 'model', 'replyFile', 'items', 'next']) }
    case 'residual-check':
      if (!result.ok) return { ok: false, report: result.errors.join('\n'), errors: result.errors, next: result.next }
      return { ok: true, report: judgments(result.items).join('\n'), items: result.items.length, next: result.next, file: join(deps, 'residual.json') }
    case 'decide':
      if (!result.ok) return { ok: false, report: result.errors.join('\n'), errors: result.errors }
      return { ok: true, report: `Recorded ${result.rulings.map((r) => `${r.key} ${r.kind}`).join(', ')}. Next: ${result.next}.`, next: result.next, file: join(deps, 'decisions.json') }
    case 'converge':
      return {
        ok: true,
        report: `Round ${values.round}: next ${result.next}; open in the gate ${list(result.open)}; closed ${result.closed.length} finding(s); new sites ${list(result.introduced)}${result.untried?.length ? `; a patch or minor fix not tried yet at ${list(result.untried)}` : ''}${result.recheck?.length ? `; the registry check failed at ${list(result.recheck)}, asked again` : ''}.`,
        next: result.next,
        file: join(deps, `converge-r${values.round}.json`)
      }
    case 'review-context':
      return { ok: true, report: `The review context is written: ${at(result.file)}.`, file: result.file }
    case 'report': {
      // The debt lines are those of deps.md's Summary, each with its id in the debt store (N6).
      const lines = [result.gate, ...(result.debts.length ? [`Debt, in the debt store ${result.debtRoot}:`, ...result.debts.map((d) => `- ${d}`)] : ['Debt: none.']), `VEX: ${result.vex ? at(result.vex) : 'none'}.`]
      return { ok: true, report: lines.join('\n'), gate: result.gate, debts: result.debts.length, file: join(CHANGES_DIR, change, 'deps.md') }
    }
    case 'commit':
      return { ok: true, report: result.commit ? `Committed the records: ${short(result.commit)}.` : 'Nothing to commit: the records are committed.', commit: result.commit }
    case 'status':
      return {
        ok: true,
        report: `Resume at ${result.step}${result.round !== null ? `, round ${result.round}` : ''}; the next scan is round ${result.scanRound}.`,
        step: result.step,
        round: result.round,
        scanRound: result.scanRound
      }
    default:
      return result
  }
}

function pick(object, keys) {
  return Object.fromEntries(keys.filter((k) => object[k] !== undefined).map((k) => [k, object[k]]))
}
