// lib/routes.mjs and routes.mjs: the routes the chosen statuses need, checked per issue type.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { checkRoutes, routeLines } from '../lib/routes.mjs'
import { describeRoutes } from '../routes.mjs'

const hop = (to, extra = {}) => ({ id: to, name: `to ${to}`, to, requiredFields: [], allowedValues: {}, ...extra })
const type = (workflow, unsampled = []) => ({ workflow, samples: {}, unavailable: {}, unsampledStatuses: unsampled.map((status) => ({ status, reason: 'none' })) })
const STATUSES = { initial: 'Opened', start: 'In Progress', handoff: 'Review' }
const FULL = { Opened: [hop('In Progress')], 'In Progress': [hop('Review'), hop('Opened')], Review: [] }
const stateOf = (workflowByType, statuses = STATUSES) => checkRoutes({ workflowByType }, statuses).map((r) => [r.type, r.route, r.state])

describe('checkRoutes', () => {
  it('checks the start, the hand-off and the return of each type', () => {
    assert.deepEqual(stateOf({ Bug: type(FULL) }), [['Bug', 'start', 'verified'], ['Bug', 'handoff', 'verified'], ['Bug', 'return', 'verified']])
  })

  it('names the unsampled status a route goes through', () => {
    const [, handoff] = checkRoutes({ workflowByType: { Epic: type({ ...FULL, 'In Progress': [] }, ['In Progress']) } }, STATUSES)
    assert.deepEqual([handoff.state, handoff.detail], ['unverified', 'no issue of this type to sample in: In Progress'])
  })

  it('tells a status the type lacks from a status with no route to it', () => {
    assert.deepEqual(stateOf({ Task: type({ Opened: [hop('In Progress')], 'In Progress': [] }) }), [['Task', 'start', 'verified'], ['Task', 'handoff', 'missing'], ['Task', 'return', 'none']])
  })

  it('marks a route with a conditional hop, and one with a required field, which the plugin never fills', () => {
    const graph = { Opened: [hop('In Progress', { conditional: true })], 'In Progress': [hop('Review', { requiredFields: ['resolution'] }), hop('Opened')], Review: [] }
    assert.deepEqual(stateOf({ Bug: type(graph) }).map((r) => r[2]), ['conditional', 'blocked', 'verified'])
  })

  it('does not count a return that passes through the hand-off status', () => {
    const graph = { Opened: [hop('In Progress')], 'In Progress': [hop('Review')], Review: [hop('Opened')] }
    assert.equal(stateOf({ Bug: type(graph) })[2][2], 'none')
  })

  it('leaves out a route whose statuses are not chosen', () => {
    assert.deepEqual(stateOf({ Bug: type(FULL) }, { initial: null, start: 'In Progress', handoff: 'Review' }).map((r) => r[1]), ['handoff'])
  })
})

describe('routes.mjs', () => {
  const facts = { discoveredAt: '2026-12-25T00:00:00Z', statusCategories: { Opened: 'new', 'In Progress': 'indeterminate', Review: 'done' }, workflowByType: { Bug: type(FULL), Epic: type({ ...FULL, 'In Progress': [] }, ['In Progress']) } }

  it('lists the routes to verify and the statuses Jira counts as closed', () => {
    const out = describeRoutes(facts, { ...STATUSES, excluded: [] })
    assert.deepEqual(out.unverified.map((r) => `${r.type} ${r.route}`), ['Epic handoff', 'Epic return'])
    assert.deepEqual(out.closed, ['Review'])
    const text = routeLines(out.routes).join('\n')
    assert.match(text, /Epic: hand-off "In Progress" → "Review": unverified \(no issue of this type to sample in: In Progress\)/)
  })

  it('takes a candidate status in place of the configured one, and refuses one no type has', () => {
    assert.equal(describeRoutes(facts, { ...STATUSES, handoff: 'Opened', excluded: [] }).routes.find((r) => r.route === 'handoff').to, 'Opened')
    assert.throws(() => describeRoutes(facts, { ...STATUSES, handoff: 'Reviewed', excluded: [] }), /no issue type has the status "Reviewed"/)
  })

  it('refuses a profile from before the per-type record', () => {
    assert.throws(() => describeRoutes({ workflow: {} }, STATUSES), /run discover\.mjs again/)
  })
})
