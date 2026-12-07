import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { applyPlan, mergeBlock } from '../lib/apply.mjs'
import { JiraError } from '../lib/client.mjs'

function planWith(rows) {
  return {
    version: 1,
    operation: 'transition',
    allowlist: ['PROJ'],
    discoveredAt: '2026-09-09T13:06:36.000+03:00',
    rows
  }
}

function row(key, from, state = 'pending') {
  return { key, summary: 's', from, steps: [{ transitionId: '821', to: 'Review' }], state }
}

// Both paths put the issue key at index 5:
//   /rest/api/2/issue/PROJ-1?fields=status  -> ['', 'rest', 'api', '2', 'issue', 'PROJ-1?fields=status']
//   /rest/api/2/issue/PROJ-1/transitions    -> ['', 'rest', 'api', '2', 'issue', 'PROJ-1', 'transitions']
// so the query string has to be stripped.
function keyFrom(path) {
  return path.split('/')[5].split('?')[0]
}

function stub(statuses, failOn, failGetOn) {
  const posts = []
  const puts = []
  const client = {
    get: async (path) => {
      const key = keyFrom(path)
      if (failGetOn?.has(key)) throw new Error('read timed out')
      return { fields: { status: { name: statuses[key] } } }
    },
    post: async (path, body) => {
      if (failOn?.has(keyFrom(path))) throw new JiraError(400, ['Resolution is required.'])
      posts.push({ path, body })
      return undefined
    },
    put: async (path, body) => {
      if (failOn?.has(keyFrom(path))) throw new JiraError(400, ['Resolution is required.'])
      puts.push({ path, body })
      return undefined
    }
  }
  return { client, posts, puts }
}

const noop = () => {}

