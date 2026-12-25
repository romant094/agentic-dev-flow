#!/usr/bin/env node
// Checks the routes the flow takes between the chosen statuses, per issue type, on the profile's
// discovered.json. Calls no network and writes nothing.
//
//   routes.mjs [--initial <status>] [--start <status>] [--handoff <status>]
//
// An option checks a candidate in place of the registry config's `statuses` value. Prints
// { ok, discoveredAt, statuses, categories, closed, routes, unverified, report }: `categories` the
// status category of each status (null when Jira gave none), `closed` the statuses of category
// `done`, which the flow keeps out of a change's scope with no `excluded` entry, `routes` each
// route with its state (lib/routes.mjs), and `unverified` those the record cannot prove.
import { readFileSync } from 'node:fs'
import { loadConfig } from './lib/context.mjs'
import { isMain } from './lib/main.mjs'
import { profilePaths } from './lib/profile.mjs'
import { checkRoutes, routeLines } from './lib/routes.mjs'

export const USAGE = 'Usage: routes.mjs [--initial <status>] [--start <status>] [--handoff <status>]'
const OPTIONS = ['initial', 'start', 'handoff']

export function describeRoutes(facts, statuses) {
  if (!facts.workflowByType) throw new Error('discovered.json has no record per issue type; run discover.mjs again')
  const known = new Set(Object.values(facts.workflowByType).flatMap((t) => Object.keys(t.workflow)))
  const chosen = Object.fromEntries(OPTIONS.map((k) => [k, statuses[k] ?? null]))
  for (const name of Object.values(chosen)) if (name !== null && !known.has(name)) throw new Error(`no issue type has the status "${name}"; the statuses: ${[...known].join(', ')}`)
  const categories = Object.fromEntries([...known].map((s) => [s, facts.statusCategories?.[s] ?? null]))
  const routes = checkRoutes(facts, chosen)
  return {
    ok: true,
    discoveredAt: facts.discoveredAt ?? null,
    statuses: chosen,
    categories,
    closed: [...known].filter((s) => categories[s] === 'done'),
    routes,
    unverified: routes.filter((r) => r.state === 'unverified'),
    report: routeLines(routes).join('\n')
  }
}

function parse(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, '')
    if (!argv[i].startsWith('--') || !OPTIONS.includes(name) || !argv[i + 1]) throw new Error(USAGE)
    out[name] = argv[i + 1]
  }
  return out
}

export function run(argv, { cwd = process.cwd(), run: exec } = {}) {
  const candidates = parse(argv)
  const { projectDir, config } = loadConfig({ cwd, run: exec })
  const file = profilePaths(projectDir, config.profileDir).discovered
  let facts
  try {
    facts = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`cannot read ${file} (${error.message}); run discover.mjs first`)
  }
  return describeRoutes(facts, { ...config.statuses, ...candidates })
}

if (isMain(import.meta.url)) {
  try {
    process.stdout.write(`${JSON.stringify(run(process.argv.slice(2)), null, 2)}\n`)
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: error.message })}\n`)
    process.exitCode = 1
  }
}
