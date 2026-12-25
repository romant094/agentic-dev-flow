#!/usr/bin/env node
// Discovers the API facts of one project and writes them to the profile's discovered.json.
//
//   discover.mjs [<PROJECT-KEY>]    default: JIRA_DEFAULT_PROJECT, else the first allowlisted
//
// Refuses a project outside the allowlist, and refuses to write while git does not ignore
// discovered.json or local.md: both are personal and are never committed. Prints which
// variables resolved, from which layer, and their length — never a value.
import { homedir } from 'node:os'
import { JiraClient } from './lib/client.mjs'
import { loadContext } from './lib/context.mjs'
import { discover } from './lib/discovered.mjs'
import { describeSources, isIgnored, profilePaths, writeDiscovered } from './lib/profile.mjs'
import { isMain } from './lib/main.mjs'

// Returns the exit code. deps: { cwd, home, processEnv, fetch, now, run, ignored, out, warn }.
export async function main(argv, deps = {}) {
  const { out = console.log, warn = console.warn, fetch = globalThis.fetch, now = () => new Date(), ignored = isIgnored } = deps
  const { projectDir, config, env, sources } = loadContext({ cwd: deps.cwd, home: deps.home ?? homedir(), processEnv: deps.processEnv ?? process.env, run: deps.run })

  out('Environment resolved:')
  out(describeSources(sources))

  const projectKey = argv[0] ?? env.defaultProject ?? env.allowedProjects[0]
  if (!env.allowedProjects.includes(projectKey)) {
    throw new Error(`Project ${projectKey} is not in the allowlist (${env.allowedProjects.join(', ')}).`)
  }

  const paths = profilePaths(projectDir, config.profileDir)
  const unignored = [paths.discovered, paths.local].filter((p) => !ignored(projectDir, p))
  if (unignored.length > 0) {
    throw new Error(
      `Refusing to write the profile: git does not ignore ${unignored.join(' and ')}. Both files are personal; add them to .gitignore, check with git check-ignore -v, and re-run.`
    )
  }

  const client = new JiraClient(env, fetch)
  const facts = await discover(client, projectKey, now())
  writeDiscovered(projectDir, facts, config.profileDir)

  out(`\n${facts.instance.deploymentType} ${facts.instance.version} at ${facts.instance.baseUrl}`)
  out(`Project ${facts.project.key} — ${facts.project.name}`)
  out(`Issue types: ${facts.issueTypes.map((t) => t.name).join(', ')}`)
  out(facts.linkTypes.length === 0 ? 'Link types: none (issue linking may be disabled)' : `Link types: ${facts.linkTypes.map((l) => `${l.name} (${l.outward} / ${l.inward})`).join(', ')}`)
  for (const t of facts.issueTypes) {
    out(t.priorities.length > 0 ? `${t.name}: priority on the create screen (${t.priorities.join(', ')})` : `${t.name}: no priority on the create screen`)
  }
  out(`Statuses discovered: ${Object.keys(facts.workflow).length}`)
  out('\nWorkflow per issue type (a status setup recommends must come from here):')
  for (const [type, record] of Object.entries(facts.workflowByType)) {
    out(type)
    for (const [status, transitions] of Object.entries(record.workflow)) {
      const sample = record.samples[status]
      const from = sample ? `sampled ${sample.issue}, ${sample.asAssignee ? 'as assignee' : 'not as assignee'}` : 'unsampled'
      const offered = transitions.map((t) => `${t.name} → ${t.to}${t.conditional ? ' [conditional]' : ''}`)
      const blocked = (record.unavailable[status] ?? []).map((t) => `${t.name} → ${t.to} [unavailable to this account]`)
      out(`  ${status} [${facts.statusCategories[status] ?? 'category unknown'}] (${from}): ${[...offered, ...blocked].join(', ') || 'none'}`)
    }
  }
  out(`Written to ${paths.discovered}`)

  if (facts.unsampledStatuses.length > 0) {
    warn('\nWarning: the following statuses could not be sampled — their transitions are unknown, not absent:')
    for (const { status, reason } of facts.unsampledStatuses) {
      warn(`  ${status}: ${reason}`)
    }
  }
  return 0
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    }
  )
}
