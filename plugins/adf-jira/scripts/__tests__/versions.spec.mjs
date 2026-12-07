import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { main } from '../versions.mjs'
import { applyPlan } from '../lib/apply.mjs'
import { JiraClient } from '../lib/client.mjs'
import { loadPlan } from '../lib/plan.mjs'
import { checkChanges } from '../lib/versions.mjs'
import { fakeJira } from './fake-jira.mjs'

const self = (id) => `https://jira.example.com/rest/api/2/version/${id}`
const VERSIONS = [
  { id: '101', name: '1.1', released: false, archived: false, self: self('101'), projectId: 1 },
  { id: '102', name: '1.2', released: false, archived: false, self: self('102'), projectId: 1, startDate: '2026-12-01' },
  { id: '100', name: '1.0', released: true, archived: false, self: self('100'), projectId: 1 }
]
const ALLOW = ['PROJ']
const check = (changes, versions = VERSIONS, project = 'PROJ') => checkChanges({ version: 1, project, changes }, versions, ALLOW)
const fieldsOf = (row) => row.steps[0].version.fields

const DESIGN = [
  { create: { name: '1.3.0', startDate: '2027-04-17', releaseDate: '2027-08-17' } },
  { rename: { name: '1.2', to: '1.2.0' } },
  { dates: { name: '1.2.0', releaseDate: '2027-04-16' } },
  { release: { name: '1.1', date: '2026-12-15', moveUnfixedTo: '1.2.0' } }
]

