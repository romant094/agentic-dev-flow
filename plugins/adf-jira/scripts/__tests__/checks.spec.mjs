import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { planCheckErrors } from '../lib/checks.mjs'

const facts = {
  project: { key: 'PROJ' },
  linkTypes: [{ name: 'Relates' }, { name: 'Blocks' }],
  issueTypes: [
    { name: 'Task', fields: ['summary', 'priority'], priorities: ['Major', 'Minor'] },
    { name: 'Sub-task', fields: ['summary', 'parent'], priorities: [] },
    { name: 'Bug' }
  ]
}

const linkPlan = (type) => ({ rows: [{ key: 'PROJ-1', steps: [{ link: { type, inwardIssue: 'PROJ-1', outwardIssue: 'PROJ-2' } }] }] })
const createPlan = (project, type, priority) => ({
  rows: [{ key: '(new)', project, steps: [{ create: { fields: { project: { key: project }, issuetype: { name: type }, ...(priority ? { priority: { name: priority } } : {}) } } }] }]
})

describe('planCheckErrors', () => {
  it('refuses a link type the profile does not list, naming the known ones', () => {
    const errors = planCheckErrors(linkPlan('Duplicate'), facts)
    assert.equal(errors.length, 1)
    assert.match(errors[0], /link type "Duplicate" is not in discovered.json \(Relates, Blocks\)/)
  })

  it('refuses a link step when the profile has no link types', () => {
    const { linkTypes, ...old } = facts
    assert.match(planCheckErrors(linkPlan('Relates'), old)[0], /no link types; run \/adf-jira:setup/)
  })

  it('names disabled issue linking when the profile has an empty list of link types', () => {
    const errors = planCheckErrors(linkPlan('Relates'), { ...facts, linkTypes: [] })
    assert.equal(errors.length, 1)
    assert.match(errors[0], /the instance has no link types \(issue linking may be disabled\); run \/adf-jira:setup/)
  })

  it('passes a link type the profile lists', () => {
    assert.deepEqual(planCheckErrors(linkPlan('Blocks'), facts), [])
  })

  it('refuses a create row without a priority when its screen takes one', () => {
    assert.match(planCheckErrors(createPlan('PROJ', 'Task'), facts)[0], /Task takes a priority on its create screen/)
  })

  it('refuses a priority not allowed on the screen', () => {
    assert.match(planCheckErrors(createPlan('PROJ', 'Task', 'Blocker'), facts)[0], /Blocker is not one of Major, Minor/)
  })

  it('refuses a create row whose type has no screen fields in the profile, with the setup hint', () => {
    assert.match(planCheckErrors(createPlan('PROJ', 'Bug'), facts)[0], /run \/adf-jira:setup/)
  })

  it('does not check a row in another project than the discovered one', () => {
    assert.deepEqual(planCheckErrors(createPlan('OTHER', 'Task'), facts), [])
  })

  it('passes a create row of a type whose screen has no priority, with none set', () => {
    assert.deepEqual(planCheckErrors(createPlan('PROJ', 'Sub-task'), facts), [])
  })

  it('passes a create row with an allowed priority', () => {
    assert.deepEqual(planCheckErrors(createPlan('PROJ', 'Task', 'Major'), facts), [])
  })
})
