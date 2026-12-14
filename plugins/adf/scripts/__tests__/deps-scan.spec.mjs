// Covers scan.mjs and enrich.mjs through the deps.mjs scan command.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run } from '../deps.mjs'
import { EPSS_URL, KEV_URL } from '../lib/deps/enrich.mjs'

const fixture = (name) => readFileSync(join(import.meta.dirname, 'fixtures', 'deps', name), 'utf8')
const TODAY = '2026-12-14'
const GHSA = 'GHSA-xvch-5gv4-984h'

function project({ lock = 'package-lock.json', deps } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'adf-scan-')))
  writeFileSync(join(root, lock), '{}\n')
  if (deps) {
    mkdirSync(join(root, 'adf'), { recursive: true })
    writeFileSync(join(root, 'adf', 'settings.json'), `${JSON.stringify({ deps })}\n`)
  }
  return root
}
const runner = ({ osv = fixture('osv-npm.json'), status = 1, other = {} } = {}) => (command) => {
  if (command.startsWith('osv-scanner')) return { status, stdout: osv, stderr: '' }
  if (command in other) return { status: 0, stdout: other[command], stderr: '' }
  return { status: 0, stdout: '', stderr: '' }
}
const feeds = ({ kev = true } = {}) => async (url) => {
  if (url === KEV_URL) {
    if (!kev) throw new Error('offline')
    return { ok: true, json: async () => JSON.parse(fixture('kev.json')) }
  }
  if (url === `${EPSS_URL}CVE-2021-44906`) return { ok: true, json: async () => JSON.parse(fixture('epss.json')) }
  throw new Error(`unexpected ${url}`)
}
const scan = (root, opts = {}) => run(['scan', '--change', 'add-x', '--round', '1', '--root', root], { today: TODAY, delayMs: 0, fetcher: feeds(), runner: runner(), ...opts })
const by = (out, name) => out.findings.find((f) => f.package === name)