describe('checkChanges', () => {
  it('checks each change against the versions as earlier changes leave them: the design example passes', () => {
    const { errors, rows } = check(DESIGN)
    assert.deepEqual(errors, [])
    assert.equal(rows.length, 3)
    assert.deepEqual(rows[0], {
      key: '1.3.0',
      project: 'PROJ',
      summary: 'create, startDate 2027-04-17, releaseDate 2027-08-17',
      steps: [{ version: { action: 'create', fields: { name: '1.3.0', project: 'PROJ', startDate: '2027-04-17', releaseDate: '2027-08-17' } } }],
      state: 'pending'
    })
    assert.equal(rows[1].key, '1.2')
    assert.deepEqual(rows[1].expect, { name: '1.2', released: false })
    assert.deepEqual(rows[1].steps, [{ version: { action: 'update', id: '102', fields: { name: '1.2.0', releaseDate: '2027-04-16' } } }])
    assert.equal(rows[2].key, '1.1')
    assert.deepEqual(rows[2].expect, { name: '1.1', released: false })
  })

  it('refuses a project outside the allowlist, a create of an existing name, a rename, dates or release of a missing name, a rename to an existing name, a release of a released version, and a moveUnfixedTo that is missing, released or created in this plan', () => {
    const { errors, rows } = check(
      [
        { create: { name: '1.1' } },
        { rename: { name: '9.9', to: '9.10' } },
        { dates: { name: '8.8', releaseDate: '2027-01-01' } },
        { release: { name: '7.7', date: '2027-01-01' } },
        { rename: { name: '1.1', to: '1.2' } },
        { release: { name: '1.0', date: '2027-01-01' } },
        { release: { name: '1.1', date: '2027-01-01', moveUnfixedTo: '6.6' } },
        { release: { name: '1.2', date: '2027-01-01', moveUnfixedTo: '1.0' } },
        { create: { name: '2.0' } },
        { release: { name: '1.1', date: '2027-01-01', moveUnfixedTo: '2.0' } }
      ],
      VERSIONS,
      'OTHER'
    )
    assert.deepEqual(rows, [])
    assert.equal(errors.length, 10)
    const text = errors.join('\n')
    for (const re of [/project OTHER is not in the allowlist/, /version 1\.1 already exists/, /version 9\.9 does not exist/, /version 8\.8 does not exist/, /version 7\.7 does not exist/, /to 1\.2: another version holds that name now/, /version 1\.0 is already released/, /moveUnfixedTo 6\.6 does not exist/, /moveUnfixedTo 1\.0 is released/, /moveUnfixedTo 2\.0 is created in this plan; create it in an earlier plan first/]) {
      assert.match(text, re)
    }
  })

  it('merges the changes to one version into one row with one step', () => {
    const { errors, rows } = check([
      { rename: { name: '1.1', to: '1.1.0' } },
      { dates: { name: '1.1.0', startDate: '2026-12-02' } },
      { dates: { name: '1.1.0', releaseDate: '2026-12-20' } },
      { create: { name: '3.0' } },
      { dates: { name: '3.0', releaseDate: '2028-01-01' } },
      { rename: { name: '3.0', to: '3.0.0' } }
    ])
    assert.deepEqual(errors, [])
    assert.equal(rows.length, 2)
    assert.equal(rows[0].steps.length, 1)
    assert.deepEqual(fieldsOf(rows[0]), { name: '1.1.0', startDate: '2026-12-02', releaseDate: '2026-12-20' })
    assert.equal(rows[1].key, '3.0.0')
    assert.deepEqual(fieldsOf(rows[1]), { name: '3.0.0', project: 'PROJ', releaseDate: '2028-01-01' })
  })

  it('a release sends released true, releaseDate and moveUnfixedIssuesTo as the target\'s self', () => {
    const { errors, rows } = check([{ release: { name: '1.1', date: '2026-12-15', moveUnfixedTo: '1.2' } }])
    assert.deepEqual(errors, [])
    assert.deepEqual(fieldsOf(rows[0]), { released: true, releaseDate: '2026-12-15', moveUnfixedIssuesTo: self('102') })
    const plain = check([{ release: { name: '1.1', date: '2026-12-15' } }])
    assert.deepEqual(fieldsOf(plain.rows[0]), { released: true, releaseDate: '2026-12-15' })
  })

  it('refuses a date that is not YYYY-MM-DD', () => {
    const { errors } = check([
      { create: { name: '4.0', releaseDate: '17.08.2027' } },
      { dates: { name: '1.1', startDate: '2027-02-30' } },
      { release: { name: '1.2', date: 'tomorrow' } },
      { dates: { name: '1.2' } }
    ])
    assert.equal(errors.length, 4)
    assert.match(errors[0], /releaseDate must be YYYY-MM-DD/)
    assert.match(errors[1], /startDate must be YYYY-MM-DD/)
    assert.match(errors[2], /date must be YYYY-MM-DD/)
  })

  it('refuses a moveUnfixedTo whose target another change of the plan releases', () => {
    const three = [...VERSIONS, { id: '103', name: '1.3', released: false, archived: false, self: self('103') }]
    const { errors } = check([{ rename: { name: '1.2', to: '1.2.0' } }, { release: { name: '1.1', date: '2026-12-15', moveUnfixedTo: '1.2.0' } }, { release: { name: '1.2.0', date: '2026-12-20', moveUnfixedTo: '1.3' } }], three)
    assert.equal(errors.length, 1)
    assert.match(errors[0], /moveUnfixedTo 1\.2\.0 is released by another change of this plan; release it in a later plan/)
  })

  it('refuses a rename to a name another version holds now, even when an earlier change frees it', () => {
    const chain = check([{ dates: { name: '1.1', releaseDate: '2026-12-20' } }, { rename: { name: '1.2', to: '1.2.0' } }, { rename: { name: '1.1', to: '1.2' } }])
    assert.equal(chain.errors.length, 1)
    assert.match(chain.errors[0], /cannot rename 1\.1 to 1\.2: another version holds that name now.*in a later plan/)
    const swap = check([{ rename: { name: '1.1', to: 'tmp' } }, { rename: { name: '1.2', to: '1.1' } }, { rename: { name: 'tmp', to: '1.2' } }])
    assert.equal(swap.errors.length, 2)
  })

  it('refuses a key outside the fields of a change kind and an unknown top-level key', () => {
    const { errors } = checkChanges(
      { version: 1, project: 'PROJ', extra: 1, changes: [{ create: { name: '2.0', relaseDate: '2027-01-01' } }, { release: { name: '1.1', date: '2027-01-01', releaseDate: '2030-01-01' } }, { rename: { name: '1.1', to: 'x', date: '2027-01-01' } }, { dates: { name: '1.1', releaseDate: '2027-01-01', to: 'y' } }, {}, { create: { name: 'a' }, dates: { name: 'b' } }] },
      VERSIONS,
      ALLOW
    )
    const text = errors.join('\n')
    for (const re of [/unknown key extra/, /change 1 \(create\) has unknown key relaseDate/, /change 2 \(release\) has unknown key releaseDate/, /change 3 \(rename\) has unknown key date/, /change 4 \(dates\) has unknown key to/, /change 5 must hold exactly one/, /change 6 must hold exactly one/]) assert.match(text, re)
  })

  it('refuses a malformed intent with every error', () => {
    const { errors } = checkChanges({ version: 2, changes: [{ create: { name: 'a' }, rename: {} }, { drop: {} }] }, VERSIONS, ALLOW)
    assert.equal(errors.length, 4)
  })
})