describe('applyPlan', () => {
  it('applies a pending row whose status still matches', async () => {
    const s = stub({ 'PROJ-1': 'In Progress' })
    const plan = planWith([row('PROJ-1', 'In Progress')])
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.applied, 1)
    assert.equal(plan.rows[0].state, 'done')
    assert.equal(s.posts.length, 1)
    assert.deepEqual(s.posts[0].body, { transition: { id: '821' } })
  })

  it('skips a row already marked done, issuing no request', async () => {
    const s = stub({ 'PROJ-1': 'In Progress' })
    const plan = planWith([row('PROJ-1', 'In Progress', 'done')])
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.skippedDone, 1)
    assert.equal(s.posts.length, 0)
  })

  it('marks a row skipped-drift when someone moved the issue by hand', async () => {
    const s = stub({ 'PROJ-1': 'Closed' })
    const plan = planWith([row('PROJ-1', 'In Progress')])
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.skippedDrift, 1)
    assert.equal(plan.rows[0].state, 'skipped-drift')
    assert.match(plan.rows[0].error, /Closed/)
    assert.equal(s.posts.length, 0)
  })

  it('persists after every row so an interruption leaves an accurate file', async () => {
    const s = stub({ 'PROJ-1': 'In Progress', 'PROJ-2': 'In Progress' })
    const plan = planWith([row('PROJ-1', 'In Progress'), row('PROJ-2', 'In Progress')])
    const snapshots = []
    await applyPlan({ plan, client: s.client, persist: (p) => snapshots.push(p.rows.map((r) => r.state)) })

    assert.deepEqual(snapshots, [
      ['done', 'pending'],
      ['done', 'done']
    ])
  })

  it('records a failure and carries on to the next row', async () => {
    const s = stub({ 'PROJ-1': 'In Progress', 'PROJ-2': 'In Progress' }, new Set(['PROJ-1']))
    const plan = planWith([row('PROJ-1', 'In Progress'), row('PROJ-2', 'In Progress')])
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.failed, 1)
    assert.equal(outcome.applied, 1)
    assert.equal(plan.rows[0].state, 'failed')
    assert.match(plan.rows[0].error, /Resolution is required/)
    assert.equal(plan.rows[1].state, 'done')
  })

  it('aborts after three consecutive failures, leaving later rows pending', async () => {
    const keys = ['PROJ-1', 'PROJ-2', 'PROJ-3', 'PROJ-4']
    const statuses = Object.fromEntries(keys.map((k) => [k, 'In Progress']))
    const s = stub(statuses, new Set(keys))
    const plan = planWith(keys.map((k) => row(k, 'In Progress')))
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.abortedAfterConsecutiveFailures, true)
    assert.equal(outcome.failed, 3)
    assert.equal(plan.rows[3].state, 'pending')
  })

  it('records a failed drift-check read and carries on to the next row', async () => {
    const s = stub({ 'PROJ-1': 'In Progress', 'PROJ-2': 'In Progress' }, undefined, new Set(['PROJ-1']))
    const plan = planWith([row('PROJ-1', 'In Progress'), row('PROJ-2', 'In Progress')])
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.failed, 1)
    assert.equal(plan.rows[0].state, 'failed')
    assert.match(plan.rows[0].error, /read timed out/)
    assert.equal(plan.rows[1].state, 'done')
    assert.equal(outcome.applied, 1)
  })

  it('aborts after three consecutive drift-check read failures, leaving a later row pending', async () => {
    const keys = ['PROJ-1', 'PROJ-2', 'PROJ-3', 'PROJ-4']
    const statuses = Object.fromEntries(keys.map((k) => [k, 'In Progress']))
    const s = stub(statuses, undefined, new Set(keys))
    const plan = planWith(keys.map((k) => row(k, 'In Progress')))
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.abortedAfterConsecutiveFailures, true)
    assert.equal(outcome.failed, 3)
    assert.equal(plan.rows[3].state, 'pending')
  })

  it('resets the failure streak after a drift-check read failure is followed by success', async () => {
    const s = stub({ 'PROJ-1': 'In Progress', 'PROJ-2': 'In Progress' }, undefined, new Set(['PROJ-1']))
    const plan = planWith([row('PROJ-1', 'In Progress'), row('PROJ-2', 'In Progress')])
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.abortedAfterConsecutiveFailures, false)
    assert.equal(plan.rows[1].state, 'done')
  })

  it('runs every step of a multi-hop row in order', async () => {
    const s = stub({ 'PROJ-1': 'In Progress' })
    const plan = planWith([
      {
        key: 'PROJ-1',
        summary: 's',
        from: 'In Progress',
        steps: [
          { transitionId: '821', to: 'Review' },
          { transitionId: '751', to: 'Resolved', fields: { resolution: { name: 'Fixed' } } }
        ],
        state: 'pending'
      }
    ])
    await applyPlan({ plan, client: s.client, persist: noop })

    assert.deepEqual(
      s.posts.map((p) => p.body.transition.id),
      ['821', '751']
    )
    assert.deepEqual(s.posts[1].body, { transition: { id: '751' }, fields: { resolution: { name: 'Fixed' } } })
  })

  it('issues a PUT with just the fields for a step that carries no transitionId', async () => {
    const s = stub({ 'PROJ-1': 'In Progress' })
    const plan = {
      ...planWith([{ key: 'PROJ-1', summary: 's', from: 'In Progress', steps: [{ fields: { timetracking: { originalEstimate: '2h' } } }], state: 'pending' }]),
      operation: 'edit'
    }
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(s.puts.length, 1)
    assert.equal(s.puts[0].path, '/rest/api/2/issue/PROJ-1')
    assert.deepEqual(s.puts[0].body, { fields: { timetracking: { originalEstimate: '2h' } } })
    assert.equal(plan.rows[0].state, 'done')
    assert.equal(outcome.applied, 1)
  })

  it('posts a worklog entry for a worklog step and never touches the issue itself', async () => {
    const s = stub({ 'PROJ-586': 'Resolved' })
    const plan = planWith([
      {
        key: 'PROJ-586',
        summary: 'Bind write requests to a form',
        steps: [{ worklog: { timeSpent: '8h', started: '2026-08-20T09:00:00.000+0300', comment: 'Added the `@Form` decorator + resolving guard' } }],
        state: 'pending'
      }
    ])
    plan.operation = 'worklog'
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.applied, 1)
    assert.equal(plan.rows[0].state, 'done')
    assert.equal(s.posts.length, 1)
    assert.equal(s.posts[0].path, '/rest/api/2/issue/PROJ-586/worklog')
    assert.deepEqual(s.posts[0].body, {
      timeSpent: '8h',
      started: '2026-08-20T09:00:00.000+0300',
      comment: 'Added the `@Form` decorator + resolving guard'
    })
    // a worklog must never edit the issue - that is how an estimate gets overwritten
    assert.equal(s.puts.length, 0)
  })

  it('omits an absent worklog comment rather than sending an empty one', async () => {
    const s = stub({ 'PROJ-586': 'Resolved' })
    const plan = planWith([{ key: 'PROJ-586', summary: 's', steps: [{ worklog: { timeSpent: '4h', started: '2026-08-21T09:00:00.000+0300' } }], state: 'pending' }])
    plan.operation = 'worklog'
    await applyPlan({ plan, client: s.client, persist: noop })

    assert.deepEqual(s.posts[0].body, { timeSpent: '4h', started: '2026-08-21T09:00:00.000+0300' })
  })

  it('accepts a worklog plan through the operation guard', async () => {
    const s = stub({ 'PROJ-586': 'Resolved' })
    const plan = planWith([{ key: 'PROJ-586', summary: 's', steps: [{ worklog: { timeSpent: '1h' } }], state: 'pending' }])
    plan.operation = 'worklog'
    assert.ok(await applyPlan({ plan, client: s.client, persist: noop }))
  })
})

