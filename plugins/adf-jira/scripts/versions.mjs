#!/usr/bin/env node
// The deterministic steps of /adf-jira:versions (lib/versions.mjs), one JSON result on stdout;
// exit 1 on a refusal or a result with ok false, exit 2 on a usage error. Both read Jira,
// read-only. apply-plan.mjs applies the plan, on the developer's yes.
//
//   versions.mjs list [--project <KEY>]
//       { ok, project, versions: [{ id, name, released, archived, startDate, releaseDate }] }
//       The project defaults to JIRA_DEFAULT_PROJECT, else the first allowlisted one.
//   versions.mjs plan --file <changes.json>
//       the changes against the versions read now: { ok, plan, rows, next }, or { ok: false,
//       errors } with every refusal. The plan (operation version) goes to .adf/jira/versions/.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { JiraClient } from './lib/client.mjs'
import { loadContext } from './lib/context.mjs'
import { isMain } from './lib/main.mjs'
import { savePlan } from './lib/plan.mjs'
import { isIgnored, isStale, MAX_AGE_DAYS, readDiscovered } from './lib/profile.mjs'
import { checkChanges, intentErrors, listed, projectError } from './lib/versions.mjs'

export const USAGE = `usage:
  versions.mjs list [--project <KEY>]
  versions.mjs plan --file <changes.json>`

export class UsageError extends Error {}

const TAKES = { list: ['project'], plan: ['file'] }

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
    if (values[name] !== undefined) throw new UsageError(`${flag} is given twice`)
    values[name] = value
  }
  if (command === 'plan' && values.file === undefined) throw new UsageError(`plan needs --file\n${USAGE}`)
  return { command, values }
}

const readVersions = async (client, project) => {
  const versions = await client.get(`/rest/api/2/project/${encodeURIComponent(project)}/versions`)
  return Array.isArray(versions) ? versions : []
}

export async function main(argv, deps = {}) {
  const { cwd = process.cwd(), run, now = () => new Date(), ignored = isIgnored } = deps
  const { command, values } = parse(argv)
  const { projectDir, config, env } = loadContext({ cwd, home: deps.home ?? homedir(), processEnv: deps.processEnv ?? process.env, run })
  const client = new JiraClient(env, deps.fetch ?? globalThis.fetch)

  if (command === 'list') {
    const project = values.project ?? env.defaultProject ?? env.allowedProjects[0]
    if (!env.allowedProjects.includes(project)) throw new Error(projectError(project, env.allowedProjects))
    return { ok: true, project, versions: listed(await readVersions(client, project)) }
  }

  let intent
  try {
    intent = JSON.parse(readFileSync(resolve(cwd, values.file), 'utf8'))
  } catch (error) {
    throw new Error(error.code === 'ENOENT' ? `cannot read ${values.file}` : `${values.file} is not JSON: ${error.message}`)
  }
  const shape = intentErrors(intent)
  if (shape.length > 0) return { ok: false, errors: shape }
  if (!env.allowedProjects.includes(intent.project)) return { ok: false, errors: [projectError(intent.project, env.allowedProjects)] }

  const facts = readDiscovered(projectDir, config.profileDir)
  if (facts === null) throw new Error('no discovered.json; run /adf-jira:setup first')
  if (isStale(facts, now(), MAX_AGE_DAYS)) throw new Error(`discovered.json is more than ${MAX_AGE_DAYS} days old; run /adf-jira:setup to refresh it`)

  const { errors, rows } = checkChanges(intent, await readVersions(client, intent.project), env.allowedProjects)
  if (errors.length > 0) return { ok: false, errors }
  const plan = { version: 1, operation: 'version', purpose: 'versions', allowlist: [intent.project], discoveredAt: facts.discoveredAt, rows }
  const path = savePlan(projectDir, 'versions', plan, now(), ignored)
  return { ok: true, plan: path, rows: rows.length, next: "render the plan with apply-plan.mjs <plan>, show it, and apply it with --confirm on the developer's yes" }
}

if (isMain(import.meta.url)) {
  try {
    const result = await main(process.argv.slice(2))
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    process.exitCode = result.ok ? 0 : 1
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: error.message })}\n`)
    process.exitCode = error instanceof UsageError ? 2 : 1
  }
}