const CONFIG = { baseUrl: 'https://jira.example.com', allowlist: ['PROJ'] }
const FACTS = { discoveredAt: '2026-10-21T10:00:00.000Z', issueTypes: [], workflow: {} }
const NOW = new Date('2026-10-22T10:00:00.000Z')

function host({ facts = FACTS } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'adf-jira-versions-'))
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  write('.claude/adf-extensions.json', JSON.stringify({ contract: '1.7', extensions: [{ plugin: 'adf-jira@agentic-dev-flow', config: CONFIG }] }))
  write('.claude/.env', 'JIRA_PAT=token-value\n')
  write('.claude/jira/profile/discovered.json', JSON.stringify(facts))
  return root
}
const jiraWith = () => fakeJira({ versions: { PROJ: structuredClone(VERSIONS) } })
const deps = (root, jira) => ({ cwd: root, run: () => null, now: () => NOW, ignored: () => true, home: join(root, 'home'), processEnv: {}, fetch: jira.fetch })
const changesFile = (root, value) => {
  const file = join(root, 'changes.json')
  writeFileSync(file, JSON.stringify(value))
  return file
}

describe('versions.mjs', () => {
  it('versions.mjs list prints the project versions', async () => {
    const root = host()
    const jira = jiraWith()
    const out = await main(['list'], deps(root, jira))
    assert.equal(out.ok, true)
    assert.equal(out.project, 'PROJ')
    assert.deepEqual(out.versions[1], { id: '102', name: '1.2', released: false, archived: false, startDate: '2026-12-01', releaseDate: null })
    assert.equal(out.versions[2].released, true)
    await assert.rejects(main(['list', '--project', 'OTHER'], deps(root, jira)), /OTHER is not in the allowlist/)
    assert.deepEqual(jira.writes(), [])
  })

  it('versions.mjs plan writes a version plan under .adf/jira/versions/ and refuses an invalid intent with every error', async () => {
    const root = host()
    const jira = jiraWith()
    const out = await main(['plan', '--file', changesFile(root, { version: 1, project: 'PROJ', changes: DESIGN })], deps(root, jira))
    assert.equal(out.ok, true)
    assert.equal(out.rows, 3)
    assert.match(out.plan, /\.adf\/jira\/versions\/plan-version-2026-10-22-1000\.json$/)
    const plan = loadPlan(out.plan)
    assert.equal(plan.operation, 'version')
    assert.equal(plan.purpose, 'versions')
    assert.deepEqual(plan.allowlist, ['PROJ'])
    assert.equal(plan.discoveredAt, FACTS.discoveredAt)
    assert.equal(plan.rows.length, 3)
    assert.deepEqual(jira.writes(), [])

    const bad = await main(['plan', '--file', changesFile(root, { version: 1, project: 'PROJ', changes: [{ create: { name: '1.1' } }, { release: { name: '0.1', date: '2027-01-01' } }] })], deps(root, jira))
    assert.equal(bad.ok, false)
    assert.equal(bad.errors.length, 2)
    const foreign = await main(['plan', '--file', changesFile(root, { version: 1, project: 'OTHER', changes: [{ create: { name: 'x' } }] })], deps(root, jira))
    assert.equal(foreign.ok, false)
    assert.match(foreign.errors[0], /OTHER is not in the allowlist/)
  })

  it('a written plan applies through the runner', async () => {
    const root = host()
    const jira = jiraWith()
    const out = await main(['plan', '--file', changesFile(root, { version: 1, project: 'PROJ', changes: DESIGN })], deps(root, jira))
    const plan = loadPlan(out.plan)
    const client = new JiraClient({ url: 'https://jira.example.com', pat: 'token-value' }, jira.fetch)
    const outcome = await applyPlan({ plan, client, persist: (p) => writeFileSync(out.plan, JSON.stringify(p)) })
    assert.equal(outcome.applied, 3)
    const now = Object.fromEntries(jira.versions.PROJ.map((v) => [v.name, v]))
    assert.equal(now['1.3.0'].releaseDate, '2027-08-17')
    assert.equal(now['1.2.0'].releaseDate, '2027-04-16')
    assert.equal(now['1.1'].released, true)
    assert.equal(readFileSync(out.plan, 'utf8').includes('"done"'), true)
  })
})