describe('applyPlan for create plans', () => {
  function createStub() {
    const posts = []
    const client = {
      post: async (path, body) => {
        posts.push({ path, body })
        return { key: 'PROJ-999', id: '12345' }
      }
    }
    return { client, posts }
  }

  function createPlan() {
    return {
      version: 1,
      operation: 'create',
      allowlist: ['PROJ'],
      discoveredAt: '2026-09-09T13:06:36.000+03:00',
      rows: [
        {
          key: '(new)',
          project: 'PROJ',
          summary: 'A test task under the epic',
          steps: [
            {
              create: {
                fields: {
                  project: { key: 'PROJ' },
                  issuetype: { name: 'Task' },
                  summary: 'A test task under the epic',
                  customfield_10800: 'PROJ-578'
                }
              }
            }
          ],
          state: 'pending'
        }
      ]
    }
  }

  it('posts to the issue endpoint and records the key Jira assigned', async () => {
    const s = createStub()
    const plan = createPlan()
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.applied, 1)
    assert.equal(s.posts.length, 1)
    assert.equal(s.posts[0].path, '/rest/api/2/issue')
    assert.equal(plan.rows[0].createdKey, 'PROJ-999')
    assert.equal(plan.rows[0].state, 'done')
  })

  it('issues no status read for a create row, since there is no issue to read', async () => {
    const s = createStub()
    const plan = createPlan()
    await applyPlan({ plan, client: s.client, persist: noop })
    // the stub has no get at all — a drift check would throw
    assert.equal(s.posts.length, 1)
  })

  it('is admitted by the operation guard', async () => {
    const s = createStub()
    assert.ok(await applyPlan({ plan: createPlan(), client: s.client, persist: noop }))
  })
})

