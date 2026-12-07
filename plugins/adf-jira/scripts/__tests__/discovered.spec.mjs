import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { JiraError } from '../lib/client.mjs'
import { buildWorkflowGraph, discover } from '../lib/discovered.mjs'

describe('buildWorkflowGraph', () => {
  const samples = [
    {
      status: 'In Progress',
      transitions: [
        { id: '811', name: 'Suspend', to: { name: 'Suspended' }, fields: {} },
        { id: '821', name: 'Review Issue', to: { name: 'Review' }, fields: {} }
      ]
    },
    {
      status: 'Review',
      transitions: [
        {
          id: '751',
          name: 'Resolve Issue',
          to: { name: 'Resolved' },
          fields: {
            resolution: { name: 'Resolution', required: true, allowedValues: [{ name: 'Fixed' }, { name: 'Done' }] },
            assignee: { name: 'Assignee', required: false }
          }
        }
      ]
    }
  ]

  it('keys transitions by their originating status', () => {
    const graph = buildWorkflowGraph(samples)
    assert.deepEqual(Object.keys(graph).sort(), ['In Progress', 'Review'])
    assert.deepEqual(
      graph['In Progress'].map((t) => t.id),
      ['811', '821']
    )
  })

  it('records the destination status name', () => {
    assert.equal(buildWorkflowGraph(samples)['In Progress'][1].to, 'Review')
  })

  it('captures required screen fields, so a missing resolution cannot slip through', () => {
    const resolve = buildWorkflowGraph(samples).Review[0]
    assert.deepEqual(resolve.requiredFields, ['resolution'])
  })

  it('captures allowed values for required option fields', () => {
    const resolve = buildWorkflowGraph(samples).Review[0]
    assert.deepEqual(resolve.allowedValues.resolution, ['Fixed', 'Done'])
  })

  it('leaves a status with no transitions out rather than storing undefined', () => {
    const graph = buildWorkflowGraph([{ status: 'Closed', transitions: [] }])
    assert.deepEqual(graph.Closed, [])
  })
})

