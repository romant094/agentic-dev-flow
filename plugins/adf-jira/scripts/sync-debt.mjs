#!/usr/bin/env node
// The deterministic steps of /adf-jira:sync-debt (lib/sync-debt.mjs), one JSON result each on
// stdout; exit 1 on a refusal or a result with ok false, exit 2 on a usage error. The debt tree
// is read and written only through the core's debt CLI (core-debt.mjs), in the current
// checkout; plans go to .adf/jira/sync-debt/ in the main checkout. `state`, `check-groups` and
// `plan` read Jira, read-only; `track` stays offline. apply-plan.mjs applies the plans, on the
// developer's yes.
//
//   sync-debt.mjs state [--epic <KEY>]
//       { ok, root, epic, initial, order, groups: [{ key, entries: [entry], issue: { status,
//         initial, done, summary, resolution } | null }], missing: [key], foreign: [key],
//         closed: [{ key, status, resolution, entries: [id] }],
//         candidates: { file, children, bugs, lines }, mentions: { groups, entries },
//         keyless: [entry + related: { groups: [{ key, by }], entries: [{ id, by }] }] }
//       entry { id, block, subBlock, title, anchors, class, files }; `by` names block,
//       sub-block, anchor-file. The epic is --epic (conventions.md) or config.debtEpic.
//       candidates.file lists the open epic children and open bugs no entry holds.
//   sync-debt.mjs check-groups --file <grouping.json> [--type <issue type>] [--epic <KEY>]
//       the agent's grouping against the tree and Jira, read-only: a join names a tree group or an
//       unclaimed candidate while its issue is in the initial status; a new group carries the
//       priority the create screen of --type takes (--type is required when the grouping
//       creates a group), an optional one-line justification and relates keys that exist in the
//       allowlist. Reads each tree group's issue and the other keys the grouping names. { ok, errors, join, create, wait }
//   sync-debt.mjs plan --file <grouping.json> [--type <issue type> --attach parent|epic-link
//                 --assignee <JIRA_PM>|<JIRA_ASSIGNEE>|<JIRA_QA>|none] [--epic <KEY>]
//                 [--relates <link type>]
//       the plans, after the same Jira read as check-groups: a create row per new group (with
//       its priority, the assignee, the justification line and a link to each key of its relates
//       and mentions), an edit row per group whose issue is in the initial status (joined
//       candidates included; one descriptionBlock step), and a link row per open existing group
//       whose entries mention keys. Each mentioned key is read once; a key Jira does not know
//       gets no link and one preview line. --type, --attach and --assignee are required when a
//       new group is filed; --relates (default Relates) is checked against the profile's link
//       types when a link step is built. { ok, plans: { create, edit, link }, rows, waiting,
//       preview }
//   sync-debt.mjs track --plan <plan.json> [--plan <plan.json>]
//       after apply: each applied row's key into its entries (core `track`), then the core's
//       check. A create row that made its issue and failed a later step tracks its entries to
//       that key and is listed in createdUnfinished. A link plan's rows are reported (linked,
//       notApplied) and write nothing. { ok, tracked, waiting, untouched, notApplied,
//       createdUnfinished, created, updated, unchanged, linked, errors, check }
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { callCore } from './core-debt.mjs'
import { JiraClient } from './lib/client.mjs'
import { loadConfig, loadContext } from './lib/context.mjs'
import { groupIssues, isDone, mentionsOf, readCandidates, readIssue } from './lib/debt-jira.mjs'
import { loadDebtTemplate } from './lib/debt-description.mjs'
import { isMain } from './lib/main.mjs'
import { assertPlanIgnored, loadPlan, plansDir, projectOf, savePlan } from './lib/plan.mjs'
import { isIgnored, isStale, MAX_AGE_DAYS, readDiscovered } from './lib/profile.mjs'
import { kindOf } from './lib/tracker.mjs'
import { buildPlans, checkGrouping, debtState, ISSUE_KEY, PlanRefusal, trackResults } from './lib/sync-debt.mjs'

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const USAGE = `usage:
  sync-debt.mjs state [--epic <KEY>]
  sync-debt.mjs check-groups --file <grouping.json> [--type <issue type>] [--epic <KEY>]
  sync-debt.mjs plan --file <grouping.json> [--type <issue type> --attach parent|epic-link --assignee <JIRA_PM>|<JIRA_ASSIGNEE>|<JIRA_QA>|none] [--epic <KEY>] [--relates <link type>]
  sync-debt.mjs track --plan <plan.json> [--plan <plan.json>]`

