// The end of a dependency audit: deps.md's Policy and Summary, the VEX of the not_affected rulings
// and the due-dated debt (Ruling 4), written to the ledger and to the debt store (N12). Every line
// comes from the records; the model writes none.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addEntry, listTree, removeEntry } from '../debt.mjs'
import { CHANGES_DIR } from '../layout.mjs'
import { appendRecord, listRecords } from '../ledger.mjs'
import { readDebtRoot, readRegistry } from '../registry.mjs'
import { readSettings, depsOf } from '../settings.mjs'
import { Refusal } from './baseline.mjs'
import { parentMoves } from './brief.mjs'
import { appliedFixes, fixText, installedView } from './context.mjs'
import { readRecord, recordsDir, writeRecord } from './exec.mjs'
import { LOCKFILES } from './manager.mjs'
import { targetOf } from './plan.mjs'
import { compare, kindOf } from './semver.mjs'
import { ACCEPT_KINDS, openState, rulingRecord, rulingRuns } from './status.mjs'

// The block of the debt store that holds the audit's debt, and its root-index row.
export const DEBT_BLOCK = 'deps'
const DEBT_COVERS = 'Known vulnerabilities of dependencies that a dependency audit left open'
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies']

const CLASSES = ['kev', 'malicious', 'runtime-high', 'runtime-medium', 'runtime-low', 'dev']
const DUE_DAYS = { 'runtime-medium': 90, 'runtime-low': 180, dev: 180 }
const GATE_DAYS = 30
const JUSTIFICATIONS = new Set(['component_not_present', 'vulnerable_code_not_present', 'vulnerable_code_not_in_execute_path', 'vulnerable_code_cannot_be_controlled_by_adversary', 'inline_mitigations_already_exist'])
const SECTION = /^##[ \t]+(.+?)[ \t]*$/

export const POLICY_LINES = [
  'In KEV or a malicious package (`MAL-*`), any scope: must close.',
  'Critical or High (CVSS 7.0 or more), or no CVSS score, runtime: must close.',
  'Medium or Low, runtime: close when a patch or minor update exists; else debt, due in 90 or 180 days.',
  'Not KEV and not `MAL-*`, dev: close when a patch or minor update exists; else report only.',
  '`not_affected` (VEX): leaves the gate; the model gives the justification, the developer confirms.'
]

const today10 = () => new Date().toISOString().slice(0, 10)

export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const site = (f) => `${f.package}@${f.version}`
const purl = (name, version) => `pkg:npm/${name.startsWith('@') ? `%40${name.slice(1)}` : name}@${version}`

// Replaces the body of `## <heading>` (up to the next `##` heading), or appends the section.
export function setSection(text, heading, body) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => SECTION.exec(l)?.[1] === heading)
  const block = [`## ${heading}`, '', ...body, '']
  if (start === -1) return `${text.replace(/\s*$/, '')}\n\n${block.join('\n')}`
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => SECTION.test(l))
  const after = end === -1 ? [] : rest.slice(end)
  return [...lines.slice(0, start), ...block, ...after].join('\n').replace(/\s*$/, '\n')
}

function scanRounds(root, change) {
  const dir = recordsDir(root, change)
  if (!existsSync(dir)) return []
  return readdirSync(dir).map((f) => /^scan-r(\d+)\.json$/.exec(f)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b)
}

const counts = (scan) => CLASSES.map((c) => `${c} ${scan.findings.filter((f) => f.class === c).length}`).join(', ')