const LINK_TYPES = [
  { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks', self: 'https://jira.example.com/rest/api/2/issueLinkType/10000' },
  { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to', self: 'https://jira.example.com/rest/api/2/issueLinkType/10003' }
]

function makeClient(cfg) {
  const get = async (path) => {
    if (cfg.serverInfoError && path === '/rest/api/2/serverInfo') throw new Error(cfg.serverInfoError)
    if (path === '/rest/api/2/serverInfo') return { baseUrl: 'https://jira.example.com', version: '8.20.2', deploymentType: 'Server' }
    if (path === '/rest/api/2/project/DEMO') return { key: 'DEMO', name: 'Demo Project', issueTypes: [] }
    if (path.startsWith('/rest/api/2/issue/createmeta')) return { projects: [{ issuetypes: [] }] }
    if (path === '/rest/api/2/issueLinkType') {
      if (cfg.linkTypeError) throw cfg.linkTypeError
      return cfg.linkTypeReply ?? { issueLinkTypes: LINK_TYPES }
    }
    if (path === '/rest/api/2/field') return []
    if (path === '/rest/api/2/project/DEMO/statuses') return [{ name: 'wf', statuses: cfg.statuses.map((name) => ({ name })) }]
    const transitionsMatch = path.match(/^\/rest\/api\/2\/issue\/([^/]+)\/transitions/)
    if (transitionsMatch) {
      const status = transitionsMatch[1].replace(/-1$/, '')
      const statusCfg = cfg.perStatus[status]
      if (statusCfg?.transitionsError) throw new Error(statusCfg.transitionsError)
      return { transitions: statusCfg?.transitions ?? [] }
    }
    if (path.startsWith('/rest/api/2/mypermissions')) return { permissions: {} }
    throw new Error(`stub client: unexpected get ${path}`)
  }

  const search = async (jql) => {
    const match = jql.match(/status = "([^"]+)"/)
    const status = match?.[1] ?? ''
    return cfg.perStatus[status]?.found ? [{ key: `${status}-1`, fields: {} }] : []
  }

  return { get, search }
}

describe('discover', () => {
  it('records a status with no issues in unsampledStatuses, and still resolves', async () => {
    const client = makeClient({ statuses: ['Backlog'], perStatus: { Backlog: { found: false } } })

    const facts = await discover(client, 'DEMO', new Date('2026-09-01T00:00:00Z'))

    assert.deepEqual(facts.unsampledStatuses, [{ status: 'Backlog', reason: 'no issue in this status to sample' }])
    assert.deepEqual(facts.workflow.Backlog, [])
  })

  it('records a status whose transitions probe throws, still resolves, and keeps later statuses in workflow', async () => {
    const client = makeClient({
      statuses: ['In Progress', 'Done'],
      perStatus: {
        'In Progress': { found: true, transitionsError: 'socket hang up' },
        Done: { found: true, transitions: [{ id: '901', name: 'Reopen', to: { name: 'Open' }, fields: {} }] }
      }
    })

    const facts = await discover(client, 'DEMO', new Date('2026-09-01T00:00:00Z'))

    assert.deepEqual(facts.unsampledStatuses, [{ status: 'In Progress', reason: 'socket hang up' }])
    assert.deepEqual(
      facts.workflow.Done.map((t) => t.id),
      ['901']
    )
  })

  it('yields an empty unsampledStatuses when every status is sampled', async () => {
    const client = makeClient({
      statuses: ['To Do', 'Done'],
      perStatus: { 'To Do': { found: true, transitions: [] }, Done: { found: true, transitions: [] } }
    })

    const facts = await discover(client, 'DEMO', new Date('2026-09-01T00:00:00Z'))

    assert.deepEqual(facts.unsampledStatuses, [])
  })

  it('records no link types when the link type request answers 404, as on an instance with issue linking disabled', async () => {
    const client = makeClient({ statuses: [], perStatus: {}, linkTypeError: new JiraError(404, ['No link types']) })
    const facts = await discover(client, 'DEMO', new Date('2026-09-01T00:00:00Z'))
    assert.deepEqual(facts.linkTypes, [])
  })

  it('records no link types when the reply has no issueLinkTypes array', async () => {
    const client = makeClient({ statuses: [], perStatus: {}, linkTypeReply: {} })
    const facts = await discover(client, 'DEMO', new Date('2026-09-01T00:00:00Z'))
    assert.deepEqual(facts.linkTypes, [])
  })

  it('still rejects on any other error of the link type request', async () => {
    const client = makeClient({ statuses: [], perStatus: {}, linkTypeError: new JiraError(500, ['boom']) })
    await assert.rejects(discover(client, 'DEMO', new Date('2026-09-01T00:00:00Z')), /boom/)
  })

  it('still rejects when serverInfo fails, since that is not a per-status probe', async () => {
    const client = makeClient({ statuses: [], perStatus: {}, serverInfoError: 'connection refused' })

    await assert.rejects(discover(client, 'DEMO', new Date('2026-09-01T00:00:00Z')), /connection refused/)
  })
})

// A project whose issue types run different workflows: the stub answers by issue type and
// status, the way a real instance does, and records every request.
function makeTypedClient({ types, pairs, issueTypes: cfgIssueTypes = [] }) {
  const gets = []
  const jqls = []
  const get = async (path) => {
    gets.push(path)
    if (path === '/rest/api/2/serverInfo') return { baseUrl: 'https://jira.example.com', version: '8.20.2', deploymentType: 'Server' }
    if (path === '/rest/api/2/project/DEMO') return { key: 'DEMO', name: 'Demo Project' }
    if (path.startsWith('/rest/api/2/issue/createmeta')) return { projects: [{ issuetypes: cfgIssueTypes }] }
    if (path === '/rest/api/2/issueLinkType') return { issueLinkTypes: LINK_TYPES }
    if (path === '/rest/api/2/field') return []
    if (path === '/rest/api/2/project/DEMO/statuses') return Object.entries(types).map(([name, statuses]) => ({ name, statuses: statuses.map((s) => ({ name: s })) }))
    const m = path.match(/^\/rest\/api\/2\/issue\/([^/]+)\/transitions/)
    if (m) return { transitions: Object.values(pairs).find((p) => p.key === m[1])?.transitions ?? [] }
    if (path.startsWith('/rest/api/2/mypermissions')) return { permissions: {} }
    throw new Error(`stub client: unexpected get ${path}`)
  }
  const search = async (jql) => {
    jqls.push(jql)
    const type = jql.match(/issuetype = "([^"]+)"/)?.[1]
    const status = jql.match(/status = "([^"]+)"/)?.[1]
    const pair = pairs[`${type}/${status}`]
    if (!pair) return []
    if (/assignee = currentUser\(\)/.test(jql) && !pair.mine) return []
    return [{ key: pair.key, fields: {} }]
  }
  return { client: { get, search }, gets, jqls }
}