describe('applyPlan for link steps', () => {
  function linkStub() {
    const posts = []
    const client = {
      get: async () => ({ fields: { issuelinks: [] } }),
      post: async (path, body) => {
        posts.push({ path, body })
        return undefined
      }
    }
    return { client, posts }
  }

  function linkPlan() {
    return {
      version: 1,
      operation: 'transition',
      allowlist: ['PROJ'],
      discoveredAt: '2026-09-09T13:06:36.000+03:00',
      rows: [
        {
          key: 'PROJ-999',
          summary: 'Link the superseded sub-task to its replacement',
          steps: [{ link: { type: 'Relates', inwardIssue: 'PROJ-1', outwardIssue: 'PROJ-999' } }],
          state: 'pending'
        }
      ]
    }
  }

  it('posts to the issueLink endpoint with the type and both issue keys', async () => {
    const s = linkStub()
    const outcome = await applyPlan({ plan: linkPlan(), client: s.client, persist: noop })

    assert.equal(outcome.applied, 1)
    assert.equal(s.posts.length, 1)
    assert.equal(s.posts[0].path, '/rest/api/2/issueLink')
    assert.deepEqual(s.posts[0].body, { type: { name: 'Relates' }, inwardIssue: { key: 'PROJ-1' }, outwardIssue: { key: 'PROJ-999' } })
  })

  it('runs a create step and a link step in order on the same row', async () => {
    const posts = []
    const plan = {
      version: 1,
      operation: 'create',
      allowlist: ['PROJ'],
      discoveredAt: '2026-09-09T13:06:36.000+03:00',
      rows: [
        {
          key: '(new)',
          project: 'PROJ',
          summary: 'A replacement sub-task',
          steps: [
            { create: { fields: { project: { key: 'PROJ' }, issuetype: { name: 'Sub-task' } } } },
            { link: { type: 'Relates', inwardIssue: 'PROJ-1', outwardIssue: 'PROJ-999' } }
          ],
          state: 'pending'
        }
      ]
    }
    const client = {
      get: async () => ({ fields: { issuelinks: [] } }),
      post: async (path, body) => {
        posts.push({ path, body })
        return path === '/rest/api/2/issue' ? { key: 'PROJ-999' } : undefined
      }
    }
    const outcome = await applyPlan({ plan, client, persist: noop })

    assert.equal(outcome.applied, 1)
    assert.deepEqual(
      posts.map((p) => p.path),
      ['/rest/api/2/issue', '/rest/api/2/issueLink']
    )
    assert.equal(plan.rows[0].createdKey, 'PROJ-999')
  })

  it('marks the row failed and preserves the error when the link request fails', async () => {
    const client = {
      get: async () => ({ fields: { issuelinks: [] } }),
      post: async () => {
        throw new JiraError(400, ['Cannot link an issue to itself.'])
      }
    }
    const plan = linkPlan()
    const outcome = await applyPlan({ plan, client, persist: noop })

    assert.equal(outcome.failed, 1)
    assert.equal(plan.rows[0].state, 'failed')
    assert.match(plan.rows[0].error, /Cannot link an issue to itself/)
  })
})