describe('deps.mjs scan', () => {
  it('scan classifies KEV, malicious, runtime and dev', async () => {
    const root = project()
    const out = await scan(root)
    assert.equal(out.ok, true)
    assert.equal(out.enrichment.kev, 'ok')
    const m = by(out, 'minimist')
    assert.deepEqual([m.class, m.gate, m.priority, m.epss, m.devGroup], ['kev', true, 0, 0.5, false])
    assert.deepEqual(m.affected, [{ id: GHSA, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.2.6' }] }] }])
    assert.deepEqual([by(out, 'pkg-a').class, by(out, 'pkg-a').gate, by(out, 'pkg-a').cvss], ['malicious', true, null])
    assert.deepEqual([by(out, 'pkg-b').class, by(out, 'pkg-b').gate], ['dev', false])
    assert.deepEqual(out.findings.map((f) => f.package), ['minimist', 'pkg-a', 'pkg-b'])
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'adf/changes/add-x/deps/scan-r1.json'), 'utf8')).findings.length, 3)
    assert.equal(readFileSync(join(root, 'adf/changes/add-x/deps/logs/r1-scan.log'), 'utf8').includes('minimist'), true)
  })

  it('a group keeps each advisory\'s own ranges and drops GIT ranges', async () => {
    const osv = JSON.parse(fixture('osv-npm.json'))
    const pkg = osv.results[0].packages[0]
    const own = (id, events) => ({ id, aliases: [], affected: [{ package: { name: 'minimist', ecosystem: 'npm' }, ranges: events }] })
    pkg.vulnerabilities = [
      own('GHSA-aaaa', [{ type: 'GIT', events: [{ introduced: 'abc123' }] }, { type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '1.2.6' }] }]),
      own('GHSA-bbbb', [{ type: 'SEMVER', events: [{ introduced: '1.0.0' }, { last_affected: '1.9.0' }] }]),
      { id: 'GHSA-cccc', aliases: [], affected: [{ package: { name: 'other', ecosystem: 'npm' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }] }] }] }
    ]
    pkg.groups = [{ ids: ['GHSA-aaaa', 'GHSA-bbbb', 'GHSA-cccc'], max_severity: '5.0' }]
    const out = await scan(project(), { runner: runner({ osv: JSON.stringify(osv) }) })
    assert.deepEqual(by(out, 'minimist').affected, [
      { id: 'GHSA-aaaa', ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '1.2.6' }] }] },
      { id: 'GHSA-bbbb', ranges: [{ type: 'SEMVER', events: [{ introduced: '1.0.0' }, { last_affected: '1.9.0' }] }] },
      { id: 'GHSA-cccc', ranges: [] }
    ])
  })

  it('a finding keeps the summary and details of its advisories, cut at 2000 characters', async () => {
    const osv = JSON.parse(fixture('osv-npm.json'))
    const pkg = osv.results[0].packages[0]
    const own = (id, extra) => ({ id, aliases: [], affected: [], ...extra })
    pkg.vulnerabilities = [own('GHSA-aaaa', { summary: 'Prototype pollution', details: 'x'.repeat(3000) }), own('GHSA-bbbb', { summary: 'Second' })]
    pkg.groups = [{ ids: ['GHSA-aaaa', 'GHSA-bbbb'], max_severity: '5.0' }]
    const out = await scan(project(), { runner: runner({ osv: JSON.stringify(osv) }) })
    const advisory = by(out, 'minimist').advisory
    assert.equal(advisory.length, 2000)
    assert.ok(advisory.startsWith(`Prototype pollution\n\n${'x'.repeat(10)}`))
    pkg.vulnerabilities = [own('GHSA-aaaa', { summary: 'Prototype pollution', details: 'Bad.' }), own('GHSA-bbbb', { summary: 'Second' })]
    const short = await scan(project(), { runner: runner({ osv: JSON.stringify(osv) }) })
    assert.equal(by(short, 'minimist').advisory, 'Prototype pollution\n\nBad.\n\nSecond')
    pkg.vulnerabilities = [own('GHSA-aaaa', {}), own('GHSA-bbbb', {})]
    assert.equal(by(await scan(project(), { runner: runner({ osv: JSON.stringify(osv) }) }), 'minimist').advisory, null)
  })

  it('an empty max_severity in runtime counts as high', async () => {
    const osv = JSON.parse(fixture('osv-npm.json'))
    const pkg = osv.results[0].packages[2]
    delete pkg.dependency_groups
    pkg.groups[0].max_severity = ''
    const out = await scan(project(), { runner: runner({ osv: JSON.stringify(osv) }) })
    assert.deepEqual([by(out, 'pkg-b').cvss, by(out, 'pkg-b').class, by(out, 'pkg-b').gate], [null, 'runtime-high', true])
  })

  it('classes runtime findings by CVSS', async () => {
    const osv = JSON.parse(fixture('osv-npm.json'))
    const pkg = osv.results[0].packages[2]
    delete pkg.dependency_groups
    const classes = []
    for (const score of ['6.9', '3.9']) {
      pkg.groups[0].max_severity = score
      classes.push(by(await scan(project(), { runner: runner({ osv: JSON.stringify(osv) }) }), 'pkg-b').class)
    }
    assert.deepEqual(classes, ['runtime-medium', 'runtime-low'])
  })

  it('an expired accept entry puts the finding back', async () => {
    const accept = (until) => ({ accept: [{ id: GHSA, reason: 'r', until }], packageManager: 'npm' })
    const expired = await scan(project({ deps: accept('2026-01-01') }), { fetcher: feeds({ kev: false }) })
    assert.equal(by(expired, 'minimist').gate, true)
    assert.equal(by(expired, 'minimist').rule, undefined)
    assert.deepEqual(expired.expired, [{ kind: 'accept', key: GHSA, until: '2026-01-01' }])
    const live = await scan(project({ deps: accept('2027-01-01') }))
    assert.equal(by(live, 'minimist').gate, false)
    assert.equal(by(live, 'minimist').rule.kind, 'accept')
    assert.deepEqual(live.expired, [])
  })

  it('an active exclude entry for a package ends its gate', async () => {
    const out = await scan(project({ deps: { exclude: [{ package: 'pkg-a', reason: 'r', until: '2027-01-01' }] } }))
    assert.deepEqual([by(out, 'pkg-a').class, by(out, 'pkg-a').gate, by(out, 'pkg-a').rule.kind], ['malicious', false, 'exclude'])
  })

  it('KEV unreachable twice marks enrichment missing and still scans', async () => {
    let tries = 0
    const base = feeds({ kev: false })
    const out = await scan(project(), { fetcher: (url) => (url === KEV_URL && tries++, base(url)) })
    assert.equal(tries, 2)
    assert.equal(out.ok, true)
    assert.equal(out.enrichment.kev, 'missing')
    assert.equal(out.enrichment.epss, 'ok')
    assert.equal(by(out, 'minimist').class, 'runtime-high')
    assert.equal(by(out, 'minimist').priority, 2)
  })

  it('EPSS unreachable marks enrichment missing', async () => {
    const out = await scan(project(), { fetcher: async (url) => (url === KEV_URL ? feeds()(url) : { ok: false, status: 503 }) })
    assert.deepEqual(out.enrichment, { kev: 'ok', epss: 'missing' })
  })

  it('a clean scan has no findings', async () => {
    const out = await scan(project(), { runner: runner({ osv: fixture('osv-clean.json'), status: 0 }) })
    assert.deepEqual([out.ok, out.findings], [true, []])
  })

  it('osv-scanner exit 129 is a refusal with the log path', async () => {
    const out = await scan(project(), { runner: runner({ osv: 'api down', status: 129 }) })
    assert.equal(out.ok, false)
    assert.match(out.refusal, /exit 129.*adf\/changes\/add-x\/deps\/logs\/r1-scan\.log/)
  })

  it('bundle scope reads node_modules paths from the stats file', async () => {
    const osv = JSON.parse(fixture('osv-npm.json'))
    for (const pkg of osv.results[0].packages) delete pkg.dependency_groups
    const root = project({ deps: { runtimeScope: 'bundle', bundleStats: { command: 'build --stats', file: 'dist/stats.json' } } })
    mkdirSync(join(root, 'dist'))
    writeFileSync(join(root, 'dist/stats.json'), fixture('stats.json'))
    const calls = []
    const stub = runner({ osv: JSON.stringify(osv) })
    const out = await scan(root, { runner: (c, o) => (calls.push(c), stub(c, o)) })
    assert.equal(by(out, 'minimist').scope, 'runtime')
    assert.equal(by(out, 'pkg-b').scope, 'dev')
    assert.equal(calls.includes('build --stats'), true)
  })

  it('pnpm scope runs the production listing', async () => {
    const root = project({ lock: 'pnpm-lock.yaml' })
    const calls = []
    const stub = runner({ other: { 'pnpm list --prod --depth Infinity --json -r': fixture('pnpm-prod.json') } })
    const out = await scan(root, { runner: (c, o) => (calls.push(c), stub(c, o)) })
    assert.equal(calls.includes('pnpm list --prod --depth Infinity --json -r'), true)
    assert.equal(by(out, 'minimist').scope, 'runtime')
    assert.equal(by(out, 'pkg-a').scope, 'dev')
    assert.deepEqual(out.notes, [])
  })

  it('pnpm scope reads every importer of a workspace listing', async () => {
    const root = project({ lock: 'pnpm-lock.yaml' })
    const listing = JSON.stringify([{ name: 'app', dependencies: { minimist: { version: '1.2.0' } } }, { name: 'web', path: '/p/packages/web', dependencies: { 'pkg-b': { version: '1.0.0' } } }])
    const out = await scan(root, { runner: runner({ other: { 'pnpm list --prod --depth Infinity --json -r': listing } }) })
    assert.equal(by(out, 'minimist').scope, 'runtime')
    assert.equal(by(out, 'pkg-b').scope, 'runtime')
    assert.equal(by(out, 'pkg-a').scope, 'dev')
  })

  it('yarn reads every package as runtime and says so', async () => {
    const out = await scan(project({ lock: 'yarn.lock' }))
    assert.equal(by(out, 'pkg-b').scope, 'runtime')
    assert.deepEqual(out.notes, ['scope: yarn reads every package as runtime'])
  })

  it('scan needs a whole round number', async () => {
    await assert.rejects(run(['scan', '--change', 'add-x', '--round', 'x'], {}), /--round/)
  })
})