describe('discover per issue type', () => {
  const now = new Date('2026-11-02T00:00:00Z')
  const typed = () =>
    makeTypedClient({
      types: { Task: ['Opened', 'In Progress'], Bug: ['Opened', 'Verified'] },
      issueTypes: [
        { id: '1', name: 'Task', subtask: false, fields: { summary: { required: true }, priority: { required: false, allowedValues: [{ name: 'Major' }, { name: 'Minor' }] } } },
        { id: '2', name: 'Bug', subtask: false, fields: { summary: { required: true } } }
      ],
      pairs: {
        'Task/Opened': { key: 'DEMO-1', mine: true, transitions: [{ id: '4', name: 'Start Progress', to: { name: 'In Progress' }, isConditional: true }] },
        'Task/In Progress': { key: 'DEMO-2', mine: false, transitions: [] },
        'Bug/Opened': {
          key: 'DEMO-3',
          mine: true,
          transitions: [
            { id: '11', name: 'Verify', to: { name: 'Verified' } },
            { id: '12', name: 'Start Progress', to: { name: 'In Progress' }, isConditional: true, isAvailable: false }
          ]
        }
      }
    })

  it('samples one issue per issue type and status pair, scoped by type', async () => {
    const stub = typed()
    await discover(stub.client, 'DEMO', now)
    for (const [type, status] of [['Task', 'Opened'], ['Task', 'In Progress'], ['Bug', 'Opened'], ['Bug', 'Verified']]) {
      assert.ok(
        stub.jqls.some((q) => q.includes(`issuetype = "${type}"`) && q.includes(`status = "${status}"`)),
        `no search for ${type} × ${status}`
      )
    }
  })

  it('records each type its own transitions, so one type cannot speak for another', async () => {
    const facts = await discover(typed().client, 'DEMO', now)
    assert.deepEqual(
      facts.workflowByType.Task.workflow.Opened.map((t) => t.to),
      ['In Progress']
    )
    assert.deepEqual(
      facts.workflowByType.Bug.workflow.Opened.map((t) => t.to),
      ['Verified']
    )
  })

  it('prefers an issue the account is assigned to, and records which issue and as whom', async () => {
    const stub = typed()
    const facts = await discover(stub.client, 'DEMO', now)
    assert.ok(stub.jqls.some((q) => q.includes('issuetype = "Task"') && q.includes('assignee = currentUser()')))
    assert.deepEqual(facts.workflowByType.Task.samples.Opened, { issue: 'DEMO-1', asAssignee: true })
    assert.deepEqual(facts.workflowByType.Task.samples['In Progress'], { issue: 'DEMO-2', asAssignee: false })
  })

  it('records the conditions the API exposes, and keeps an unavailable transition out of the route graph', async () => {
    const stub = typed()
    const facts = await discover(stub.client, 'DEMO', now)
    assert.ok(stub.gets.some((p) => /\/transitions\?.*includeUnavailableTransitions=true/.test(p)))
    assert.equal(facts.workflowByType.Task.workflow.Opened[0].conditional, true)
    assert.deepEqual(
      facts.workflowByType.Bug.workflow.Opened.map((t) => t.id),
      ['11']
    )
    assert.deepEqual(facts.workflowByType.Bug.unavailable.Opened, [{ id: '12', name: 'Start Progress', to: 'In Progress', conditional: true }])
  })

  it('lists an unsampled pair under its type, and a status unsampled only when no type sampled it', async () => {
    const facts = await discover(typed().client, 'DEMO', now)
    assert.deepEqual(facts.workflowByType.Bug.unsampledStatuses, [{ status: 'Verified', reason: 'no issue of this type in this status to sample' }])
    assert.deepEqual(facts.unsampledStatuses, [{ status: 'Verified', reason: 'no issue in this status to sample' }])
  })

  it('keeps the status-keyed graph as the union of the types, for the route solver', async () => {
    const facts = await discover(typed().client, 'DEMO', now)
    assert.deepEqual(facts.workflow.Opened.map((t) => t.id).sort(), ['11', '4'])
  })

  it('records the link types with their inward and outward texts', async () => {
    const facts = await discover(typed().client, 'DEMO', now)
    assert.deepEqual(facts.linkTypes, [
      { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
      { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' }
    ])
  })

  it('records per issue type its create-screen fields and the allowed priorities, empty when the screen has none', async () => {
    const facts = await discover(typed().client, 'DEMO', now)
    const task = facts.issueTypes.find((t) => t.name === 'Task')
    const bug = facts.issueTypes.find((t) => t.name === 'Bug')
    assert.deepEqual(task.priorities, ['Major', 'Minor'])
    assert.ok(task.fields.includes('priority'))
    assert.deepEqual(bug.priorities, [])
    assert.deepEqual(bug.fields, ['summary'])
  })
})
