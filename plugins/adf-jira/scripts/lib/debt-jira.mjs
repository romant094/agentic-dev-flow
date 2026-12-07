// The Jira reads of /adf-jira:sync-debt state, read-only: the issue of each group, the open
// issues no debt entry holds, and the issue keys the entry titles mention. Every function takes
// the client (or the state) it reads from; nothing here writes to Jira.
import { JiraError } from './client.mjs'
import { projectOf } from './plan.mjs'
import { kindOf } from './tracker.mjs'

export const MENTION = /\b[A-Z][A-Z0-9]*-\d+\b/g

const quote = (list) => list.map((v) => `"${v.replace(/["\\]/g, '\\$&')}"`).join(', ')

// One GET by key; a key Jira does not know is null. Any other failure is thrown.
export async function readIssue(client, key, fields) {
  try {
    return await client.get(`/rest/api/2/issue/${key}?fields=${fields.join(',')}`)
  } catch (error) {
    if (error instanceof JiraError && error.status === 404) return null
    throw error
  }
}

export const isDone = (issue) => issue.fields?.status?.statusCategory?.key === 'done'

// The issue of each group: { status, initial, done, summary, resolution }. A key Jira does not
// know is listed in `missing`, a key outside the allowlist in `foreign` (never read); neither carries an issue.
export async function groupIssues(client, state, { initial, allowlist }) {
  const groups = []
  const missing = []
  const foreign = []
  for (const group of state.groups) {
    if (!allowlist.includes(projectOf(group.key))) {
      foreign.push(group.key)
      groups.push({ ...group, issue: null })
      continue
    }
    const issue = await readIssue(client, group.key, ['summary', 'status', 'resolution'])
    if (issue === null) {
      missing.push(group.key)
      groups.push({ ...group, issue: null })
      continue
    }
    const status = issue.fields.status?.name ?? null
    groups.push({
      ...group,
      issue: { status, initial: initial !== undefined && initial !== null && status === initial, done: isDone(issue), summary: issue.fields.summary ?? '', resolution: issue.fields.resolution?.name ?? null }
    })
  }
  return { groups, missing, foreign }
}

// The open children of the debt epic and the open issues of the bug types that no entry holds.
// `held` is the set of keys the tree tracks; `facts.issueTypes` gives the bug types, by `kindOf`.
export async function readCandidates(client, { epic, facts, allowlist, held, initial }) {
  const fields = ['summary', 'description', 'status', 'issuetype']
  const found = new Map()
  const add = (issues, from) => {
    for (const issue of issues) if (!held.has(issue.key) && !found.has(issue.key)) found.set(issue.key, { issue, from })
  }
  if (epic) {
    const scope = facts.fieldMap?.['Epic Link'] ? `(parent = ${epic} OR "Epic Link" = ${epic})` : `parent = ${epic}`
    add(await client.search(`project in (${quote(allowlist)}) AND ${scope} AND statusCategory != Done ORDER BY key`, fields), 'epic')
  }
  const types = (facts.issueTypes ?? []).filter((t) => kindOf(t) === 'bug').map((t) => t.name)
  if (types.length > 0) {
    add(await client.search(`project in (${quote(allowlist)}) AND issuetype in (${quote(types)}) AND statusCategory != Done ORDER BY key`, fields), 'bug')
  }
  return [...found.values()].map(({ issue, from }) => {
    const status = issue.fields.status?.name ?? null
    return {
      key: issue.key,
      type: issue.fields.issuetype?.name ?? null,
      status,
      initial: initial !== undefined && initial !== null && status === initial,
      summary: issue.fields.summary ?? '',
      description: issue.fields.description ?? '',
      from
    }
  })
}

// The issue keys each group's entry titles name, and each entry's: only a key whose project is
// in the allowlist counts (a device model like ZZ-ABC12-52 is not one); an entry's own group key
// is left out. { groups: { [key]: [key] }, entries: { [id]: [key] } }.
export function mentionsOf(state, allowlist) {
  const keysIn = (title, own) => [...new Set(title.match(MENTION) ?? [])].filter((k) => k !== own && allowlist.includes(projectOf(k))).sort()
  const groups = {}
  const entries = {}
  for (const group of state.groups) {
    for (const e of group.entries) entries[e.id] = keysIn(e.title, group.key)
    groups[group.key] = [...new Set(group.entries.flatMap((e) => entries[e.id]))].sort()
  }
  for (const e of state.keyless) entries[e.id] = keysIn(e.title, null)
  return { groups, entries }
}
