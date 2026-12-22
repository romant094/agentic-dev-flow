// The end of a dependency audit: deps.md's Policy and Summary, the VEX of the not_affected rulings
// and the due-dated debt (Ruling 4). Every line comes from the records; the model writes none.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHANGES_DIR } from '../layout.mjs'
import { appendRecord, listRecords } from '../ledger.mjs'
import { readSettings, depsOf } from '../settings.mjs'
import { Refusal } from './baseline.mjs'
import { appliedFixes, fixText, installedView } from './context.mjs'
import { readRecord, recordsDir, writeRecord } from './exec.mjs'
import { ACCEPT_KINDS, openState, rulingRecord, rulingRuns } from './status.mjs'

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
    wanted.set(key, { key, ids: [...new Set(list.flatMap((f) => f.ids))].sort(), days: DUE_DAYS[cls], reason: `${cls}: open after the last scan, no patch or minor update closed it` })
  }
  // One open debt entry per site (Ru6): a site's open entry stays while it is due as early as the
  // new one; a new entry due earlier (a worse class) takes the ids of both and supersedes it.
  const DUE = / \(due (\d{4}-\d{2}-\d{2})\)$/
  const existing = new Map(listRecords(root, change, { unresolvedOnly: true }).filter((r) => r.kind === 'debt').map((r) => [r.what.split(' ')[0], r]))
  const debts = []
  for (const w of wanted.values()) {
    const due = addDays(today, w.days)
    const old = existing.get(w.key)
    const oldDue = old ? (DUE.exec(old.what)?.[1] ?? null) : null
    if (old && (oldDue === null || oldDue <= due)) continue
    const oldIds = old ? (old.what.replace(DUE, '').split(' ')[1] ?? '').split(',').filter(Boolean) : []
    const base = `${w.key} ${[...new Set([...w.ids, ...oldIds])].sort().join(',')}`.trim()
    const { record } = appendRecord(root, change, 'debt', { what: `${base} (due ${due})`, reason: w.reason }, { env })
    if (old) appendRecord(root, change, 'resolve', { debt: old.id, as: 'accepted', where: `superseded by ${record.id}` }, { env })
    existing.set(w.key, record)
    debts.push(base)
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
    `Stale lock files: ${last.stale.length > 0 ? last.stale.join(', ') : 'none'}.`,
    `Enrichment: KEV ${last.enrichment.kev}, EPSS ${last.enrichment.epss}.`,
    ...(last.notes.length > 0 ? ['Notes:', ...last.notes.map((n) => `- ${n}`)] : []),
    ...(last.expired.length > 0 ? ['Expired rules:', ...last.expired.map((e) => `- ${e.kind} ${e.key} (until ${e.until})`)] : [])
  ]
  const file = join(root, CHANGES_DIR, change, 'deps.md')
  mkdirSync(join(root, CHANGES_DIR, change), { recursive: true })
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '# deps\n\n## Goal\n\n'
  writeFileSync(file, setSection(setSection(text, 'Policy', policy), 'Summary', summary))
  return { ok: true, gate, summary: summary.join('\n'), vex: statements.length > 0 ? vexPath : null, debts }
}