// The apply records: every loop round, then every `apply --rulings` run in order (Ru5).
function applyRecords(root, change) {
  const dir = existsSync(recordsDir(root, change)) ? readdirSync(recordsDir(root, change)) : []
  const rounds = dir.filter((f) => /^apply-r\d+\.json$/.test(f)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return [...rounds, ...rulingRuns(root, change).map(rulingRecord)]
}

// The applied fix of each closed finding key, with the version the lock file now holds (Ru7).
function fixesOf(root, change, manager) {
  const view = installedView(root, change, manager)
  const fixes = new Map()
  for (const fix of appliedFixes(root, change)) {
    const text = fixText(view, fix)
    if (text !== null) for (const k of fix.entry.keys ?? []) fixes.set(k, text)
  }
  return fixes
}

const BROKE = [[/-build\.log$/, 'the build'], [/-tests\.log$/, 'the tests'], [/-update-\d+\.log$/, 'the update command'], [/-install\.log$/, 'the install']]

const KIND_WHY = { major: 'major only', none: 'no fix' }

// Why an open Medium or Low site is debt, from the records (N3): `no fix` when an advisory has
// none, `major only` when the fix is a major step, the same when the last plan that judged the
// site found no patch or minor fix (kind none or major, F1), `registry check failed` when its last
// plan could not ask the registry or OSV (wave 3b), `not tried` when no plan judged the
// site, else `tried, <why>` with what the last plan or apply record says. A broken update names
// its apply record in the change, which the archive keeps, not its log (F6); a parent bump names
// the parents' moves (F5).
function debtWhy(root, change, list) {
  const targets = list.map(targetOf)
  if (targets.includes(null)) return 'no fix'
  const key = site(list[0])
  const dir = existsSync(recordsDir(root, change)) ? readdirSync(recordsDir(root, change)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : []
  const judged = (record) => [...(record?.entries ?? []), ...(record?.skipped ?? [])]
  const entries = dir.filter((f) => /^plan-r\d+\.json$/.test(f)).flatMap((f) => judged(readRecord(root, change, f)).filter((e) => e.key === key).map((e) => ({ ...e, record: f })))
  // Wave 3b: a last plan whose registry or OSV check failed never reads as major only.
  const last = entries.at(-1)
  if (last && (last.parentCheck === 'failed' || last.targetCheck === 'failed')) return `registry check failed (record deps/${last.record})`
  const target = targets.reduce((a, b) => (compare(b, a) > 0 ? b : a))
  if (kindOf(list[0].version, target) === 'major') return 'major only'
  if (entries.length === 0) return 'not tried'
  if (KIND_WHY[last.kind]) return KIND_WHY[last.kind]
  const bad = applyRecords(root, change).flatMap((f) => (readRecord(root, change, f)?.bad ?? []).map((b) => ({ ...b, record: f }))).filter((b) => b.key === key).at(-1)
  const move = last.kind === 'parent' && (last.parents ?? []).length > 0 ? `parent (${parentMoves(last)})` : `${last.kind} to ${last.target}`
  if (last.why) return `tried, ${last.kind} parked as ${last.why}`
  if (bad) return `tried, ${move}: ${bad.why ?? `${BROKE.find(([pattern]) => pattern.test(bad.log ?? ''))?.[1] ?? 'a step'} broke`} (record deps/${bad.record})`
  return `tried, ${move} left it open`
}

// The anchor of a site's debt entry: the root manifest for a package it declares, else the lock
// file.
function anchorOf(root, manager, name) {
  let pkg = {}
  try {
    pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  } catch {
    // No manifest to read: the lock file is the anchor.
  }
  return DEP_FIELDS.some((f) => Object.hasOwn(pkg[f] ?? {}, name)) ? 'package.json' : LOCKFILES[manager] ?? LOCKFILES.npm
}

// The sites whose update an apply record names as bad, each once, with the target of the plan
// entry and what broke, read from the name of the log.
function brokenOf(root, change, last) {
  const dir = existsSync(recordsDir(root, change)) ? readdirSync(recordsDir(root, change)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : []
  const targets = new Map()
  for (const f of dir.filter((x) => /^plan-r\d+\.json$/.test(x))) for (const e of readRecord(root, change, f)?.entries ?? []) targets.set(e.key, e.target)
  const open = new Set(last.findings.map(site))
  const broken = new Map()
  for (const f of applyRecords(root, change)) {
    for (const b of readRecord(root, change, f)?.bad ?? []) {
      if (broken.has(b.key)) continue
      const what = BROKE.find(([pattern]) => pattern.test(b.log ?? ''))?.[1] ?? 'a step'
      const why = b.why ?? `${what} broke, log ${b.log ?? 'none'}`
      broken.set(b.key, `- ${b.key}${targets.get(b.key) ? ` (update to ${targets.get(b.key)})` : ''}: ${why}; ${open.has(b.key) ? 'still open' : 'closed by a later step'}`)
    }
  }
  return [...broken.values()]
}

export function report(root, change, { today = today10(), env = process.env } = {}) {
  const rounds = scanRounds(root, change)
  if (rounds.length === 0) throw new Refusal('no scan record: run deps.mjs scan first')
  // The debt goes to the debt store (N12): with no store, the report writes nothing.
  const debtRoot = readDebtRoot(root)
  if (debtRoot === null) {
    throw new Refusal(
      readRegistry(root) === null
        ? 'the project has no ADF registry, so no debt store: run /adf:init, then deps.mjs settings --debt-root <path> --commit, and run report again'
        : `the registry sets no debt.root, the debt store the report writes to: run deps.mjs settings --debt-root <path> --commit --root ${root} (deps.mjs check proposes one), and run report again`
    )
  }
  const first = readRecord(root, change, `scan-r${rounds[0]}.json`)
  const last = readRecord(root, change, `scan-r${rounds.at(-1)}.json`)
  const decisions = readRecord(root, change, 'decisions.json')
  const rulings = decisions?.rulings ?? []
  const ruled = new Map(rulings.map((r) => [r.key, r]))
  // Ru6: the open state that status and decide read.
  const state = openState(root, change)
  if (state.rescan !== null) throw new Refusal(`the last apply --rulings run has no rescan: run deps.mjs scan --round ${state.rescan} first`)
  const named = (which) => state.sites.filter((x) => which.includes(x.state))
  const unruled = named(['unruled']).map((x) => x.key)
  if (unruled.length > 0) throw new Refusal(`the last scan has gate findings with no ruling: ${unruled.join(', ')}; run deps.mjs decide first`)
  const unclosed = named(['failed', 'unclosed'])
  if (unclosed.length > 0) throw new Refusal(`the last scan still has gate findings after a fix ruling: ${unclosed.map((x) => `${x.key} (${x.ruling.kind})`).join(', ')}; its fix did not close the finding, so run deps.mjs decide again`)
  const pending = named(['pending'])
  if (pending.length > 0) throw new Refusal(`fix rulings wait for their update: ${pending.map((x) => `${x.key} (${x.ruling.kind})`).join(', ')}; run deps.mjs apply --rulings first`)

  const items = new Map((readRecord(root, change, 'residual.json')?.items ?? []).map((i) => [i.key, i]))
  const findingsOf = (key) => last.findings.filter((f) => site(f) === key)
  const idsOf = (key) => {
    const ids = [...new Set(findingsOf(key).flatMap((f) => f.ids))].sort()
    return ids.length > 0 ? ids : (items.get(key)?.ids ?? [])
  }
  // The worst class of a site's findings (Ru6).
  const worst = (list) => list.map((f) => f.class).sort((a, b) => CLASSES.indexOf(a) - CLASSES.indexOf(b))[0]
  const classOf = (key) => worst(findingsOf(key)) ?? items.get(key)?.class ?? 'runtime-high'

  // Debt (Ruling 4): one entry per site, at the worst class of its findings (Ru6).
  const wanted = new Map()
  for (const r of rulings.filter((x) => x.kind === 'debt' && findingsOf(x.key).length > 0)) {
    wanted.set(r.key, { key: r.key, ids: idsOf(r.key), days: DUE_DAYS[classOf(r.key)] ?? GATE_DAYS, reason: `${classOf(r.key)}: ${r.note || 'ruled debt'}` })
  }
  // A not_affected site's VEX statement lists every id of the site, so none of them is debt.
  const notAffected = new Set(rulings.filter((r) => r.kind === 'not_affected').map((r) => r.key))
  const open = last.findings.filter((f) => !f.rule && (f.class === 'runtime-medium' || f.class === 'runtime-low') && !wanted.has(site(f)) && !notAffected.has(site(f)))
  const bySite = new Map()
  for (const f of open) bySite.set(site(f), [...(bySite.get(site(f)) ?? []), f])
  for (const [key, list] of bySite) {
    const cls = worst(list)
    wanted.set(key, { key, ids: [...new Set(list.flatMap((f) => f.ids))].sort(), days: DUE_DAYS[cls], reason: `${cls}: open after the last scan; ${debtWhy(root, change, list)}` })
  }
  // One open debt entry per site (Ru6), in the ledger and in the debt store (N12): a site's entry
  // stays while it is due as early as the new one; a new entry due earlier (a worse class) takes
  // the ids of both and supersedes it. An entry whose site is no debt any more is dropped. The
  // ledger record is resolved as tech-debt at its store entry, so archive has nothing to place.
  const DUE = / \(due (\d{4}-\d{2}-\d{2})\)$/
  const tree = join(root, debtRoot)
  const records = listRecords(root, change)
  const dropped = new Set(records.filter((r) => r.kind === 'resolve' && r.as === 'accepted').map((r) => r.debt))
  const placedAt = (record) => listRecords(root, change).filter((r) => r.kind === 'resolve' && r.debt === record.id && r.as === 'tech-debt').at(-1)?.where ?? null
  const existing = new Map(records.filter((r) => r.kind === 'debt' && !dropped.has(r.id)).map((r) => [r.what.split(' ')[0], r]))
  const unplace = (record, why) => {
    const where = placedAt(record)
    if (where !== null && listTree(tree).entries.some((e) => e.id === where)) removeEntry(tree, { id: where })
    appendRecord(root, change, 'resolve', { debt: record.id, as: 'accepted', where: why }, { env })
  }
  let added = 0
  for (const w of wanted.values()) {
    const due = addDays(today, w.days)
    const old = existing.get(w.key)
    const oldDue = old ? (DUE.exec(old.what)?.[1] ?? null) : null
    if (old && (oldDue === null || oldDue <= due)) continue
    const oldIds = old ? (old.what.replace(DUE, '').split(' ')[1] ?? '').split(',').filter(Boolean) : []
    const base = `${w.key} ${[...new Set([...w.ids, ...oldIds])].sort().join(',')}`.trim()
    const { record } = appendRecord(root, change, 'debt', { what: `${base} (due ${due})`, reason: w.reason }, { env })
    if (old) unplace(old, `superseded by ${record.id}`)
    existing.set(w.key, record)
    added += 1
  }
  for (const [key, record] of existing) {
    if (wanted.has(key)) continue
    unplace(record, 'closed by a later step of the audit')
    existing.delete(key)
  }
  const debts = []
  for (const record of existing.values()) {
    const due = DUE.exec(record.what)?.[1] ?? null
    const base = record.what.replace(DUE, '')
    const name = base.slice(0, base.split(' ')[0].lastIndexOf('@'))
    // The site, its ids separated by ", ", and the reason after " — ": two separators that differ
    // (wave 3b). The ledger record keeps its own `what` form.
    const [siteKey, idList = ''] = base.split(' ')
    const shown = `${siteKey}${idList ? ` ${idList.split(',').join(', ')}` : ''}`
    const { entry } = addEntry(tree, { block: DEBT_BLOCK, title: `${shown} — ${record.reason}`, anchors: [anchorOf(root, last.manager ?? 'npm', name)], class: 'debt', source: change, covers: DEBT_COVERS, due })
    if (placedAt(record) !== entry.id) appendRecord(root, change, 'resolve', { debt: record.id, as: 'tech-debt', where: entry.id }, { env })
    debts.push(`${shown}: due ${due ?? 'none'}, ${record.reason} (${entry.id})`)
  }

  // VEX.
  const statements = rulings.filter((r) => r.kind === 'not_affected').map((r) => {
    const found = findingsOf(r.key)
    const ids = idsOf(r.key)
    const cves = [...new Set(found.flatMap((f) => f.cves ?? []))].sort()
    const name = cves[0] ?? ids[0] ?? r.key
    const at = r.key.lastIndexOf('@')
    const given = items.get(r.key)?.justification
    const justified = JUSTIFICATIONS.has(given)
    if (!justified && !r.note) throw new Refusal(`${r.key} is ruled not_affected with neither an OpenVEX justification nor a note; run deps.mjs decide again with a justification or a note`)
    return {
      vulnerability: { name, aliases: [...new Set([...ids, ...cves])].filter((a) => a !== name) },
      products: [{ '@id': purl(r.key.slice(0, at), r.key.slice(at + 1)) }],
      status: 'not_affected',
      ...(justified ? { justification: given } : { impact_statement: r.note })
    }
  })
  const vexPath = join(recordsDir(root, change), 'vex.json')
  if (statements.length > 0) {
    writeRecord(root, change, 'vex.json', { '@context': 'https://openvex.dev/ns/v0.2.0', '@id': `urn:adf:deps:${change}`, author: 'adf', timestamp: `${today}T00:00:00.000Z`, version: 1, statements })
  } else rmSync(vexPath, { force: true })

  // deps.md.
  // Ru6: a debt or not_affected ruling closes a gate finding for the gate count. The refusals
  // above leave no other open gate finding.
  const accepted = last.findings.filter((f) => f.gate && ACCEPT_KINDS.has(ruled.get(site(f))?.kind))
  const gate = accepted.length === 0 ? 'Gate: clean' : `Gate: clean; ${accepted.length} gate finding${accepted.length === 1 ? '' : 's'} ruled debt or not_affected`
  const deps = depsOf(readSettings(root))
  const policy = [...POLICY_LINES, '', `Runtime scope: ${deps.runtimeScope}.`, `Package manager: ${last.manager}.`]
  const fixes = fixesOf(root, change, last.manager ?? 'npm')
  const nowKeys = new Set(last.findings.map((f) => f.key))
  const closed = first.findings.filter((f) => !nowKeys.has(f.key)).map((f) => `- ${f.key}: ${fixes.get(f.key) ?? 'closed outside the plan'}`)
  const broken = brokenOf(root, change, last)
  const summary = [
    gate,
    '',
    `Before (round ${first.round}): ${counts(first)}.`,
    `After (round ${last.round}): ${counts(last)}.`,
    '',
    'Closed:',
    ...(closed.length > 0 ? closed : ['- none']),
    ...(broken.length > 0 ? ['', 'Broken updates:', ...broken] : []),
    '',
    'Rulings:',
    ...(rulings.length > 0 ? rulings.map((r) => `- ${r.key}: ${r.kind}${r.note ? ` - ${r.note}` : ''}`) : ['- none']),
    '',
    // The debt entries the report prints, with their ids in the debt store (N6).
    'Debt:',
    ...(debts.length > 0 ? debts.map((d) => `- ${d}`) : ['- none']),
    '',
    `Stale lock files: ${last.stale.length > 0 ? last.stale.join(', ') : 'none'}.`,
    `Enrichment: KEV ${last.enrichment.kev}, EPSS ${last.enrichment.epss}.`,
    ...(last.notes.length > 0 ? ['Notes:', ...last.notes.map((n) => `- ${n}`)] : []),
    ...(last.expired.length > 0 ? ['Expired rules:', ...last.expired.map((e) => `- ${e.kind} ${e.key} (until ${e.until})`)] : [])
  ]
  const file = join(root, CHANGES_DIR, change, 'deps.md')
  mkdirSync(join(root, CHANGES_DIR, change), { recursive: true })
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '# deps\n\n## Goal\n\n'
  writeFileSync(file, setSection(setSection(text, 'Policy', policy), 'Summary', summary))
  return { ok: true, gate, summary: summary.join('\n'), vex: statements.length > 0 ? vexPath : null, debts, added, debtRoot }
}