export class UsageError extends Error {}

const TAKES = { state: ['epic'], 'check-groups': ['file', 'type', 'epic'], plan: ['file', 'type', 'attach', 'epic', 'assignee', 'relates'], track: ['plan'] }
const REQUIRED = { 'check-groups': ['file'], plan: ['file'], track: ['plan'] }

function parse(argv) {
  const [command, ...rest] = argv
  if (!Object.hasOwn(TAKES, command ?? '')) throw new UsageError(USAGE)
  const values = {}
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i]
    const value = rest[i + 1]
    if (!flag.startsWith('--') || value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value\n${USAGE}`)
    const name = flag.slice(2)
    if (!TAKES[command].includes(name)) throw new UsageError(`${command} takes no ${flag}\n${USAGE}`)
    if (name === 'plan') values.plan = [...(values.plan ?? []), value]
    else if (values[name] !== undefined) throw new UsageError(`${flag} is given twice`)
    else values[name] = value
  }
  const missing = (REQUIRED[command] ?? []).filter((k) => values[k] === undefined)
  if (missing.length) throw new UsageError(`${command} needs --${missing.join(', --')}\n${USAGE}`)
  return { command, values }
}

function readJson(cwd, file) {
  let text
  try {
    text = readFileSync(resolve(cwd, file), 'utf8')
  } catch {
    throw new PlanRefusal(`cannot read ${file}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new PlanRefusal(`${file} is not JSON: ${error.message}`)
  }
}

function treeState(cwd, core) {
  const listed = callCore(['list', '--kind', 'debt', '--root', cwd], { cwd, core })
  if (listed.ok === false) throw new PlanRefusal(`the core's debt list refused: ${listed.error}`)
  return debtState(listed)
}

// The debt epic: --epic (the team's conventions.md) wins over config.debtEpic, which is kept for
// a host that set it. Two different keys are refused, both named.
export function debtEpic(values, config) {
  const given = values.epic ?? null
  const configured = config.debtEpic ?? null
  if (given !== null && !/^[A-Z][A-Z0-9]*-\d+$/.test(given)) throw new PlanRefusal(`--epic ${given} is not an issue key`)
  if (given !== null && configured !== null && given !== configured) {
    throw new PlanRefusal(`--epic ${given} differs from config.debtEpic ${configured}; keep one debt epic (conventions.md) and drop the other`)
  }
  return given ?? configured
}

// The keys a grouping names that no tree group answers for: each join key that is no tree group,
// and each relates key. Only well-formed keys; the check reports the others.
export function namedKeys(grouping, tree) {
  const groups = new Set(tree.groups.map((g) => g.key))
  const list = (name) => (Array.isArray(grouping?.[name]) ? grouping[name] : [])
  const keys = [
    ...list('join').map((j) => j?.key).filter((k) => !groups.has(k)),
    ...list('create').flatMap((c) => (Array.isArray(c?.relates) ? c.relates : []))
  ]
  return [...new Set(keys.filter((k) => typeof k === 'string' && ISSUE_KEY.test(k)))]
}

// Reads the named keys, one GET each, never one outside the allowlist: Map<key, { status, initial,
// done, candidate } | null>, null when the key is outside the allowlist or Jira does not know it.
// A candidate is an issue whose parent or Epic Link is the epic, or a bug, that no tree entry holds
// (`held`: the tracked keys). `plan` reads the same keys the same way.
export async function readNamed(client, keys, { epic, facts, held, initial, allowlist }) {
  const epicLink = facts.fieldMap?.['Epic Link']
  const named = new Map()
  for (const key of keys) {
    if (!allowlist.includes(projectOf(key))) {
      named.set(key, null)
      continue
    }
    const issue = await readIssue(client, key, ['status', 'issuetype', 'parent', ...(epicLink ? [epicLink] : [])])
    if (issue === null) {
      named.set(key, null)
      continue
    }
    const f = issue.fields ?? {}
    const status = f.status?.name ?? null
    const ofEpic = epic !== null && epic !== undefined && (f.parent?.key === epic || (epicLink !== undefined && f[epicLink] === epic))
    named.set(key, {
      status,
      initial: initial !== undefined && initial !== null && status === initial,
      done: isDone(issue),
      candidate: !held.has(key) && (ofEpic || kindOf(f.issuetype) === 'bug')
    })
  }
  return named
}