describe('applyPlan idempotent create and link', () => {
  const createStep = { create: { fields: { project: { key: 'PROJ' }, issuetype: { name: 'Sub-task' } } } }
  const newLink = (type = 'Relates') => ({ link: { type, inwardIssue: '(new)', outwardIssue: 'PROJ-1' } })
  const makePlan = (row, operation = 'create') => ({
    version: 1,
    operation,
    allowlist: ['PROJ'],
    discoveredAt: '2026-09-09T13:06:36.000+03:00',
    rows: [row]
  })
  function client(issuelinks = []) {
    const posts = []
    return {
      posts,
      client: {
        get: async () => ({ fields: { issuelinks } }),
        post: async (path, body) => {
          posts.push({ path, body })
          return path === '/rest/api/2/issue' ? { key: 'PROJ-999' } : undefined
        }
      }
    }
  }

  it('skips the create step on a rerun when the row already has createdKey, and runs its later steps', async () => {
    const c = client()
    const plan = makePlan({ key: '(new)', project: 'PROJ', summary: 's', createdKey: 'PROJ-999', state: 'failed', steps: [createStep, newLink()] })
    await applyPlan({ plan, client: c.client, persist: noop })
    assert.deepEqual(c.posts.map((p) => p.path), ['/rest/api/2/issueLink'])
    assert.deepEqual(c.posts[0].body.inwardIssue, { key: 'PROJ-999' })
    assert.equal(plan.rows[0].state, 'done')
  })

  it('reads (new) in a link step as the key the create step recorded', async () => {
    const c = client()
    const plan = makePlan({ key: '(new)', project: 'PROJ', summary: 's', state: 'pending', steps: [createStep, newLink()] })
    await applyPlan({ plan, client: c.client, persist: noop })
    assert.equal(c.posts[1].body.inwardIssue.key, 'PROJ-999')
    assert.equal(c.posts[1].body.outwardIssue.key, 'PROJ-1')
  })

  it('fails a (new) link step when the row has no created issue yet', async () => {
    const c = client()
    const plan = makePlan({ key: '(new)', project: 'PROJ', summary: 's', state: 'pending', steps: [newLink()] }, 'link')
    await applyPlan({ plan, client: c.client, persist: noop })
    assert.equal(plan.rows[0].state, 'failed')
    assert.match(plan.rows[0].error, /no created issue yet/)
  })

  it('posts no link when one of the same type between the same two issues exists, and notes it', async () => {
    const c = client([{ type: { name: 'Relates' }, inwardIssue: { key: 'PROJ-1' } }])
    const plan = makePlan({ key: '(new)', project: 'PROJ', summary: 's', createdKey: 'PROJ-999', state: 'pending', steps: [newLink()] })
    await applyPlan({ plan, client: c.client, persist: noop })
    assert.equal(c.posts.length, 0)
    assert.equal(plan.rows[0].state, 'done')
    assert.match(plan.rows[0].note, /already exists/)
  })

  it('posts the link when the existing link has another type', async () => {
    const c = client([{ type: { name: 'Blocks' }, outwardIssue: { key: 'PROJ-1' } }])
    const plan = makePlan({ key: '(new)', project: 'PROJ', summary: 's', createdKey: 'PROJ-999', state: 'pending', steps: [newLink()] })
    await applyPlan({ plan, client: c.client, persist: noop })
    assert.equal(c.posts.length, 1)
  })

  it('admits a link plan through the operation guard', async () => {
    const c = client()
    const plan = makePlan({ key: 'PROJ-999', summary: 's', state: 'pending', steps: [{ link: { type: 'Relates', inwardIssue: 'PROJ-999', outwardIssue: 'PROJ-1' } }] }, 'link')
    assert.ok(await applyPlan({ plan, client: c.client, persist: noop }))
  })
})

