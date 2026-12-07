// sync-debt.mjs and lib/sync-debt.mjs: the debt tree's groups, the grouping check, the plans and
// the key write-back, against a real debt tree through the core's debt CLI (the core beside this
// plugin). Jira is a fake fetch; nothing reaches the network.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { main } from '../sync-debt.mjs'
import { applyPlan, bodyLines, mergeBlock } from '../lib/apply.mjs'
import { JiraClient } from '../lib/client.mjs'
import { mentionsOf, readIssue } from '../lib/debt-jira.mjs'
import { blockMarkers, loadDebtTemplate, parseDebtTemplate, PREVIOUS_SHAPE, renderDebtDescription } from '../lib/debt-description.mjs'
import { loadPlan } from '../lib/plan.mjs'
import { fakeJira, issue } from './fake-jira.mjs'

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const NOW = new Date('2026-10-22T10:00:00.000Z')
const HEADER = '| ID | Title | Anchors | Class | Source | Tracker |\n|---|---|---|---|---|---|\n'
const ROOT = '# Technical Debt\n\n## Blocks\n\n| Block | Covers |\n|---|---|\n| [`snmp`](snmp/index.md) | SNMP |\n| [`ui`](ui/index.md) | UI |\n'
const SNMP = `# SNMP\n\nLast id: \`snmp-04\`\n\n${HEADER}| \`snmp-01\` | Trailing index extracted in three places | \`a.ts:12\`, \`b.ts:40\` | debt | c1 | PROJ-7 |\n| \`snmp-02\` | Walk ignores the timeout | \`walk.ts:5\` | defect | c1 | PROJ-7 |\n| \`snmp-03\` | Index parse duplicated again | \`a.ts:80\` | debt | c2 | |\n| \`snmp-04\` | Session pool leaks | \`pool.ts:3\` | defect | c2 | |\n`
const UI = `# UI\n\nLast id: \`ui-02\`\n\n${HEADER}| \`ui-01\` | Form labels drift | \`form.tsx:1\` | decision | c3 | PROJ-9 |\n| \`ui-02\` | Table sort is unstable | \`table.tsx:9\` | defect | c3 | |\n`
const CONFIG = { baseUrl: 'https://jira.example.com', allowlist: ['PROJ'], debtEpic: 'PROJ-1', statuses: { initial: 'Opened' } }
const FACTS = {
  discoveredAt: '2026-10-21T10:00:00.000Z',
  issueTypes: [
    { name: 'Sub-task', subtask: true, requiredFields: ['project', 'issuetype', 'summary', 'parent', 'reporter'] },
    { name: 'Task', subtask: false, requiredFields: ['project', 'issuetype', 'summary'] },
    { name: 'Epic', subtask: false, requiredFields: ['project', 'issuetype', 'summary'] },
    { name: 'Bug', subtask: false, requiredFields: ['project', 'issuetype', 'summary'] },
    { name: 'Story', subtask: false, requiredFields: ['project', 'issuetype', 'summary', 'customfield_1'] }
  ],
  fieldMap: { 'Epic Link': 'customfield_10100' },
  workflow: {}
}

function host({ config = CONFIG, files = {}, facts = FACTS } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'adf-jira-sync-debt-'))
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  write('.claude/adf-extensions.json', JSON.stringify({ contract: '1.7', debt: { root: 'debt' }, extensions: [{ plugin: 'adf-jira@agentic-dev-flow', config }] }))
  write('.claude/.env', 'JIRA_PAT=token-value\n')
  write('.claude/jira/profile/discovered.json', JSON.stringify(facts))
  write('debt/index.md', ROOT)
  write('debt/snmp/index.md', SNMP)
  write('debt/ui/index.md', UI)
  for (const [path, text] of Object.entries(files)) write(path, text)
  return root
}