// The tree's groups with their issues, and the keys the tree tracks (`held`).
async function readGroups(client, tree, { initial, allowlist }) {
  const read = await groupIssues(client, tree, { initial, allowlist })
  return { ...read, held: new Set(tree.groups.map((g) => g.key)) }
}

// The keys the entry titles name (mentionsOf: allowlisted keys only) that no tree group answers
// for, sorted.
export function mentionKeys(mentions, tree) {
  const groups = new Set(tree.groups.map((g) => g.key))
  return [...new Set(Object.values(mentions.entries).flat())].filter((k) => !groups.has(k)).sort()
}

// Everything checkGrouping needs from Jira, read the one way `check-groups` and `plan` share: each
// tree group's issue (inside the allowlist) and the other keys the grouping names. With `mentions`
// (plan), the mention keys too, so a link is planned only to a key Jira knows. Each key is read
// once. Returns { state, ctx }: state is the tree with groups[].issue (and missing, foreign), ctx
// is checkGrouping's.
export async function readGroupingContext(client, { tree, grouping, epic, facts, allowlist, initial, type, mentions }) {
  const { groups, missing, foreign, held } = await readGroups(client, tree, { initial, allowlist })
  const keys = [...new Set([...namedKeys(grouping, tree), ...(mentions === undefined ? [] : mentionKeys(mentions, tree))])]
  const named = await readNamed(client, keys, { epic, facts, held, initial, allowlist })
  const project = epic !== null && epic !== undefined ? projectOf(epic) : facts.project?.key
  return { state: { ...tree, groups, missing, foreign }, ctx: { named, allowlist, facts, type, project, initial } }
}

const candidateLine = (c) => `${c.key} ${c.type} ${c.status} ${c.summary}`