describe('applyPlan descriptionBlock steps', () => {
  const TEXT = 'h3. Technical debt\n* new\n\nMirrored from the technical debt tree debt: z'
  const block = (extra = {}) => ({ start: 'h3. Technical debt', end: '^Mirrored from the technical debt tree', text: TEXT, ...extra })
  function run(description, blockSpec = block()) {
    const puts = []
    const client = {
      get: async () => ({ fields: { description } }),
      put: async (path, body) => {
        puts.push({ path, body })
      }
    }
    const plan = {
      version: 1,
      operation: 'edit',
      allowlist: ['PROJ'],
      discoveredAt: '2026-09-09T13:06:36.000+03:00',
      rows: [{ key: 'PROJ-1', summary: 's', steps: [{ descriptionBlock: blockSpec }], state: 'pending' }]
    }
    return applyPlan({ plan, client, persist: noop }).then((outcome) => ({ outcome, plan, puts }))
  }

  it('descriptionBlock: replaces the whole description that matches whole', async () => {
    const whole = '^[^\n]*\nAnchors: .*\nClass: debt\nMirrored from the technical debt tree: .*\n$'
    const { puts } = await run('Old title\nAnchors: a\nClass: debt\nMirrored from the technical debt tree: x\n', block({ whole }))
    assert.equal(puts[0].body.fields.description, TEXT)
  })

  it('descriptionBlock: replaces the part from start to end and keeps the text around it', async () => {
    const { puts } = await run('Intro by a person\n\nh3. Technical debt\n* old\n\nMirrored from the technical debt tree debt: y\n\nOutro')
    assert.equal(puts[0].body.fields.description, `Intro by a person\n\n${TEXT}\n\nOutro`)
  })

  it('descriptionBlock: appends the block after a blank line when no marker is found', async () => {
    const { puts } = await run('Written by hand')
    assert.equal(puts[0].body.fields.description, `Written by hand\n\n${TEXT}`)
  })

  it('descriptionBlock: sends nothing and counts the row unchanged when the result equals the description', async () => {
    const { outcome, plan, puts } = await run(`Intro\n\n${TEXT}\n\nOutro`)
    assert.equal(puts.length, 0)
    assert.equal(outcome.unchanged, 1)
    assert.equal(outcome.applied, 0)
    assert.equal(plan.rows[0].state, 'done')
    assert.equal(plan.rows[0].note, 'the description is already up to date; nothing was sent')
  })

  it('descriptionBlock: a start line without a later end line skips the row as drifted', async () => {
    const { outcome, plan, puts } = await run('Intro\n\nh3. Technical debt\n* old\n')
    assert.equal(puts.length, 0)
    assert.equal(outcome.skippedDrift, 1)
    assert.equal(plan.rows[0].state, 'skipped-drift')
    assert.match(plan.rows[0].error, /the block's end line is missing; fix the description by hand/)
  })

  it('descriptionBlock: an end line without a start line skips the row as drifted, and appends no second block', async () => {
    const { outcome, plan, puts } = await run('Intro\n\n* old\n\nMirrored from the technical debt tree debt: y\n')
    assert.equal(puts.length, 0)
    assert.equal(outcome.skippedDrift, 1)
    assert.equal(plan.rows[0].state, 'skipped-drift')
    assert.match(plan.rows[0].error, /the block's first line is missing; fix the description by hand/)
  })

  it('descriptionBlock: a line a person wrote that only begins with the start text is not the block start', async () => {
    const { puts } = await run('Intro\nh3. Technical debt review notes\n* human item\n\nh3. Technical debt\n* old\nMirrored from the technical debt tree debt: y')
    assert.equal(puts[0].body.fields.description, `Intro\nh3. Technical debt review notes\n* human item\n\n${TEXT}`)
    const only = await run('h3. Technical debt review notes by a person')
    assert.equal(only.outcome.skippedDrift, 0)
    assert.equal(only.puts[0].body.fields.description, `h3. Technical debt review notes by a person\n\n${TEXT}`)
  })

  it('descriptionBlock: finds the markers in a description with CRLF line ends', async () => {
    const crlf = (t) => t.replace(/\n/g, '\r\n')
    const { puts } = await run(crlf('Intro\n\nh3. Technical debt\n* old\n\nMirrored from the technical debt tree debt: y\n\nOutro'))
    assert.equal(puts[0].body.fields.description, `Intro\n\n${TEXT}\n\nOutro`)
    const same = await run(crlf(`Intro\n\n${TEXT}\n\nOutro`))
    assert.equal(same.puts.length, 0)
  })
})

describe('mergeBlock', () => {
  it('returns the text alone for an empty description', () => {
    const r = mergeBlock('', { start: 'a', end: 'b', text: 'T' })
    assert.deepEqual(r, { description: 'T' })
  })
})

describe('applyPlan for comment plans', () => {
  it('posts the body to the issue comment collection and never edits the issue', async () => {
    const s = stub({ 'PROJ-586': 'Resolved' })
    const plan = planWith([
      { key: 'PROJ-586', summary: 'Bind write requests to a form', steps: [{ comment: { action: 'add', body: 'Verified on the lab stand.' } }], state: 'pending' }
    ])
    plan.operation = 'comment'
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.applied, 1)
    assert.equal(plan.rows[0].state, 'done')
    assert.equal(s.posts.length, 1)
    assert.equal(s.posts[0].path, '/rest/api/2/issue/PROJ-586/comment')
    assert.deepEqual(s.posts[0].body, { body: 'Verified on the lab stand.' })
    assert.equal(s.puts.length, 0)
  })

  it('puts an edit to the comment own path rather than to the issue', async () => {
    const s = stub({ 'PROJ-586': 'Resolved' })
    const plan = planWith([
      { key: 'PROJ-586', summary: 's', steps: [{ comment: { action: 'edit', id: '45678', body: 'Corrected: the stand runs firmware 2.4.1.' } }], state: 'pending' }
    ])
    plan.operation = 'comment'
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.applied, 1)
    assert.equal(s.posts.length, 0)
    assert.equal(s.puts.length, 1)
    assert.equal(s.puts[0].path, '/rest/api/2/issue/PROJ-586/comment/45678')
    assert.deepEqual(s.puts[0].body, { body: 'Corrected: the stand runs firmware 2.4.1.' })
  })

  it('accepts a comment plan through the operation guard', async () => {
    const s = stub({ 'PROJ-586': 'Resolved' })
    const plan = planWith([{ key: 'PROJ-586', summary: 's', steps: [{ comment: { action: 'add', body: 'b' } }], state: 'pending' }])
    plan.operation = 'comment'
    assert.ok(await applyPlan({ plan, client: s.client, persist: noop }))
  })

  it('writes the comment alongside a transition when one row carries both steps', async () => {
    const s = stub({ 'PROJ-586': 'In Progress' })
    const plan = planWith([
      {
        key: 'PROJ-586',
        summary: 's',
        from: 'In Progress',
        steps: [{ transitionId: '821', to: 'Review' }, { comment: { action: 'add', body: 'Ready for review.' } }],
        state: 'pending'
      }
    ])
    const outcome = await applyPlan({ plan, client: s.client, persist: noop })

    assert.equal(outcome.applied, 1)
    assert.deepEqual(
      s.posts.map((p) => p.path),
      ['/rest/api/2/issue/PROJ-586/transitions', '/rest/api/2/issue/PROJ-586/comment']
    )
  })
})