const TREE = () => ({
  'PROJ-1': issue('PROJ-1', { type: 'Epic', summary: 'Technical debt' }),
  'PROJ-7': issue('PROJ-7', { summary: 'Index handling' }),
  'PROJ-9': issue('PROJ-9', { status: 'Resolved', fields: { resolution: { name: 'Fixed' } } }),
  'PROJ-20': issue('PROJ-20', { type: 'Sub-task', subtask: true, parent: 'PROJ-1', summary: 'Stale child' }),
  'PROJ-21': issue('PROJ-21', { type: 'Bug', status: 'In Progress', summary: 'Parse crash' }),
  'PROJ-22': issue('PROJ-22', { type: 'Bug', status: 'Closed', summary: 'Old crash' })
})
const MORE = () => ({
  ...TREE(),
  'PROJ-23': issue('PROJ-23', { type: 'Task', summary: 'Unrelated task' }),
  'PROJ-24': issue('PROJ-24', { type: 'Story', summary: 'Linked by epic link', fields: { customfield_10100: 'PROJ-1' } }),
  'PROJ-25': issue('PROJ-25', { type: 'Bug', summary: 'Open bug' })
})
// TREE with the issue of the group PROJ-9 open in the initial status, so it gets an edit row.
const OPEN = () => ({ ...TREE(), 'PROJ-9': issue('PROJ-9', { summary: 'Form labels' }) })
const RELATES = { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' }
// A profile with the team rules: Task's create screen takes a priority, and Relates is a link type.
const RULE_FACTS = {
  ...FACTS,
  project: { key: 'PROJ' },
  issueTypes: FACTS.issueTypes.map((t) => (t.name === 'Task' ? { ...t, fields: ['project', 'issuetype', 'summary', 'description', 'priority', 'assignee'], priorities: ['Minor', 'Major'] } : t)),
  linkTypes: [RELATES]
}
const BLOCK_START = 'h3. Technical debt'
const BLOCK_END = "^Mirrored from the technical debt tree debt: each entry above is a row there that carries this issue's key\\.$"
const FOOTER = "\n\nMirrored from the technical debt tree debt: each entry above is a row there that carries this issue's key."
const deps = (root, jira = fakeJira({ issues: TREE() })) => ({ cwd: root, run: () => null, now: () => NOW, ignored: () => true, home: join(root, 'home'), processEnv: {}, fetch: jira.fetch })
const call = (root, ...argv) => main(argv, deps(root))
const open = (root, ...argv) => main(argv, deps(root, fakeJira({ issues: OPEN() })))
const clientOf = (jira) => new JiraClient({ url: 'https://jira.example.com', pat: 'token-value' }, jira.fetch)
const grouping = (root, value) => {
  const file = join(root, 'grouping.json')
  writeFileSync(file, JSON.stringify(value))
  return file
}
const GROUPING = {
  version: 1,
  join: [{ key: 'PROJ-7', entries: ['snmp-03'] }],
  create: [{ summary: 'Session pool leaks connections', entries: ['snmp-04'] }],
  wait: [{ entry: 'ui-02', reason: 'the sort may be the grid library; ask its owner first' }]
}

describe('sync-debt.mjs state', () => {
  it('returns the groups by key and the keyless entries with what they relate to', async () => {
    const root = host()
    const state = await call(root, 'state')
    assert.deepEqual([state.ok, state.root, state.epic, state.initial], [true, 'debt', 'PROJ-1', 'Opened'])
    assert.deepEqual(state.groups.map((g) => [g.key, g.entries.map((e) => e.id)]), [['PROJ-7', ['snmp-01', 'snmp-02']], ['PROJ-9', ['ui-01']]])
    assert.deepEqual(state.groups[0].entries[0], { id: 'snmp-01', block: 'snmp', subBlock: null, title: 'Trailing index extracted in three places', anchors: ['a.ts:12', 'b.ts:40'], class: 'debt', files: ['debt/snmp/index.md'] })
    assert.deepEqual(state.keyless.map((e) => e.id), ['snmp-03', 'snmp-04', 'ui-02'])
    assert.deepEqual(state.keyless[0].related, { groups: [{ key: 'PROJ-7', by: ['block', 'anchor-file'] }], entries: [{ id: 'snmp-04', by: ['block'] }] })
    assert.deepEqual(state.keyless[2].related, { groups: [{ key: 'PROJ-9', by: ['block'] }], entries: [] })
  })

  it('ignores resolved rows: a resolved entry is in no group, and a group whose entries are all resolved gets no edit row', async () => {
    const resolved = (rows) => `# Resolved\n\n| ID | Title | Anchors | Class | Tracker | Resolved by | Date |\n|---|---|---|---|---|---|---|\n${rows.join('\n')}\n`
    const by = '`openspec/changes/archive/2026-10-20-fix`'
    const root = host({
      files: {
        'debt/snmp/index.md': SNMP.replace('Last id: `snmp-04`', 'Last id: `snmp-05`'),
        'debt/snmp/resolved.md': resolved([`| \`snmp-05\` | Walk retries forever | \`walk.ts:9\` | defect | PROJ-7 | ${by} | 2026-10-20 |`]),
        'debt/ui/index.md': UI.replace('Last id: `ui-02`', 'Last id: `ui-04`'),
        'debt/ui/resolved.md': resolved([`| \`ui-03\` | Grid flickers | \`grid.tsx:1\` | defect | PROJ-11 | ${by} | 2026-10-20 |`, `| \`ui-04\` | Grid jumps | \`grid.tsx:7\` | defect | |  ${by} | 2026-10-20 |`])
      }
    })
    const state = await call(root, 'state')
    assert.deepEqual(state.groups.map((g) => [g.key, g.entries.map((e) => e.id)]), [['PROJ-7', ['snmp-01', 'snmp-02']], ['PROJ-9', ['ui-01']]])
    assert.deepEqual(state.keyless.map((e) => e.id), ['snmp-03', 'snmp-04', 'ui-02'])
    assert.deepEqual(state.order, ['snmp-01', 'snmp-02', 'snmp-03', 'snmp-04', 'ui-01', 'ui-02'])
    const plan = await open(root, 'plan', '--file', grouping(root, GROUPING), '--type', 'Sub-task', '--attach', 'parent', '--assignee', '<JIRA_ASSIGNEE>')
    assert.deepEqual(plan.rows, { create: 1, edit: 2, link: 0 })
    assert.deepEqual(loadPlan(plan.plans.edit).rows.map((r) => [r.key, r.entries]), [['PROJ-7', ['snmp-01', 'snmp-02', 'snmp-03']], ['PROJ-9', ['ui-01']]])
  })
})

describe('sync-debt.mjs state reads Jira', () => {
  it('reads each group\'s issue: status, initial, done, summary; lists a key Jira does not know under missing', async () => {
    const root = host({ files: { 'debt/ui/index.md': UI.replace('| PROJ-9 |', '| PROJ-404 |') } })
    const state = await call(root, 'state')
    assert.deepEqual(state.groups[0].issue, { status: 'Opened', initial: true, done: false, summary: 'Index handling', resolution: null })
    assert.deepEqual(state.missing, ['PROJ-404'])
    assert.equal(state.groups[1].issue, null)
  })

  it('reports a group whose issue is done under closed, with its resolution and entries', async () => {
    const state = await call(host(), 'state')
    assert.deepEqual(state.closed, [{ key: 'PROJ-9', status: 'Resolved', resolution: 'Fixed', entries: ['ui-01'] }])
    assert.equal(state.groups[1].issue.done, true)
  })

  it('writes the open epic children and open bugs no entry holds to a candidates file and prints one line each', async () => {
    const root = host()
    const state = await call(root, 'state')
    const file = JSON.parse(readFileSync(state.candidates.file, 'utf8'))
    assert.match(state.candidates.file, /\.adf\/jira\/sync-debt\/candidates-2026-10-22-1000\.json$/)
    assert.deepEqual([file.version, file.readAt, file.epic], [1, NOW.toISOString(), 'PROJ-1'])
    assert.deepEqual(file.candidates.map((c) => [c.key, c.from]), [['PROJ-20', 'epic'], ['PROJ-21', 'bug']])
    assert.deepEqual(file.candidates[0], { key: 'PROJ-20', type: 'Sub-task', status: 'Opened', initial: true, summary: 'Stale child', description: 'Description of PROJ-20', from: 'epic' })
    assert.deepEqual([state.candidates.children, state.candidates.bugs], [1, 1])
    assert.deepEqual(state.candidates.lines, ['PROJ-20 Sub-task Opened Stale child', 'PROJ-21 Bug In Progress Parse crash'])
  })

  it('mentions keep allowlisted keys next to punctuation and drop device-model tokens', async () => {
    const title = 'Index parse duplicated again, see PROJ-21 (PROJ-7) and ZZ-ABC12-52.'
    const tree = (tracker) => host({ files: { 'debt/snmp/index.md': SNMP.replace('Index parse duplicated again | `a.ts:80` | debt | c2 | |', `${title} | \`a.ts:80\` | debt | c2 | ${tracker} |`) } })
    const joined = await call(tree('PROJ-7'), 'state')
    assert.deepEqual(joined.mentions.entries['snmp-03'], ['PROJ-21'])
    assert.deepEqual(joined.mentions.groups['PROJ-7'], ['PROJ-21'])
    const keyless = await call(tree(''), 'state')
    assert.deepEqual(keyless.mentions.entries['snmp-03'], ['PROJ-21', 'PROJ-7'])
  })

  it('takes the epic from --epic, falls back to config.debtEpic, and refuses two different keys', async () => {
    const jira = fakeJira({ issues: { ...TREE(), 'PROJ-2': issue('PROJ-2', { type: 'Epic' }) } })
    const root = host({ config: { ...CONFIG, debtEpic: undefined } })
    assert.equal((await main(['state', '--epic', 'PROJ-2'], deps(root, jira))).epic, 'PROJ-2')
    assert.equal((await main(['state'], deps(host(), jira))).epic, 'PROJ-1')
    assert.equal((await main(['state', '--epic', 'PROJ-1'], deps(host(), jira))).epic, 'PROJ-1')
    const before = jira.calls.length
    await assert.rejects(() => main(['state', '--epic', 'PROJ-2'], deps(host(), jira)), /PROJ-2.*PROJ-1|PROJ-1.*PROJ-2/)
    assert.equal(jira.calls.length, before, 'nothing is read')
  })

  it('refuses an epic that is not of an epic type or does not exist', async () => {
    const root = host()
    await assert.rejects(() => main(['state', '--epic', 'PROJ-7'], deps(root, fakeJira({ issues: TREE() }))), /PROJ-7.*not an epic|differs/)
    const task = host({ config: { ...CONFIG, debtEpic: 'PROJ-7' } })
    await assert.rejects(() => call(task, 'state'), /PROJ-7 is a Task, not an epic/)
    const gone = host({ config: { ...CONFIG, debtEpic: 'PROJ-99' } })
    await assert.rejects(() => call(gone, 'state'), /PROJ-99 does not exist/)
  })

  it('never reads a group key outside the allowlist, lists it under foreign, and reads no child of another project', async () => {
    const root = host({ files: { 'debt/ui/index.md': UI.replace('| PROJ-9 |', '| OTHER-3 |') } })
    const jira = fakeJira({ issues: { ...TREE(), 'OTHER-3': issue('OTHER-3'), 'OTHER-4': issue('OTHER-4', { parent: 'PROJ-1' }) } })
    const state = await main(['state'], deps(root, jira))
    assert.deepEqual([state.foreign, state.missing, state.groups[1].issue], [['OTHER-3'], [], null])
    assert.equal(jira.calls.some((c) => c.path.endsWith('/OTHER-3')), false)
    assert.ok(jira.calls.filter((c) => c.path === '/rest/api/2/search').every((c) => c.body.jql.includes('project in ("PROJ")')))
  })

  it('refuses without discovered.json and names setup', async () => {
    const root = host()
    rmSync(join(root, '.claude/jira/profile/discovered.json'))
    await assert.rejects(() => call(root, 'state'), /\/adf-jira:setup/)
  })
})

describe('sync-debt.mjs check-groups', () => {
  it('passes a grouping that decides every keyless entry once', async () => {
    const root = host()
    assert.deepEqual(await call(root, 'check-groups', '--file', grouping(root, GROUPING), '--type', 'Task'), { ok: true, errors: [], join: 1, create: 1, wait: 1 })
  })

  it('refuses an unknown or tracked id, an entry decided twice or not at all, a join to no group, and a malformed item', async () => {
    const root = host()
    const out = await call(
      root,
      'check-groups',
      '--type',
      'Task',
      '--file',
      grouping(root, {
        version: 2,
        join: [{ key: 'PROJ-99', entries: ['snmp-03'] }, { key: 'PROJ-7', entries: ['snmp-01'] }],
        create: [{ summary: 'Use `walk` once', entries: ['snmp-03', 'nope-01'] }, { summary: 'x', entries: [] }],
        wait: [{ entry: 'snmp-04', reason: '' }],
        extra: true
      })
    )
    assert.equal(out.ok, false)
    assert.deepEqual(out.errors, [
      'the grouping: unknown field extra; its fields are version, join, create, wait',
      'version is 2, not 1',
      'join[0]: PROJ-99 does not exist in Jira; a join names a group in the tree or a candidate issue',
      'join[1]: snmp-01 is already tracked as PROJ-7; only a keyless entry is decided',
      'create[0]: summary holds a backtick; the summary is a plain paraphrase',
      'create[0]: snmp-03 is already decided in join[0]; decide each entry once',
      'create[0]: no entry nope-01 in the tree',
      'create[1]: entries is not a non-empty list of entry ids',
      'wait[0]: reason is not one line of text',
      'undecided: ui-02; every keyless entry joins a group, forms a new one, or waits with a reason'
    ])
  })
})

describe('sync-debt.mjs check-groups against Jira', () => {
  const SCREEN_FACTS = {
    ...FACTS,
    project: { key: 'PROJ' },
    issueTypes: FACTS.issueTypes.map((t) => (t.name === 'Task' ? { ...t, fields: ['project', 'issuetype', 'summary', 'priority'], priorities: ['Minor', 'Major'] } : t))
  }
  const check = async (value, { type = 'Task', jira = fakeJira({ issues: MORE() }), extra = [] } = {}) => {
    const root = host({ facts: SCREEN_FACTS })
    const argv = ['check-groups', '--file', grouping(root, { version: 1, wait: [{ entry: 'ui-02', reason: 'later' }, { entry: 'snmp-04', reason: 'later' }], ...value }), ...(type ? ['--type', type] : []), ...extra]
    return { out: await main(argv, deps(root, jira)), jira }
  }
  const one = (item) => ({ create: [{ summary: 'A group', entries: ['snmp-04'], priority: 'Minor', ...item }], wait: [{ entry: 'ui-02', reason: 'later' }] })

  it('passes a join to an unclaimed candidate in the initial status', async () => {
    for (const key of ['PROJ-20', 'PROJ-24', 'PROJ-25']) {
      const { out } = await check({ join: [{ key, entries: ['snmp-03'] }] })
      assert.deepEqual([key, out.ok, out.errors], [key, true, []])
    }
  })

  it('refuses a join to an issue in work or closed, naming its status', async () => {
    let { out } = await check({ join: [{ key: 'PROJ-21', entries: ['snmp-03'] }] })
    assert.equal(out.ok, false)
    assert.match(out.errors.join('\n'), /PROJ-21 is In Progress/)
    ;({ out } = await check({ join: [{ key: 'PROJ-9', entries: ['snmp-03'] }] }))
    assert.match(out.errors.join('\n'), /PROJ-9 is Resolved/)
    ;({ out } = await check({ join: [{ key: 'PROJ-22', entries: ['snmp-03'] }] }))
    assert.match(out.errors.join('\n'), /PROJ-22 is Closed/)
  })

  it('refuses a join to an issue that is neither a candidate nor a tree group', async () => {
    const { out } = await check({ join: [{ key: 'PROJ-23', entries: ['snmp-03'] }] })
    assert.equal(out.ok, false)
    assert.match(out.errors.join('\n'), /PROJ-23 is neither a group in the tree nor a candidate/)
  })

  it('never reads a join key outside the allowlist and refuses it', async () => {
    const { out, jira } = await check({ join: [{ key: 'OTHER-5', entries: ['snmp-03'] }] })
    assert.match(out.errors.join('\n'), /OTHER-5 is outside the allowlist/)
    assert.equal(jira.calls.some((c) => c.path.includes('OTHER-5')), false)
  })

  it('requires a priority from the screen\'s list when the type\'s screen takes one', async () => {
    const base = { join: [{ key: 'PROJ-7', entries: ['snmp-03'] }] }
    let { out } = await check({ ...base, ...one({ priority: undefined }) })
    assert.match(out.errors.join('\n'), /create\[0\]: Task takes a priority on its create screen \(Minor, Major\); set one/)
    ;({ out } = await check({ ...base, ...one({ priority: 'Blocker' }) }))
    assert.match(out.errors.join('\n'), /create\[0\]: priority Blocker is not one of Minor, Major for Task/)
    ;({ out } = await check({ ...base, ...one({ priority: 'Major' }) }))
    assert.deepEqual([out.ok, out.errors], [true, []])
  })

  it('refuses a justification of two lines or longer than 255 characters', async () => {
    const base = { join: [{ key: 'PROJ-7', entries: ['snmp-03'] }] }
    let { out } = await check({ ...base, ...one({ justification: 'line one\nline two' }) })
    assert.match(out.errors.join('\n'), /create\[0\]: justification is not one line of text/)
    ;({ out } = await check({ ...base, ...one({ justification: 'x'.repeat(256) }) }))
    assert.match(out.errors.join('\n'), /create\[0\]: justification is longer than 255 characters/)
    ;({ out } = await check({ ...base, ...one({ justification: 'x'.repeat(255) }) }))
    assert.deepEqual([out.ok, out.errors], [true, []])
  })

  it('refuses a relates key outside the allowlist or unknown to Jira', async () => {
    const base = { join: [{ key: 'PROJ-7', entries: ['snmp-03'] }] }
    const { out, jira } = await check({ ...base, ...one({ relates: ['PROJ-1', 'OTHER-5', 'PROJ-98', 'junk'] }) })
    const text = out.errors.join('\n')
    assert.match(text, /create\[0\]: relates OTHER-5 is outside the allowlist/)
    assert.match(text, /create\[0\]: relates PROJ-98 does not exist in Jira/)
    assert.match(text, /create\[0\]: relates "junk" is not an issue key/)
    assert.doesNotMatch(text, /PROJ-1 /)
    assert.equal(out.errors.length, 3)
    assert.equal(jira.calls.some((c) => c.path.includes('OTHER-5')), false)
  })

  it('requires --type when the grouping creates a group', async () => {
    const base = { join: [{ key: 'PROJ-7', entries: ['snmp-03'] }] }
    const { out } = await check({ ...base, ...one({}) }, { type: null })
    assert.equal(out.ok, false)
    assert.match(out.errors.join('\n'), /a new group needs --type/)
    const none = await check({ ...base, wait: [{ entry: 'ui-02', reason: 'x' }, { entry: 'snmp-04', reason: 'x' }] }, { type: null })
    assert.equal(none.out.ok, true)
  })

  it('refuses without discovered.json', async () => {
    const root = host()
    rmSync(join(root, '.claude/jira/profile/discovered.json'))
    await assert.rejects(() => call(root, 'check-groups', '--file', grouping(root, GROUPING), '--type', 'Task'), /\/adf-jira:setup/)
  })
})

describe('sync-debt.mjs plan', () => {
  it('builds a create row per new group and an edit row per group in the initial status', async () => {
    const root = host()
    const out = await open(root, 'plan', '--file', grouping(root, GROUPING), '--type', 'Sub-task', '--attach', 'parent', '--assignee', 'none')
    assert.deepEqual([out.ok, out.rows, out.waiting], [true, { create: 1, edit: 2, link: 0 }, [{ entry: 'ui-02', reason: GROUPING.wait[0].reason }]])
    assert.ok(out.plans.create.startsWith(join(root, '.adf', 'jira', 'sync-debt', 'plan-create-')))
    assert.ok(out.plans.edit.startsWith(join(root, '.adf', 'jira', 'sync-debt', 'plan-edit-')))
    assert.equal(out.plans.link, null)
    assert.deepEqual(out.preview, [
      'create Sub-task under PROJ-1: "Session pool leaks connections" — snmp-04',
      'PROJ-7: snmp-03 join; its block is rendered again from 3 entries, sent only while it is Opened, else the joining entries wait',
      'PROJ-9: its block is rendered again from 1 entries, sent only if it differs, while it is Opened',
      'ui-02 waits: the sort may be the grid library; ask its owner first'
    ])

    const create = loadPlan(out.plans.create)
    assert.deepEqual([create.operation, create.purpose, create.allowlist, create.discoveredAt], ['create', 'sync-debt', ['PROJ'], FACTS.discoveredAt])
    const [row] = create.rows
    assert.deepEqual([row.key, row.project, row.summary, row.entries, row.state], ['(new)', 'PROJ', 'Session pool leaks connections', ['snmp-04'], 'pending'])
    assert.equal(row.steps.length, 1, 'no relates and no mentions: no link step')
    const fields = row.steps[0].create.fields
    assert.deepEqual([fields.project, fields.issuetype, fields.parent, fields.reporter], [{ key: 'PROJ' }, { name: 'Sub-task' }, { key: 'PROJ-1' }, { name: '<JIRA_ASSIGNEE>' }])
    assert.equal(fields.description, `${BLOCK_START}\n* snmp-04: Session pool leaks\n** Anchors: pool.ts:3\n** Class: defect${FOOTER}`)
    assert.equal(Object.hasOwn(fields, 'assignee'), false)
    assert.equal(Object.hasOwn(fields, 'priority'), false, 'the grouping gives no priority')

    const edit = loadPlan(out.plans.edit)
    assert.deepEqual([edit.operation, edit.allowlist], ['edit', ['PROJ']])
    const [joined, refreshed] = edit.rows
    assert.deepEqual([joined.key, joined.from, joined.entries, joined.joins], ['PROJ-7', 'Opened', ['snmp-01', 'snmp-02', 'snmp-03'], ['snmp-03']])
    assert.deepEqual([refreshed.key, refreshed.from, refreshed.entries, refreshed.joins], ['PROJ-9', 'Opened', ['ui-01'], []])
    const text = joined.steps[0].descriptionBlock.text
    assert.match(text, /\* snmp-01: Trailing index extracted in three places\n\*\* Anchors: a\.ts:12, b\.ts:40\n/)
    assert.match(text, /\* snmp-03: Index parse duplicated again\n/)
  })

  it('attaches by Epic Link, and refuses a missing type, model, epic, initial status or a field a mirror does not fill', async () => {
    const root = host()
    const file = grouping(root, GROUPING)
    const linked = loadPlan((await call(root, 'plan', '--file', file, '--type', 'Task', '--attach', 'epic-link', '--assignee', 'none')).plans.create).rows[0].steps[0].create.fields
    assert.deepEqual([linked.customfield_10100, linked.parent, linked.reporter], ['PROJ-1', undefined, undefined])
    await assert.rejects(() => call(root, 'plan', '--file', file), /a new group needs --type/)
    await assert.rejects(() => call(root, 'plan', '--file', file, '--type', 'Task'), /a new group needs --attach parent or epic-link/)
    await assert.rejects(() => call(root, 'plan', '--file', file, '--type', 'Incident', '--attach', 'parent', '--assignee', 'none'), /the issue type "Incident" is not in discovered\.json/)
    await assert.rejects(() => call(root, 'plan', '--file', file, '--type', 'Story', '--attach', 'parent', '--assignee', 'none'), /requires customfield_1, which a debt mirror does not fill/)
    await assert.rejects(() => call(root, 'plan', '--file', file, '--type', 'Task', '--attach', 'parent', '--type', 'Task'), /--type is given twice/)
    const noEpic = host({ config: { ...CONFIG, debtEpic: undefined } })
    await assert.rejects(() => call(noEpic, 'plan', '--file', grouping(noEpic, GROUPING), '--type', 'Task', '--attach', 'parent', '--assignee', 'none'), /no debt epic: pass --epic <KEY>/)
    const viaFlag = host({ config: { ...CONFIG, debtEpic: undefined } })
    const created = await call(viaFlag, 'plan', '--file', grouping(viaFlag, GROUPING), '--type', 'Task', '--attach', 'parent', '--assignee', 'none', '--epic', 'PROJ-1')
    assert.deepEqual(loadPlan(created.plans.create).rows[0].steps[0].create.fields.parent, { key: 'PROJ-1' }, 'the epic comes from --epic')
    await assert.rejects(() => call(root, 'plan', '--file', file, '--type', 'Task', '--attach', 'parent', '--assignee', 'none', '--epic', 'PROJ-2'), /--epic PROJ-2 differs from config\.debtEpic PROJ-1/)
    const noInitial = host({ config: { ...CONFIG, statuses: {} } })
    await assert.rejects(() => call(noInitial, 'plan', '--file', grouping(noInitial, GROUPING), '--type', 'Task', '--attach', 'parent', '--assignee', 'none'), /config\.statuses\.initial names no initial status/)
    await assert.rejects(() => call(root, 'plan', '--file', grouping(root, { version: 1 })), /the grouping is refused: undecided: snmp-03, snmp-04, ui-02/)
  })

  it('renders the host template config.debtTemplate names instead of the plugin\'s', async () => {
    const template = 'Preface.\n<!-- description -->\nDebt of {{root}}:\n{{#entries}}\n# {{title}} ({{class}}, {{block}})\n{{/entries}}\nEnd of the list.\n'
    const root = host({ config: { ...CONFIG, debtTemplate: 'jira/debt.md' }, files: { 'jira/debt.md': template } })
    const edit = loadPlan((await call(root, 'plan', '--file', grouping(root, GROUPING), '--type', 'Task', '--attach', 'parent', '--assignee', 'none')).plans.edit)
    const block = edit.rows[0].steps[0].descriptionBlock
    assert.equal(block.text, 'Debt of debt:\n# Trailing index extracted in three places (debt, snmp)\n# Walk ignores the timeout (defect, snmp)\n# Index parse duplicated again (debt, snmp)\nEnd of the list.')
    assert.deepEqual([block.start, block.end], ['Debt of debt:', '^End of the list\\.$'])
    writeFileSync(join(root, 'jira/debt.md'), '<!-- description -->\n{{title}}\n')
    await assert.rejects(() => call(root, 'plan', '--file', grouping(root, GROUPING), '--type', 'Task', '--attach', 'parent', '--assignee', 'none'), /no \{\{#entries\}\} block/)
  })

  it('refuses a host template without a non-blank head or tail', async () => {
    const value = { version: 1, join: [{ key: 'PROJ-7', entries: ['snmp-03'] }], wait: [{ entry: 'snmp-04', reason: 'later' }, { entry: 'ui-02', reason: 'later' }] }
    const run = (template) => {
      const root = host({ config: { ...CONFIG, debtTemplate: 'jira/debt.md' }, files: { 'jira/debt.md': template } })
      return call(root, 'plan', '--file', grouping(root, value))
    }
    await assert.rejects(() => run('<!-- description -->\n\n{{#entries}}\n* {{id}}\n{{/entries}}\nEnd.\n'), /the debt template has no non-blank line above its entries block/)
    await assert.rejects(() => run('<!-- description -->\nDebt:\n{{#entries}}\n* {{id}}\n{{/entries}}\n\n'), /the debt template has no non-blank line below its entries block/)
  })
})

describe('sync-debt.mjs plan: priority, assignee, the description block and links', () => {
  const JUSTIFICATION = 'Priority: Minor (P3). Reason: a leak under reconnect storms only.'
  // snmp-04's title names PROJ-25, an issue of the allowlist.
  const MENTIONING = { 'debt/snmp/index.md': SNMP.replace('| Session pool leaks |', '| Session pool leaks, see PROJ-25 |') }
  const NEW_GROUP = (item = {}) => ({
    version: 1,
    join: [{ key: 'PROJ-7', entries: ['snmp-03'] }],
    create: [{ summary: 'Session pool leaks connections', entries: ['snmp-04'], priority: 'Minor', ...item }],
    wait: [{ entry: 'ui-02', reason: 'later' }]
  })
  const ONLY_GROUPS = { version: 1, wait: [{ entry: 'snmp-03', reason: 'later' }, { entry: 'snmp-04', reason: 'later' }, { entry: 'ui-02', reason: 'later' }] }

  it('create rows carry priority, assignee and the justification line above the block, and link (new) to relates and mentions', async () => {
    const root = host({ facts: RULE_FACTS, files: MENTIONING })
    const jira = fakeJira({ issues: MORE() })
    const value = NEW_GROUP({ justification: JUSTIFICATION, relates: ['PROJ-25', 'PROJ-23'] })
    const out = await main(['plan', '--file', grouping(root, value), '--type', 'Task', '--attach', 'parent', '--assignee', '<JIRA_PM>'], deps(root, jira))
    assert.equal(out.preview[0], 'create Task under PROJ-1: "Session pool leaks connections" — snmp-04; Relates PROJ-23, PROJ-25')
    const create = loadPlan(out.plans.create)
    assert.deepEqual(create.allowlist, ['PROJ'])
    const [row] = create.rows
    const fields = row.steps[0].create.fields
    assert.deepEqual([fields.priority, fields.assignee], [{ name: 'Minor' }, { name: '<JIRA_PM>' }])
    assert.equal(fields.description, `${JUSTIFICATION}\n\n${BLOCK_START}\n* snmp-04: Session pool leaks, see PROJ-25\n** Anchors: pool.ts:3\n** Class: defect${FOOTER}`)
    assert.deepEqual(row.steps.slice(1), ['PROJ-23', 'PROJ-25'].map((key) => ({ link: { type: 'Relates', inwardIssue: '(new)', outwardIssue: key } })), 'the sorted union of relates and mentions, once each')

    // Applied: the issue is created with the PM as assignee, then linked from both sides.
    const outcome = await applyPlan({ plan: create, client: clientOf(jira), persist: () => {}, values: { pm: 'pm.login' } })
    assert.deepEqual([outcome.applied, outcome.failed], [1, 0])
    const key = create.rows[0].createdKey
    assert.equal(key, 'PROJ-26')
    assert.deepEqual([jira.store[key].fields.assignee, jira.store[key].fields.priority], [{ name: 'pm.login' }, { name: 'Minor' }])
    assert.deepEqual(jira.store[key].fields.issuelinks, ['PROJ-23', 'PROJ-25'].map((k) => ({ type: { name: 'Relates' }, outwardIssue: { key: k } })))
    assert.deepEqual(jira.store['PROJ-23'].fields.issuelinks, [{ type: { name: 'Relates' }, inwardIssue: { key } }])
  })

  it('--assignee none leaves the assignee out; --assignee is required with a create; an unknown value is refused', async () => {
    const root = host({ facts: RULE_FACTS })
    const file = grouping(root, NEW_GROUP())
    const run = (...flags) => main(['plan', '--file', file, '--type', 'Task', '--attach', 'parent', ...flags], deps(root, fakeJira({ issues: MORE() })))
    const fields = loadPlan((await run('--assignee', 'none')).plans.create).rows[0].steps[0].create.fields
    assert.equal(Object.hasOwn(fields, 'assignee'), false)
    assert.ok(fields.description.startsWith(`${BLOCK_START}\n`), 'no justification: the block alone')
    await assert.rejects(() => run(), /a new group needs --assignee <JIRA_PM>, <JIRA_ASSIGNEE>, <JIRA_QA> or none/)
    await assert.rejects(() => run('--assignee', 'dev.login'), /--assignee dev\.login is not one of <JIRA_PM>, <JIRA_ASSIGNEE>, <JIRA_QA>, none/)
    for (const name of ['<JIRA_ASSIGNEE>', '<JIRA_QA>']) {
      assert.deepEqual(loadPlan((await run('--assignee', name)).plans.create).rows[0].steps[0].create.fields.assignee, { name })
    }
    const joinOnly = grouping(root, ONLY_GROUPS)
    const out = await main(['plan', '--file', joinOnly], deps(root, fakeJira({ issues: MORE() })))
    assert.deepEqual([out.ok, out.plans.create], [true, null], 'no new group: no --assignee needed')
  })

  it('--relates names a link type the profile lacks: refused', async () => {
    const run = (facts, ...flags) => {
      const root = host({ facts, files: MENTIONING })
      return main(['plan', '--file', grouping(root, NEW_GROUP()), '--type', 'Task', '--attach', 'parent', '--assignee', 'none', ...flags], deps(root, fakeJira({ issues: MORE() })))
    }
    await assert.rejects(() => run(RULE_FACTS, '--relates', 'Related'), /--relates Related names no link type in discovered\.json \(Relates\)/)
    await assert.rejects(() => run({ ...RULE_FACTS, linkTypes: [] }), /--relates Relates names no link type in discovered\.json \(none\)/)
    const custom = await run({ ...RULE_FACTS, linkTypes: [RELATES, { id: '1', name: 'Related', inward: 'is related to', outward: 'relates to' }] }, '--relates', 'Related')
    assert.deepEqual(loadPlan(custom.plans.create).rows[0].steps[1], { link: { type: 'Related', inwardIssue: '(new)', outwardIssue: 'PROJ-25' } })
    const root = host({ facts: { ...RULE_FACTS, linkTypes: [] } })
    const quiet = await main(['plan', '--file', grouping(root, NEW_GROUP()), '--type', 'Task', '--attach', 'parent', '--assignee', 'none', '--relates', 'Related'], deps(root, fakeJira({ issues: MORE() })))
    assert.equal(quiet.ok, true, 'no link step is built: --relates is not checked')
  })

  it('edit rows carry one descriptionBlock step and no body guard; a group in work or closed gets no row and a preview line', async () => {
    const root = host()
    const file = grouping(root, { version: 1, join: [{ key: 'PROJ-7', entries: ['snmp-03'] }], wait: [{ entry: 'snmp-04', reason: 'later' }, { entry: 'ui-02', reason: 'later' }] })
    const out = await call(root, 'plan', '--file', file)
    assert.equal(out.plans.create, null)
    const edit = loadPlan(out.plans.edit)
    assert.deepEqual(edit.rows.map((r) => r.key), ['PROJ-7'])
    const [row] = edit.rows
    assert.deepEqual([row.from, row.entries, row.joins, Object.hasOwn(row, 'body'), row.steps.length], ['Opened', ['snmp-01', 'snmp-02', 'snmp-03'], ['snmp-03'], false, 1])
    assert.deepEqual(row.steps[0], {
      descriptionBlock: {
        start: BLOCK_START,
        end: BLOCK_END,
        whole: PREVIOUS_SHAPE,
        text: `${BLOCK_START}\n* snmp-01: Trailing index extracted in three places\n** Anchors: a.ts:12, b.ts:40\n** Class: debt\n* snmp-02: Walk ignores the timeout\n** Anchors: walk.ts:5\n** Class: defect\n* snmp-03: Index parse duplicated again\n** Anchors: a.ts:80\n** Class: debt${FOOTER}`
      }
    })
    assert.ok(out.preview.includes('PROJ-9: closed (Resolved); not edited'), out.preview.join('\n'))

    const busy = await main(['plan', '--file', file], deps(root, fakeJira({ issues: { ...TREE(), 'PROJ-9': issue('PROJ-9', { status: 'In Progress' }) } })))
    assert.deepEqual(loadPlan(busy.plans.edit).rows.map((r) => r.key), ['PROJ-7'])
    assert.ok(busy.preview.includes('PROJ-9: in work (In Progress); not edited'), busy.preview.join('\n'))

    const gone = host({ files: { 'debt/ui/index.md': UI.replace('| PROJ-9 |', '| PROJ-404 |') } })
    const missing = await call(gone, 'plan', '--file', grouping(gone, { version: 1, join: [{ key: 'PROJ-7', entries: ['snmp-03'] }], wait: [{ entry: 'snmp-04', reason: 'later' }, { entry: 'ui-02', reason: 'later' }] }))
    assert.ok(missing.preview.includes('PROJ-404: missing in Jira; not edited'), missing.preview.join('\n'))
  })

  it('a joined candidate gets an edit row whose block lists only the joining entries', async () => {
    const root = host()
    const out = await call(root, 'plan', '--file', grouping(root, { version: 1, join: [{ key: 'PROJ-20', entries: ['snmp-03'] }], wait: [{ entry: 'snmp-04', reason: 'later' }, { entry: 'ui-02', reason: 'later' }] }))
    const edit = loadPlan(out.plans.edit)
    assert.deepEqual(edit.rows.map((r) => r.key), ['PROJ-7', 'PROJ-20'])
    const row = edit.rows[1]
    assert.deepEqual([row.from, row.entries, row.joins], ['Opened', ['snmp-03'], ['snmp-03']])
    assert.equal(row.steps[0].descriptionBlock.text, `${BLOCK_START}\n* snmp-03: Index parse duplicated again\n** Anchors: a.ts:80\n** Class: debt${FOOTER}`)
    assert.ok(out.preview.includes('PROJ-20: snmp-03 join the candidate (Opened); the block of 1 entries goes below its description, sent only while it is Opened, else the joining entries wait'), out.preview.join('\n'))

    // Applied: the person's description of the candidate stays, the block follows it, and the key is tracked.
    const jira = fakeJira({ issues: TREE() })
    await applyPlan({ plan: edit, client: clientOf(jira), persist: (p) => writeFileSync(out.plans.edit, JSON.stringify(p)) })
    assert.equal(jira.store['PROJ-20'].fields.description, `Description of PROJ-20\n\n${row.steps[0].descriptionBlock.text}`)
    const tracked = await call(root, 'track', '--plan', out.plans.edit)
    assert.deepEqual(tracked.tracked, [{ id: 'snmp-03', key: 'PROJ-20', changed: true }])
  })

  it('a link plan has one row per open group with mentions, none for a closed group', async () => {
    const files = {
      'debt/snmp/index.md': SNMP.replace('| Walk ignores the timeout |', '| Walk ignores the timeout, as PROJ-25 and PROJ-21 do |'),
      'debt/ui/index.md': UI.replace('| Form labels drift |', '| Form labels drift since PROJ-23 |')
    }
    const root = host({ facts: RULE_FACTS, files })
    const file = grouping(root, ONLY_GROUPS)
    const jira = fakeJira({ issues: MORE() })
    const out = await main(['plan', '--file', file], deps(root, jira))
    assert.deepEqual(out.rows, { create: 0, edit: 1, link: 1 })
    assert.ok(out.plans.link.startsWith(join(root, '.adf', 'jira', 'sync-debt', 'plan-link-')))
    const link = loadPlan(out.plans.link)
    assert.deepEqual([link.operation, link.purpose, link.allowlist, link.discoveredAt], ['link', 'sync-debt', ['PROJ'], FACTS.discoveredAt])
    assert.deepEqual(link.rows.map((r) => [r.key, r.state, r.steps]), [['PROJ-7', 'pending', ['PROJ-21', 'PROJ-25'].map((k) => ({ link: { type: 'Relates', inwardIssue: 'PROJ-7', outwardIssue: k } }))]])
    assert.ok(out.preview.includes('PROJ-7: Relates PROJ-21, PROJ-25'), out.preview.join('\n'))

    await applyPlan({ plan: link, client: clientOf(jira), persist: () => {} })
    assert.deepEqual(jira.store['PROJ-7'].fields.issuelinks, ['PROJ-21', 'PROJ-25'].map((k) => ({ type: { name: 'Relates' }, outwardIssue: { key: k } })))
    assert.deepEqual(jira.store['PROJ-21'].fields.issuelinks, [{ type: { name: 'Relates' }, inwardIssue: { key: 'PROJ-7' } }])

    const busy = await main(['plan', '--file', file], deps(root, fakeJira({ issues: { ...MORE(), 'PROJ-9': issue('PROJ-9', { status: 'In Progress' }) } })))
    assert.deepEqual(loadPlan(busy.plans.link).rows.map((r) => [r.key, r.steps.map((s) => s.link.outwardIssue)]), [['PROJ-7', ['PROJ-21', 'PROJ-25']], ['PROJ-9', ['PROJ-23']]], 'an issue in work is linked too')
  })

  it('a mention of a key Jira does not know builds no link step and gets one preview line', async () => {
    const files = {
      'debt/snmp/index.md': SNMP.replace('| Session pool leaks |', '| Session pool leaks, see PROJ-25 and PROJ-98 |').replace('| Trailing index extracted in three places |', '| Trailing index extracted in three places, see PROJ-97 |')
    }
    const root = host({ facts: RULE_FACTS, files })
    const jira = fakeJira({ issues: MORE() })
    const out = await main(['plan', '--file', grouping(root, NEW_GROUP()), '--type', 'Task', '--attach', 'parent', '--assignee', 'none'], deps(root, jira))
    assert.deepEqual(loadPlan(out.plans.create).rows[0].steps.slice(1), [{ link: { type: 'Relates', inwardIssue: '(new)', outwardIssue: 'PROJ-25' } }])
    assert.equal(out.plans.link, null, 'PROJ-7 mentions only an unknown key: no link row')
    assert.ok(out.preview.includes('create Task under PROJ-1: "Session pool leaks connections" — snmp-04; Relates PROJ-25'), out.preview.join('\n'))
    assert.deepEqual(out.preview.filter((l) => l.includes('does not exist in Jira')), ['snmp-01: PROJ-97 does not exist in Jira; no link', 'snmp-04: PROJ-98 does not exist in Jira; no link'])
    for (const key of ['PROJ-25', 'PROJ-97', 'PROJ-98']) assert.equal(jira.calls.filter((c) => c.path === `/rest/api/2/issue/${key}`).length, 1, `${key} is read once`)
  })

  it('an applied edit plan keeps a hand-written description above the block and the justification line', async () => {
    const root = host()
    const out = await call(root, 'plan', '--file', grouping(root, { version: 1, join: [{ key: 'PROJ-7', entries: ['snmp-03'] }], wait: [{ entry: 'snmp-04', reason: 'later' }, { entry: 'ui-02', reason: 'later' }] }))
    const edit = loadPlan(out.plans.edit)
    const old = `${BLOCK_START}\n* snmp-01: Trailing index extracted in three places\n** Anchors: a.ts:12, b.ts:40\n** Class: debt\n* snmp-02: Walk ignores the timeout\n** Anchors: walk.ts:5\n** Class: defect${FOOTER}`
    const above = 'Notes by a person\n\nPriority: Minor (P3). Reason: x\n\n'
    const below = '\n\nh3. Test stand\n* the lab switch'
    const jira = fakeJira({ issues: { 'PROJ-7': issue('PROJ-7', { fields: { description: `${above}${old}${below}` } }) } })
    const outcome = await applyPlan({ plan: edit, client: clientOf(jira), persist: () => {} })
    assert.deepEqual([outcome.applied, outcome.skippedDrift], [1, 0])
    assert.equal(jira.store['PROJ-7'].fields.description, `${above}${edit.rows[0].steps[0].descriptionBlock.text}${below}`)
    assert.match(jira.store['PROJ-7'].fields.description, /\* snmp-03: Index parse duplicated again/)
  })
})

describe('sync-debt.mjs track', () => {
  it('writes the key of each applied row into its entries; a drifted group leaves its joining entries waiting', async () => {
    const root = host()
    const out = await open(root, 'plan', '--file', grouping(root, GROUPING), '--type', 'Task', '--attach', 'parent', '--assignee', 'none')
    // The create applied: Jira returned PROJ-12. The edit plan runs against a fake Jira: PROJ-7
    // moved on, PROJ-9 already carries its block.
    const create = loadPlan(out.plans.create)
    Object.assign(create.rows[0], { state: 'done', createdKey: 'PROJ-12' })
    writeFileSync(out.plans.create, JSON.stringify(create))
    const edit = loadPlan(out.plans.edit)
    const jira = fakeJira({
      issues: {
        'PROJ-7': issue('PROJ-7', { status: 'In Progress' }),
        'PROJ-9': issue('PROJ-9', { fields: { description: edit.rows[1].steps[0].descriptionBlock.text.replace(/\n/g, '\r\n') } })
      }
    })
    const client = new JiraClient({ url: 'https://jira.example.com', pat: 'token-value' }, jira.fetch)
    const outcome = await applyPlan({ plan: edit, client, persist: (p) => writeFileSync(out.plans.edit, JSON.stringify(p)) })
    assert.deepEqual([outcome.applied, outcome.skippedDrift, outcome.unchanged], [0, 1, 1])
    assert.deepEqual(jira.writes(), [], 'nothing was written to Jira')

    const tracked = await call(root, 'track', '--plan', out.plans.create, '--plan', out.plans.edit)
    assert.equal(tracked.ok, true)
    assert.deepEqual(tracked.tracked, [{ id: 'snmp-04', key: 'PROJ-12', changed: true }])
    assert.deepEqual(tracked.waiting, [{ id: 'snmp-03', key: 'PROJ-7', reason: 'Expected status "Opened" but found "In Progress"; left untouched.' }])
    assert.deepEqual([tracked.created, tracked.updated, tracked.unchanged, tracked.notApplied, tracked.errors], [['PROJ-12'], [], ['PROJ-9'], [], []])
    assert.deepEqual(tracked.check, { ok: true, errors: [] })
    const snmp = readFileSync(join(root, 'debt/snmp/index.md'), 'utf8')
    assert.match(snmp, /\| `snmp-04` \| Session pool leaks \| `pool\.ts:3` \| defect \| c2 \| PROJ-12 \|/)
    assert.match(snmp, /\| `snmp-03` \| Index parse duplicated again \| `a\.ts:80` \| debt \| c2 \| \|/)
    assert.deepEqual((await call(root, 'track', '--plan', out.plans.create)).tracked, [{ id: 'snmp-04', key: 'PROJ-12', changed: false }], 'a rerun changes nothing')
  })

  it('rewrites a description of the previous one-entry template as the group list, so its joining entry is tracked', async () => {
    const root = host()
    const out = await open(root, 'plan', '--file', grouping(root, GROUPING), '--type', 'Task', '--attach', 'parent', '--assignee', 'none')
    const edit = loadPlan(out.plans.edit)
    // PROJ-7 was filed by the previous sync-debt, one issue per entry; a person extended PROJ-9's.
    const previous = 'Trailing index extracted in three places\n\nAnchors: `a.ts:12`, `b.ts:40`\nClass: debt\n\nMirrored from the technical debt tree: debt/snmp/index.md — the row carrying this issue key.'
    const extended = `${previous}\n\nh3. Acceptance\n* the index is parsed once`
    const jira = fakeJira({
      issues: {
        'PROJ-7': issue('PROJ-7', { fields: { description: previous.replace(/\n/g, '\r\n') } }),
        'PROJ-9': issue('PROJ-9', { fields: { description: extended } })
      }
    })
    const outcome = await applyPlan({ plan: edit, client: clientOf(jira), persist: (p) => writeFileSync(out.plans.edit, JSON.stringify(p)) })
    assert.deepEqual([outcome.applied, outcome.skippedDrift, outcome.unchanged], [2, 0, 0])
    assert.equal(jira.store['PROJ-7'].fields.description, edit.rows[0].steps[0].descriptionBlock.text)
    assert.match(jira.store['PROJ-7'].fields.description, /^h3\. Technical debt\n\* snmp-01: .*\n[\s\S]*\* snmp-03: Index parse duplicated again\n/)
    assert.equal(jira.store['PROJ-9'].fields.description, `${extended}\n\n${edit.rows[1].steps[0].descriptionBlock.text}`, 'a description a person extended keeps its text; the block follows it')

    const tracked = await call(root, 'track', '--plan', out.plans.edit)
    assert.deepEqual([tracked.tracked, tracked.waiting, tracked.updated], [[{ id: 'snmp-03', key: 'PROJ-7', changed: true }], [], ['PROJ-7', 'PROJ-9']])
  })

  it('tracks the entries of a create row whose issue was created but whose later step failed', async () => {
    const root = host()
    const out = await open(root, 'plan', '--file', grouping(root, GROUPING), '--type', 'Task', '--attach', 'parent', '--assignee', 'none')
    const create = loadPlan(out.plans.create)
    Object.assign(create.rows[0], { state: 'failed', createdKey: 'PROJ-12', error: 'Jira responded 404: Issue Does Not Exist' })
    writeFileSync(out.plans.create, JSON.stringify(create))
    const tracked = await call(root, 'track', '--plan', out.plans.create)
    assert.equal(tracked.ok, true)
    assert.deepEqual(tracked.tracked, [{ id: 'snmp-04', key: 'PROJ-12', changed: true }])
    assert.deepEqual(tracked.createdUnfinished, [{ key: 'PROJ-12', entries: ['snmp-04'], reason: 'Jira responded 404: Issue Does Not Exist' }])
    assert.deepEqual([tracked.created, tracked.notApplied], [[], []])
    assert.match(readFileSync(join(root, 'debt/snmp/index.md'), 'utf8'), /\| `snmp-04` \| Session pool leaks \| `pool\.ts:3` \| defect \| c2 \| PROJ-12 \|/)
  })

  it('track reports the rows of a link plan and writes nothing for them', async () => {
    const files = {
      'debt/snmp/index.md': SNMP.replace('| Walk ignores the timeout |', '| Walk ignores the timeout, as PROJ-21 does |'),
      'debt/ui/index.md': UI.replace('| Form labels drift |', '| Form labels drift since PROJ-23 |')
    }
    const root = host({ facts: RULE_FACTS, files })
    const busy = { ...MORE(), 'PROJ-9': issue('PROJ-9', { status: 'In Progress' }) }
    const out = await main(['plan', '--file', grouping(root, { version: 1, wait: [{ entry: 'snmp-03', reason: 'later' }, { entry: 'snmp-04', reason: 'later' }, { entry: 'ui-02', reason: 'later' }] })], deps(root, fakeJira({ issues: busy })))
    const link = loadPlan(out.plans.link)
    assert.deepEqual(link.rows.map((r) => r.key), ['PROJ-7', 'PROJ-9'])
    Object.assign(link.rows[0], { state: 'done' })
    Object.assign(link.rows[1], { state: 'failed', error: 'Jira refused the link' })
    writeFileSync(out.plans.link, JSON.stringify(link))
    const tracked = await call(root, 'track', '--plan', out.plans.link)
    assert.equal(tracked.ok, true)
    assert.deepEqual([tracked.tracked, tracked.linked, tracked.waiting, tracked.created, tracked.updated], [[], ['PROJ-7'], [], [], []])
    assert.deepEqual(tracked.notApplied, [{ key: 'PROJ-9', entries: [], reason: 'Jira refused the link' }])
    assert.equal(readFileSync(join(root, 'debt/snmp/index.md'), 'utf8'), files['debt/snmp/index.md'])
    assert.equal(readFileSync(join(root, 'debt/ui/index.md'), 'utf8'), files['debt/ui/index.md'])
  })

  it('writes nothing for a row not applied, and refuses a plan of another skill', async () => {
    const root = host()
    const out = await open(root, 'plan', '--file', grouping(root, GROUPING), '--type', 'Task', '--attach', 'parent', '--assignee', 'none')
    const create = loadPlan(out.plans.create)
    Object.assign(create.rows[0], { state: 'failed', error: 'Jira refused the create' })
    writeFileSync(out.plans.create, JSON.stringify(create))
    const tracked = await call(root, 'track', '--plan', out.plans.create, '--plan', out.plans.edit)
    assert.deepEqual(tracked.tracked, [])
    assert.deepEqual(tracked.notApplied, [
      { key: '(new)', entries: ['snmp-04'], reason: 'Jira refused the create' },
      { key: 'PROJ-7', entries: ['snmp-03'], reason: 'not applied' },
      { key: 'PROJ-9', entries: [], reason: 'not applied' }
    ])
    assert.equal(readFileSync(join(root, 'debt/snmp/index.md'), 'utf8'), SNMP)
    writeFileSync(out.plans.create, JSON.stringify({ ...create, purpose: 'bulk' }))
    await assert.rejects(() => call(root, 'track', '--plan', out.plans.create), /a plan of bulk, not of sync-debt/)
  })
})

describe('lib/debt-description.mjs parseDebtTemplate', () => {
  it('refuses a template without one entries block, a per-entry value outside it, and a block inside it', () => {
    const t = (body) => () => parseDebtTemplate(`<!-- description -->\n${body}\n`, 'host.md')
    assert.throws(t('{{root}}'), /host\.md: no \{\{#entries\}\} block/)
    assert.throws(t('{{#entries}}\n{{id}}\n{{/entries}}\n{{#entries}}\n{{id}}\n{{/entries}}'), /a second \{\{#entries\}\} block/)
    assert.throws(t('{{title}}\n{{#entries}}\n{{id}}\n{{/entries}}'), /\{\{title\}\} stands outside the entries block; only \{\{root\}\} may/)
    assert.throws(t('{{#entries}}\n{{#title}}\n{{id}}\n{{/title}}\n{{/entries}}'), /a block inside the entries block/)
    assert.throws(t('{{#entries}}\n\n{{/entries}}'), /the entries block is empty/)
    assert.throws(t('{{#entries}}\n{{owner}}\n{{/entries}}'), /unknown placeholder \{\{owner\}\}/)
    assert.deepEqual(parseDebtTemplate('<!-- description -->\nIn {{root}}:\n{{#entries}}\n- {{id}}\n{{/entries}}\n', 'host.md'), { head: ['In {{root}}:'], entry: ['- {{id}}'], tail: [''] })
  })
})

describe('lib/debt-description.mjs blockMarkers', () => {
  const ENTRIES = [
    { id: 'snmp-01', title: 'Trailing index extracted in three places', anchors: ['a.ts:12', 'b.ts:40'], class: 'debt', block: 'snmp' },
    { id: 'snmp-02', title: 'Walk ignores the timeout', anchors: ['walk.ts:5'], class: 'defect', block: 'snmp' }
  ]

  it('the rendered block of the plugin template satisfies its own markers', () => {
    const template = loadDebtTemplate({ root: PLUGIN, pluginRoot: PLUGIN })
    for (const root of ['debt', 'docs/debt{v2}']) {
      const markers = blockMarkers(template, { root })
      const text = renderDebtDescription(template, { root, entries: ENTRIES })
      const lines = text.split('\n')
      assert.equal(markers.start, lines[0], 'start equals the first line')
      const end = new RegExp(markers.end)
      assert.deepEqual(lines.flatMap((l, i) => (end.test(l.trim()) ? [i] : [])), [lines.length - 1], 'end matches the last line, and no line before it')
      assert.equal(markers.whole, PREVIOUS_SHAPE)
      assert.deepEqual(mergeBlock(`Notes\n\n${text}\n\nMore`, { ...markers, text: 'NEW' }), { description: 'Notes\n\nNEW\n\nMore' })
    }
    assert.deepEqual([blockMarkers(template, { root: 'debt' }).start, blockMarkers(template, { root: 'debt' }).end], [BLOCK_START, BLOCK_END])
  })

  it('fills {{root}} in start and end, and matches a description of the previous one-entry template whole', () => {
    const template = parseDebtTemplate('<!-- description -->\n\n  Debt of {{root}}:\n{{#entries}}\n- {{id}}\n{{/entries}}\nSee {{root}} (all of it).\n\n', 'host.md')
    assert.deepEqual(blockMarkers(template, { root: 'a.b' }), { start: 'Debt of a.b:', end: '^See a\\.b \\(all of it\\)\\.$', whole: PREVIOUS_SHAPE })
    const previous = 'Walk ignores the timeout\n\nAnchors: `walk.ts:5`\nClass: defect\n\nMirrored from the technical debt tree: debt/snmp/index.md — the row carrying this issue key.'
    assert.ok(new RegExp(PREVIOUS_SHAPE).test(bodyLines(previous.replace(/\n/g, '\r\n'))))
    assert.equal(new RegExp(PREVIOUS_SHAPE).test(bodyLines(`${previous}\n\nh3. Test stand\n* the lab switch`)), false, 'unless a person extended it')
  })

  it('refuses a template whose head or tail has no non-blank line', () => {
    const t = (body) => parseDebtTemplate(`<!-- description -->\n${body}\n`, 'host.md')
    assert.throws(() => blockMarkers(t('{{#entries}}\n- {{id}}\n{{/entries}}\nEnd.'), { root: 'debt' }), /no non-blank line above its entries block/)
    assert.throws(() => blockMarkers(t('Debt:\n{{#entries}}\n- {{id}}\n{{/entries}}\n   '), { root: 'debt' }), /no non-blank line below its entries block/)
  })

  it('refuses a template whose last line another template line can render as, so the block never closes early', () => {
    const t = (body) => parseDebtTemplate(`<!-- description -->\n${body}\n`, 'host.md')
    // A separator that ends each entry and the tail: the block would close after the first entry.
    const separator = t('h3. Debt\n{{#entries}}\n* {{id}}: {{title}}\n----\n{{/entries}}\n----')
    assert.throws(() => blockMarkers(separator, { root: 'debt' }), /the debt template's last line below the entries block \("----"\) is not unique: the line "----" can render as it/)
    assert.throws(() => blockMarkers(t('End of {{root}}.\n{{#entries}}\n- {{id}}\n{{/entries}}\nEnd of {{root}}.'), { root: 'debt' }), /\("End of debt\."\) is not unique: the line "End of \{\{root\}\}\." can render as it/)
    assert.throws(() => blockMarkers(t('Debt:\n{{#entries}}\n- {{id}}\n{{/entries}}\nEnd.\nEnd.'), { root: 'debt' }), /\("End\."\) is not unique/)
    assert.throws(() => blockMarkers(t('Debt:\n{{#entries}}\n{{title}}\n{{/entries}}\nEnd.'), { root: 'debt' }), /the line "\{\{title\}\}" can render as it/, 'an entry line a title fills')
    assert.throws(() => blockMarkers(t('Debt:\n{{#entries}}\nEnd {{id}}\n{{/entries}}\nEnd .'), { root: 'debt' }), /the line "End \{\{id\}\}" can render as it/, 'an entry line with an empty value')
    assert.deepEqual(blockMarkers(t('Debt:\n{{#entries}}\n- {{id}}: {{title}}\n----\n{{/entries}}\nEnd of the list.'), { root: 'debt' }).end, '^End of the list\\.$', 'a separator is fine when the last line is unique')

    // Through plan: the refusal names the reason, nothing is written.
    const root = host({ config: { ...CONFIG, debtTemplate: 'jira/debt.md' }, files: { 'jira/debt.md': '<!-- description -->\nh3. Debt\n{{#entries}}\n* {{id}}: {{title}}\n----\n{{/entries}}\n----\n' } })
    const value = { version: 1, join: [{ key: 'PROJ-7', entries: ['snmp-03'] }], wait: [{ entry: 'snmp-04', reason: 'later' }, { entry: 'ui-02', reason: 'later' }] }
    return assert.rejects(() => call(root, 'plan', '--file', grouping(root, value)), /is not unique/)
  })
})

describe('lib/debt-jira.mjs', () => {
  it('readIssue returns null for a 404 and rethrows any other failure; mentionsOf leaves out a non-allowlisted project', async () => {
    const jira = fakeJira({ issues: TREE() })
    const client = new JiraClient({ url: 'https://jira.example.com', pat: 'token-value' }, jira.fetch)
    assert.equal((await readIssue(client, 'PROJ-7', ['summary'])).key, 'PROJ-7')
    assert.equal(await readIssue(client, 'PROJ-404', ['summary']), null)
    await assert.rejects(() => readIssue(new JiraClient({ url: 'https://jira.example.com', pat: 'wrong' }, jira.fetch), 'PROJ-7', ['summary']), /401/)
    const state = { groups: [], keyless: [{ id: 'a-01', title: 'See OTHER-5 and PROJ-5' }] }
    assert.deepEqual(mentionsOf(state, ['PROJ']).entries, { 'a-01': ['PROJ-5'] })
  })
})