// state's Jira reads: the group issues, the closed and missing groups, the candidates (written to
// a file in the plans directory) and the mentions.
async function jiraState({ client, env, config, facts, projectDir, tree, epic, now, ignored }) {
  const allowlist = env.allowedProjects
  if (epic !== null) {
    if (!allowlist.includes(projectOf(epic))) throw new PlanRefusal(`the debt epic ${epic} is outside the allowlist (${allowlist.join(', ')})`)
    const issue = await readIssue(client, epic, ['issuetype'])
    if (issue === null) throw new PlanRefusal(`the debt epic ${epic} does not exist in Jira`)
    if (kindOf(issue.fields.issuetype) !== 'epic') throw new PlanRefusal(`the debt epic ${epic} is a ${issue.fields.issuetype?.name ?? 'unknown type'}, not an epic`)
  }
  const initial = config.statuses.initial
  const { groups, missing, foreign, held } = await readGroups(client, tree, { initial, allowlist })
  const closed = groups.filter((g) => g.issue?.done).map((g) => ({ key: g.key, status: g.issue.status, resolution: g.issue.resolution, entries: g.entries.map((e) => e.id) }))
  const candidates = await readCandidates(client, { epic, facts, allowlist, held, initial })
  const at = now()
  const iso = at.toISOString()
  const file = join(plansDir(projectDir, 'sync-debt'), `candidates-${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}.json`)
  assertPlanIgnored(projectDir, file, ignored, 'the candidates file')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ version: 1, readAt: iso, epic, candidates }, null, 2)}\n`, 'utf8')
  return {
    groups,
    missing,
    foreign,
    closed,
    candidates: { file, children: candidates.filter((c) => c.from === 'epic').length, bugs: candidates.filter((c) => c.from === 'bug').length, lines: candidates.map(candidateLine) },
    mentions: mentionsOf(tree, allowlist)
  }
}

// deps: { cwd, run (git common dir), core (the core plugin's directory), now, ignored, pluginRoot,
// home, processEnv, fetch }.
export async function main(argv, deps = {}) {
  const { cwd = process.cwd(), run, core, now = () => new Date(), ignored = isIgnored, pluginRoot = PLUGIN_ROOT } = deps
  const { command, values } = parse(argv)
  if (command === 'track') return trackCommand(values, { cwd, core, run })
  const { projectDir, config, env } = loadContext({ cwd, home: deps.home ?? homedir(), processEnv: deps.processEnv ?? process.env, run })

  if (command === 'state') {
    const epic = debtEpic(values, config)
    const facts = readDiscovered(projectDir, config.profileDir)
    if (facts === null) throw new PlanRefusal('no discovered.json; run /adf-jira:setup first')
    const tree = treeState(cwd, core)
    const client = new JiraClient(env, deps.fetch ?? globalThis.fetch)
    const read = await jiraState({ client, env, config, facts, projectDir, tree, epic, now, ignored })
    return { ok: true, epic, initial: config.statuses.initial, ...tree, ...read }
  }

  if (command === 'check-groups') {
    const grouping = readJson(cwd, values.file)
    const epic = debtEpic(values, config)
    const facts = readDiscovered(projectDir, config.profileDir)
    if (facts === null) throw new PlanRefusal('no discovered.json; run /adf-jira:setup first')
    const tree = treeState(cwd, core)
    const client = new JiraClient(env, deps.fetch ?? globalThis.fetch)
    const { state, ctx } = await readGroupingContext(client, { tree, grouping, epic, facts, allowlist: env.allowedProjects, initial: config.statuses.initial, type: values.type })
    const errors = checkGrouping(state, grouping, ctx)
    const count = (name) => (Array.isArray(grouping?.[name]) ? grouping[name].length : 0)
    return { ok: errors.length === 0, errors, join: count('join'), create: count('create'), wait: count('wait') }
  }

  if (command === 'plan') {
    const grouping = readJson(cwd, values.file)
    const epic = debtEpic(values, config)
    const facts = readDiscovered(projectDir, config.profileDir)
    if (facts === null) throw new PlanRefusal('no discovered.json; run /adf-jira:setup first')
    if (isStale(facts, now(), MAX_AGE_DAYS)) throw new PlanRefusal(`discovered.json is more than ${MAX_AGE_DAYS} days old; run /adf-jira:setup to refresh it`)
    const template = loadDebtTemplate({ root: cwd, pluginRoot, debtTemplate: config.debtTemplate })
    const tree = treeState(cwd, core)
    const client = new JiraClient(env, deps.fetch ?? globalThis.fetch)
    const allowlist = env.allowedProjects
    const mentions = mentionsOf(tree, allowlist)
    const { state, ctx } = await readGroupingContext(client, { tree, grouping, epic, facts, allowlist, initial: config.statuses.initial, type: values.type, mentions })
    const built = buildPlans({
      state,
      grouping,
      config,
      facts,
      template,
      type: values.type,
      attach: values.attach,
      epic,
      assignee: values.assignee,
      relates: values.relates,
      ctx,
      mentions
    })
    const save = (plan) => (plan ? savePlan(projectDir, 'sync-debt', plan, now(), ignored) : null)
    const plans = { create: save(built.create), edit: save(built.edit), link: save(built.link) }
    const count = (plan) => plan?.rows.length ?? 0
    return {
      ok: true,
      plans,
      rows: { create: count(built.create), edit: count(built.edit), link: count(built.link) },
      waiting: built.waiting,
      preview: built.preview,
      next: 'render each plan with apply-plan.mjs <plan>, show it, and apply it with --confirm on the developer\'s yes; then sync-debt.mjs track --plan <plan> for each'
    }
  }

  throw new Error(`unknown command ${command}`)
}

// track stays offline: it needs the config for nothing but the project.
function trackCommand(values, { cwd, core, run }) {
  loadConfig({ cwd, run })
  const results = trackResults(values.plan.map((file) => loadPlan(resolve(cwd, file))))
  const tracked = []
  const errors = []
  for (const { id, key } of results.track) {
    const out = callCore(['track', '--id', id, '--key', key, '--root', cwd], { cwd, core })
    if (out.ok === false) errors.push(`${id}: ${out.error}`)
    else tracked.push({ id, key, changed: out.changed })
  }
  const check = callCore(['check', '--root', cwd], { cwd, core })
  const { track, ...rest } = results
  return { ok: errors.length === 0 && check.ok === true, tracked, ...rest, errors, check }
}

if (isMain(import.meta.url)) {
  try {
    const result = await main(process.argv.slice(2))
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    process.exitCode = result.ok ? 0 : 1
  } catch (error) {
    const usage = error instanceof UsageError
    process.stdout.write(`${JSON.stringify({ ok: false, error: error.message })}\n`)
    process.exitCode = usage ? 2 : 1
  }
}