describe('applyPlan with login placeholders', () => {
  it('sends the resolved login and keeps the placeholder in the plan', async () => {
    const s = stub({ 'PROJ-1': 'Review' })
    const plan = planWith([{ key: 'PROJ-1', summary: 's', from: 'Review', steps: [{ fields: { assignee: { name: '<JIRA_QA>' } } }], state: 'pending' }])
    plan.operation = 'edit'
    await applyPlan({ plan, client: s.client, persist: noop, values: { qa: 'qa.login' } })

    assert.deepEqual(s.puts[0].body, { fields: { assignee: { name: 'qa.login' } } })
    assert.equal(plan.rows[0].steps[0].fields.assignee.name, '<JIRA_QA>')
  })
})

describe('applyPlan with a description guard', () => {
  it('sends a description of the expected shape that differs, skips one of another shape, and sends nothing when it is equal', async () => {
    const descriptions = { 'PROJ-1': 'h3. Debt\n* old', 'PROJ-2': 'Written by hand.', 'PROJ-3': 'h3. Debt\r\n\r\n* same' }
    const puts = []
    const gets = []
    const client = {
      get: async (path) => {
        gets.push(path)
        return { fields: { status: { name: 'Opened' }, description: descriptions[keyFrom(path)] } }
      },
      put: async (path, body) => {
        puts.push({ path, body })
      }
    }
    const row = (key, description) => ({ key, summary: 's', from: 'Opened', body: { shape: '^h3\\. Debt\\n(?:\\* [^\\n]*\\n)+$' }, steps: [{ fields: { description } }], state: 'pending' })
    const plan = { ...planWith([row('PROJ-1', 'h3. Debt\n* new'), row('PROJ-2', 'h3. Debt\n* new'), row('PROJ-3', 'h3. Debt\n* same')]), operation: 'edit' }
    const outcome = await applyPlan({ plan, client, persist: noop })

    assert.deepEqual([outcome.applied, outcome.skippedDrift, outcome.unchanged], [1, 1, 1])
    assert.deepEqual(gets, ['/rest/api/2/issue/PROJ-1?fields=status,description', '/rest/api/2/issue/PROJ-2?fields=status,description', '/rest/api/2/issue/PROJ-3?fields=status,description'])
    assert.deepEqual(puts, [{ path: '/rest/api/2/issue/PROJ-1', body: { fields: { description: 'h3. Debt\n* new' } } }])
    assert.deepEqual(plan.rows.map((r) => r.state), ['done', 'skipped-drift', 'done'])
    assert.equal(plan.rows[1].error, 'The description was not built from the template; left untouched.')
    assert.equal(plan.rows[2].note, 'the description is already up to date; nothing was sent')
  })
})

