// An in-memory Jira behind a fetch function, for the tracker tests: no network. Routes the REST
// v2 calls the plugin makes, records every call, and fails a test on a route it does not know.
const graph = {
  Opened: [{ id: '4', name: 'Start Progress', to: 'In Progress', requiredFields: [], allowedValues: {} }],
  'In Progress': [
    { id: '811', name: 'Suspend', to: 'Suspended', requiredFields: [], allowedValues: {} },
    { id: '821', name: 'Review Issue', to: 'Review', requiredFields: [], allowedValues: {} }
  ],
  Review: [{ id: '751', name: 'Resolve Issue', to: 'Resolved', requiredFields: ['resolution'], allowedValues: {} }],
  Resolved: [{ id: '701', name: 'Close Issue', to: 'Closed', requiredFields: [], allowedValues: {} }],
  Closed: [],
  Suspended: [{ id: '791', name: 'Open Issue', to: 'Opened', requiredFields: [], allowedValues: {} }]
}

export const WORKFLOW = graph
const DONE = new Set(['Resolved', 'Closed'])

export function fakeJira({ token = 'token-value', account = 'dev.login', issues = {}, comments = {}, versions = {} } = {}) {
  const calls = []
  const store = structuredClone(issues)
  const posted = structuredClone(comments)
  const projectVersions = structuredClone(versions)
  let nextVersionId = 10000
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const empty = () => new Response(null, { status: 204 })

  const view = (key) => {
    const issue = store[key]
    const status = issue.fields.status
    return {
      key,
      fields: { ...issue.fields, status: { name: status, statusCategory: { key: DONE.has(status) ? 'done' : 'indeterminate' } } },
      changelog: issue.changelog ?? { histories: [] }
    }
  }

  // The transitions the calling account may run now, as Jira applies the workflow's conditions:
  // every one out of the status (`offers` unset), only to the assignee (`assignee`), or none.
  const offered = (key) => {
    const issue = store[key]
    const out = graph[issue.fields.status] ?? []
    if (issue.offers === 'none') return []
    if (issue.offers === 'assignee' && issue.fields.assignee?.name !== account) return []
    return out
  }

  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const { pathname, searchParams } = new URL(url)
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method, path: pathname, query: Object.fromEntries(searchParams), body })
    if (init.headers?.Authorization !== `Bearer ${token}`) return json({ errorMessages: ['Unauthorized'] }, 401)

    if (method === 'GET' && pathname === '/rest/api/2/myself') return json({ name: account, displayName: 'Dev' })
    if (method === 'POST' && pathname === '/rest/api/2/search') {
      const text = (/text ~ "((?:[^"\\]|\\.)*)"/.exec(body.jql)?.[1] ?? '').replace(/\\(.)/g, '$1')
      const types = /issuetype in \(([^)]*)\)/.exec(body.jql)?.[1].match(/"[^"]*"/g)?.map((t) => t.slice(1, -1))
      const parent = /parent = ([A-Z][A-Z0-9]*-\d+)/.exec(body.jql)?.[1]
      const found = Object.keys(store).filter((k) => store[k].fields.summary.toLowerCase().includes(text.toLowerCase()) && !DONE.has(store[k].fields.status) && (!types || types.includes(store[k].fields.issuetype.name)) && (!parent || store[k].fields.parent?.key === parent))
      const page = found.slice(body.startAt ?? 0, (body.startAt ?? 0) + body.maxResults)
      return json({ startAt: body.startAt ?? 0, maxResults: body.maxResults, total: found.length, issues: page.map((key) => ({ key, fields: view(key).fields })) })
    }
    // A create takes the next number of its project and starts in Opened, with no links.
    if (method === 'POST' && pathname === '/rest/api/2/issue') {
      const project = body.fields.project.key
      const numbers = Object.keys(store).filter((k) => k.startsWith(`${project}-`)).map((k) => Number(k.slice(project.length + 1)))
      const key = `${project}-${Math.max(0, ...numbers) + 1}`
      store[key] = { fields: { description: '', issuelinks: [], ...structuredClone(body.fields), status: 'Opened' } }
      return json({ id: String(Object.keys(store).length), key, self: `https://jira.example.com/rest/api/2/issue/${key}` }, 201)
    }
    // A link is stored on both issues, as Jira shows it: the other issue on its side of the link.
    if (method === 'POST' && pathname === '/rest/api/2/issueLink') {
      const inward = body.inwardIssue.key
      const outward = body.outwardIssue.key
      if (!store[inward] || !store[outward]) return json({ errorMessages: ['Issue Does Not Exist'] }, 404)
      store[inward].fields.issuelinks = [...(store[inward].fields.issuelinks ?? []), { type: { name: body.type.name }, outwardIssue: { key: outward } }]
      store[outward].fields.issuelinks = [...(store[outward].fields.issuelinks ?? []), { type: { name: body.type.name }, inwardIssue: { key: inward } }]
      return new Response(null, { status: 201 })
    }
    // Versions: a project's list, a create (unreleased, numbered), and one version by id.
    const listed = /^\/rest\/api\/2\/project\/([A-Z][A-Z0-9]*)\/versions$/.exec(pathname)
    if (method === 'GET' && listed) return json(projectVersions[listed[1]] ?? [])
    if (method === 'POST' && pathname === '/rest/api/2/version') {
      const id = String(nextVersionId++)
      const version = { id, released: false, archived: false, self: `https://jira.example.com/rest/api/2/version/${id}`, ...body }
      delete version.project
      projectVersions[body.project] = [...(projectVersions[body.project] ?? []), version]
      return json(version, 201)
    }
    const one = /^\/rest\/api\/2\/version\/(\d+)$/.exec(pathname)
    if (one) {
      const version = Object.values(projectVersions).flat().find((v) => v.id === one[1])
      if (!version) return json({ errorMessages: ['Version Does Not Exist'] }, 404)
      if (method === 'GET') return json(version)
      if (method === 'PUT') {
        Object.assign(version, body)
        return json(version)
      }
    }
    const m = /^\/rest\/api\/2\/issue\/([A-Z][A-Z0-9]*-\d+)(?:\/(comment|transitions))?$/.exec(pathname)
    if (!m) throw new Error(`fake Jira: unexpected ${method} ${pathname}`)
    const [, key, sub] = m
    if (!store[key]) return json({ errorMessages: ['Issue Does Not Exist'] }, 404)
    if (method === 'GET' && !sub) return json(view(key))
    if (method === 'GET' && sub === 'comment') {
      const all = posted[key] ?? []
      const startAt = Number(searchParams.get('startAt') ?? 0)
      const max = Number(searchParams.get('maxResults') ?? 50)
      return json({ startAt, maxResults: max, total: all.length, comments: all.slice(startAt, startAt + max) })
    }
    if (method === 'GET' && sub === 'transitions') {
      const screens = store[key].screens ?? {}
      return json({ transitions: offered(key).map((t) => ({ id: t.id, name: t.name, to: { name: t.to }, ...(searchParams.get('expand') === 'transitions.fields' ? { fields: screens[t.id] ?? {} } : {}) })) })
    }
    if (method === 'POST' && sub === 'transitions') {
      const hop = offered(key).find((t) => t.id === body.transition.id)
      if (!hop) return json({ errorMessages: ['Transition not valid'] }, 400)
      store[key].fields.status = hop.to
      return empty()
    }
    if (method === 'PUT' && !sub) {
      Object.assign(store[key].fields, body.fields)
      return empty()
    }
    if (method === 'POST' && sub === 'comment') {
      posted[key] = [...(posted[key] ?? []), { id: String((posted[key]?.length ?? 0) + 1), body: body.body }]
      return json({ id: 'new' }, 201)
    }
    throw new Error(`fake Jira: unexpected ${method} ${pathname}`)
  }

  const writes = () => calls.filter((c) => c.method !== 'GET' && c.path !== '/rest/api/2/search')
  return { fetch, calls, writes, store, comments: posted, versions: projectVersions }
}

// `offers` (`assignee` or `none`) narrows the transitions Jira offers; `screens` gives a
// transition's screen fields by its id, `{ <field id>: { name, required } }`.
export function issue(key, { summary = `Summary of ${key}`, status = 'Opened', type = 'Task', subtask = false, parent, subtasks = [], links = [], assignee = null, fields = {}, created = '2026-09-01T10:00:00.000+0300', changelog, offers, screens } = {}) {
  return {
    ...(offers === undefined ? {} : { offers }),
    ...(screens === undefined ? {} : { screens }),
    fields: {
      summary,
      description: `Description of ${key}`,
      status,
      issuetype: { name: type, subtask },
      parent: parent ? { key: parent } : undefined,
      subtasks: subtasks.map((k) => ({ key: k })),
      issuelinks: links,
      assignee: assignee ? { name: assignee } : null,
      created,
      ...fields
    },
    changelog
  }
}