describe('applyPlan version steps', () => {
  const plan = (row) => ({ version: 1, operation: 'version', purpose: 'versions', allowlist: ['PROJ'], discoveredAt: '2026-09-09T13:06:36.000+03:00', rows: [row] })
  const update = (extra = {}) => ({ key: '1.2', project: 'PROJ', summary: 's', expect: { name: '1.2', released: false }, steps: [{ version: { action: 'update', id: '102', fields: { name: '1.2.0' } } }], state: 'pending', ...extra })
  const create = () => ({ key: '1.3.0', project: 'PROJ', summary: 's', steps: [{ version: { action: 'create', fields: { name: '1.3.0', project: 'PROJ' } } }], state: 'pending' })
  function client({ version, versions = [] }) {
    const sent = []
    return {
      sent,
      client: {
        get: async (path) => (path.endsWith('/versions') ? versions : version),
        post: async (path, body) => sent.push({ method: 'POST', path, body }),
        put: async (path, body) => sent.push({ method: 'PUT', path, body })
      }
    }
  }

  it('skips a version update as drifted when its name or released differ from expect', async () => {
    for (const version of [{ id: '102', name: '1.2-renamed', released: false }, { id: '102', name: '1.2', released: true }]) {
      const c = client({ version })
      const p = plan(update())
      const outcome = await applyPlan({ plan: p, client: c.client, persist: noop })
      assert.equal(outcome.skippedDrift, 1)
      assert.equal(p.rows[0].state, 'skipped-drift')
      assert.match(p.rows[0].error, /Expected version "1\.2"/)
      assert.deepEqual(c.sent, [])
    }
  })

  it('sends a version update as a PUT when the version matches expect', async () => {
    const c = client({ version: { id: '102', name: '1.2', released: false } })
    const p = plan(update())
    const outcome = await applyPlan({ plan: p, client: c.client, persist: noop })
    assert.equal(outcome.applied, 1)
    assert.deepEqual(c.sent, [{ method: 'PUT', path: '/rest/api/2/version/102', body: { name: '1.2.0' } }])
  })

  it('a create of a name that exists now is done with a note', async () => {
    const c = client({ versions: [{ id: '5', name: '1.3.0' }] })
    const p = plan(create())
    await applyPlan({ plan: p, client: c.client, persist: noop })
    assert.equal(p.rows[0].state, 'done')
    assert.equal(p.rows[0].note, 'the version already exists; nothing was sent')
    assert.deepEqual(c.sent, [])
  })

  it('a create of a new name is a POST', async () => {
    const c = client({ versions: [] })
    await applyPlan({ plan: plan(create()), client: c.client, persist: noop })
    assert.deepEqual(c.sent, [{ method: 'POST', path: '/rest/api/2/version', body: { name: '1.3.0', project: 'PROJ' } }])
  })

  it('admits a version plan through the operation guard', async () => {
    const c = client({ version: { id: '102', name: '1.2', released: false } })
    assert.ok(await applyPlan({ plan: plan(update()), client: c.client, persist: noop }))
  })
})
