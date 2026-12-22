// lib/deps/context.mjs: the context the review round of a dependency audit reads.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { run } from '../deps.mjs'
import { appliedFixes, repositoryUrl, reviewContext } from '../lib/deps/context.mjs'
import { lockText } from './deps-locks.mjs'
import { commitIn, git, host } from './git-host.mjs'

const lock = (versions) => JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'x' }, ...Object.fromEntries(Object.entries(versions).map(([n, v]) => [`node_modules/${n}`, { version: v }])) } }, null, 2)

function records(change, files) {
  for (const [name, value] of Object.entries(files)) {
    const path = join(change, 'adf', 'changes', 'add-x', 'deps', name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(value))
  }
}

test('a pnpm or yarn audit lists the lock changes that no plan names, from the lock file (Ru7)', async () => {
  for (const [manager, file] of [['pnpm', 'pnpm-lock.yaml'], ['yarn', 'yarn.lock']]) {
    const { root, change } = host({ '.adf.json': '{"base":"develop","schema":"deps"}\n' })
    commitIn(root, file, lockText(manager, { lodash: '4.17.20', other: '1.0.0' }))
    git(change, 'merge', '-q', 'develop')
    commitIn(change, file, lockText(manager, { lodash: '4.17.21', other: '1.1.0' }))
    commitIn(change, 'adf/settings.json', JSON.stringify({ deps: { packageManager: manager } }))
    records(change, {
      'plan-r1.json': { entries: [{ key: 'lodash@4.17.20', package: 'lodash', version: '4.17.20', target: '4.17.21', kind: 'bump' }] },
      'apply-r1.json': { good: ['lodash@4.17.20'], bad: [] }
    })
    const text = reviewContext(change, 'add-x')
    assert.match(text, /- `lodash` 4\.17\.20 → 4\.17\.21 \(bump\)\n/, manager)
    assert.match(text, /## Not planned\n\n- other: 1\.0\.0 -> 1\.1\.0\n\n/, manager)
  }
})

test('the installed versions, the parents and the changelog range of each updated package (Ru7)', async () => {
  const { root, change } = host({ '.adf.json': '{"base":"develop","schema":"deps"}\n' })
  commitIn(root, 'package-lock.json', lockText('npm', { lodash: '4.17.15', mkdirp: '0.5.1', minimist: '0.0.8', qs: '1.0.0' }))
  git(change, 'merge', '-q', 'develop')
  commitIn(change, 'package-lock.json', lockText('npm', { lodash: '4.17.21', mkdirp: '0.5.6', minimist: '1.2.8', qs: '2.0.1' }))
  const pkg = (name, version, repository) => {
    mkdirSync(join(change, 'node_modules', name), { recursive: true })
    writeFileSync(join(change, 'node_modules', name, 'package.json'), JSON.stringify({ name, version, ...(repository ? { repository } : {}) }))
  }
  // The repository forms of real packages (npm 10.9.8 installs): an object with a git+ or git:// URL, and the shorthand.
  pkg('lodash', '4.17.21', { type: 'git', url: 'git+https://github.com/lodash/lodash.git' })
  pkg('minimist', '1.2.8', { type: 'git', url: 'git://github.com/substack/minimist.git' })
  pkg('qs', '2.0.1', 'ljharb/qs')
  records(change, {
    'plan-r1.json': { entries: [
      { key: 'lodash@4.17.15', package: 'lodash', version: '4.17.15', target: '4.17.20', kind: 'bump' },
      { key: 'minimist@0.0.8', package: 'minimist', version: '0.0.8', target: '0.2.4', kind: 'parent', parents: [{ package: 'mkdirp', version: '0.5.1', target: '0.5.6' }] },
      { key: 'qs@1.0.0', package: 'qs', version: '1.0.0', target: '2.0.0', kind: 'major' }
    ] },
    'apply-r1.json': { good: ['lodash@4.17.15', 'minimist@0.0.8'], bad: [] },
    'decisions.json': { rulings: [{ key: 'qs@1.0.0', kind: 'override', note: '', run: 0 }] },
    'apply-rulings-1.json': { good: ['qs@1.0.0'], bad: [] }
  })
  const text = reviewContext(change, 'add-x')
  assert.match(text, /## Dependency changes\n\n- `lodash` 4\.17\.15 → 4\.17\.21 \(bump; planned 4\.17\.20\)\n- `minimist` 0\.0\.8 → 1\.2\.8 \(parent: `mkdirp` 0\.5\.1 → 0\.5\.6\)\n- `qs` 1\.0\.0 → 2\.0\.1 \(override; planned 2\.0\.0\)\n/)
  assert.match(text, /## Changelog ranges\n\n[^\n]+\n\n\| Package \| From \| To \| Repository \|\n\|---\|---\|---\|---\|\n/)
  assert.match(text, /\| `lodash` \| 4\.17\.15 \| 4\.17\.21 \| https:\/\/github\.com\/lodash\/lodash \|\n\| `minimist` \| 0\.0\.8 \| 1\.2\.8 \| https:\/\/github\.com\/substack\/minimist \|\n\| `mkdirp` \| 0\.5\.1 \| 0\.5\.6 \| none \|\n\| `qs` \| 1\.0\.0 \| 2\.0\.1 \| https:\/\/github\.com\/ljharb\/qs \|\n/)
  assert.match(text, /## Not planned\n\n- none\n/)
})

test('repositoryUrl reads the repository forms of package.json', () => {
  assert.equal(repositoryUrl({ url: 'git+ssh://git@github.com/a/b.git' }), 'https://github.com/a/b')
  assert.equal(repositoryUrl('git@gitlab.com:a/b.git'), 'https://gitlab.com/a/b')
  assert.equal(repositoryUrl('github:a/b'), 'https://github.com/a/b')
  assert.equal(repositoryUrl('bitbucket:a/b'), 'https://bitbucket.org/a/b')
  assert.equal(repositoryUrl({ url: 'https://example.com/x' }), 'https://example.com/x')
  assert.equal(repositoryUrl(undefined), null)
})

test('a lock change that no plan names is listed as not planned', async () => {
  const { root, change } = host({ '.adf.json': '{"base":"develop","schema":"deps"}\n' })
  commitIn(root, 'package-lock.json', lock({ lodash: '4.17.20', minimist: '1.2.0', other: '1.0.0' }))
  // the change forked before this commit: merge it so the base holds the old lock
  git(change, 'merge', '-q', 'develop')
  commitIn(change, 'package-lock.json', lock({ lodash: '4.17.21', minimist: '1.2.8', other: '1.1.0' }))
  records(change, {
    'plan-r1.json': { entries: [{ key: 'lodash@4.17.20', package: 'lodash', version: '4.17.20', target: '4.17.21', kind: 'bump' }, { key: 'minimist@1.2.0', package: 'minimist', version: '1.2.0', target: '1.2.8', kind: 'major' }] },
    'apply-r1.json': { good: ['lodash@4.17.20'], bad: [] },
    'apply-rulings-1.json': { good: ['minimist@1.2.0'], bad: [] }
  })
  const text = reviewContext(change, 'add-x')
  assert.match(text, /## Dependency changes\n\n- `lodash` 4\.17\.20 → 4\.17\.21 \(bump\)\n- `minimist` 1\.2\.0 → 1\.2\.8 \(major\)/)
  assert.match(text, /## Not planned\n\n- other: 1\.0\.0 -> 1\.1\.0\n\n## What to check/)
  assert.doesNotMatch(text, /Not planned[\s\S]*lodash: /)
  // P23: the lock file is in scope though the diff leaves it out, and a passing suite is the test
  // of a plain version update.
  const check = text.slice(text.indexOf('## What to check')).replace(/\s+/g, ' ')
  assert.match(check, /The lock file `package-lock\.json` is part of this change, though the review filter leaves it out of the diff: the lists above are its changes\. A finding about it names the lock file\./)
  assert.match(check, /needs no new test unless the change edited code: the existing suite is its test\. Report a missing test only for a code edit, or for a behaviour change that the changelog names and no test covers\./)
  const out = await run(['review-context', '--change', 'add-x', '--root', change], { cwd: change })
  assert.equal(out.ok, true)
  assert.equal(readFileSync(out.file, 'utf8'), text)
  assert.match(out.file, /\.superpowers\/sdd\/add-x\/deps\/review-context\.md$/)
})

test('a code ruling and an introduced site count as applied, with the kind the run carried out (review 2, 3, 4)', async () => {
  const { root, change } = host({ '.adf.json': '{"base":"develop","schema":"deps"}\n' })
  commitIn(root, 'package-lock.json', lockText('npm', { pp: '1.0.0', qs: '1.0.0' }))
  git(change, 'merge', '-q', 'develop')
  commitIn(change, 'package-lock.json', lockText('npm', { pp: '1.0.0', qs: '2.0.1' }))
  const f = (name) => ({ key: `${name}@1.0.0#GHSA-${name}`, package: name, version: '1.0.0', ids: [`GHSA-${name}`], class: 'runtime-high', gate: true })
  records(change, {
    'scan-r1.json': { round: 1, manager: 'npm', findings: [f('pp'), f('qs')] },
    // qs is ruled debt now; the run carried out an override.
    'decisions.json': { rulings: [{ key: 'qs@1.0.0', kind: 'debt', note: '', run: 1 }, { key: 'pp@1.0.0', kind: 'patch', note: '', run: 0 }] },
    'apply-rulings-1.json': { good: ['qs@1.0.0'], code: ['pp@1.0.0'], kinds: { 'qs@1.0.0': 'override', 'pp@1.0.0': 'patch' }, bad: [] }
  })
  const text = reviewContext(change, 'add-x')
  assert.match(text, /## Dependency changes\n\n- `qs` 1\.0\.0 → 2\.0\.1 \(override\)\n- `pp` 1\.0\.0 → still at 1\.0\.0 \(patch\)\n/)
  assert.doesNotMatch(text, /no plan entry/)
  assert.match(text, /## Not planned\n\n- none\n/)
  assert.deepEqual(appliedFixes(change, 'add-x').map((x) => [x.key, x.kind, x.entry.keys]), [['qs@1.0.0', 'override', ['qs@1.0.0#GHSA-qs']], ['pp@1.0.0', 'patch', ['pp@1.0.0#GHSA-pp']]])
})

// N3, N4: the third pilot's reviewer flagged the lock changes of the jsonwebtoken 9 update as
// unplanned, and the major update as untested, though the build and the whole suite passed after
// it. The context now ties each lock change to the update commit that made it, and states the
// build and the suite of each update with their logs.
test('each lock change is tied to the update that made it, and each update states its build and suite (N3, N4)', async () => {
  const { root, change } = host({ '.adf.json': '{"base":"develop","schema":"deps"}\n' })
  commitIn(root, 'package-lock.json', lockText('npm', { jsonwebtoken: '8.5.1', 'lodash.includes': '4.3.0', semver: '5.7.2', other: '1.0.0' }))
  git(change, 'merge', '-q', 'develop')
  const deps = join(change, 'adf', 'changes', 'add-x', 'deps')
  const step = (name) => ({ name, command: name.endsWith('build') ? 'npm run build' : 'npm test', status: 0, log: `adf/changes/add-x/deps/logs/${name}.log`, tail: [] })
  records(change, {
    'plan-r1.json': { entries: [{ key: 'jsonwebtoken@8.5.1', package: 'jsonwebtoken', version: '8.5.1', target: '9.0.0', kind: 'major' }] },
    'decisions.json': { rulings: [{ key: 'jsonwebtoken@8.5.1', kind: 'major', note: '', run: 0 }] },
    'apply-rulings-1.json': { good: ['jsonwebtoken@8.5.1'], code: [], bad: [], kinds: { 'jsonwebtoken@8.5.1': 'major' }, steps: [step('rulings-build'), step('rulings-tests'), { ...step('rulings-apply-build'), status: 1 }, step('rulings-apply-restore'), step('rulings-apply-bisect-1-build'), step('rulings-apply-bisect-1-tests')], commit: null }
  })
  // The update commit holds the lock and its record, as apply --rulings commits them.
  writeFileSync(join(change, 'package-lock.json'), lockText('npm', { jsonwebtoken: '9.0.0', semver: '7.6.3', other: '1.0.0' }))
  git(change, 'add', 'package-lock.json', join(deps, 'apply-rulings-1.json'))
  git(change, 'commit', '-qm', 'fix(deps): apply the rulings')
  const sha = git(change, 'rev-parse', 'HEAD').slice(0, 7)
  // A later lock change that no update made.
  commitIn(change, 'package-lock.json', lockText('npm', { jsonwebtoken: '9.0.0', semver: '7.6.3', other: '1.1.0' }))
  const text = reviewContext(change, 'add-x')
  const updates = text.slice(text.indexOf('## Updates'), text.indexOf('## Not planned')).replace(/\s+/g, ' ')
  assert.match(updates, new RegExp(`- Rulings run 1 \\(apply-rulings-1\\.json, commit ${sha}\\): \`jsonwebtoken\`\\. The build and the whole suite passed after it: rulings-apply-bisect-1-build\\.log, rulings-apply-bisect-1-tests\\.log\\. Its other lock changes: lodash\\.includes: 4\\.3\\.0 -> none; semver: 5\\.7\\.2 -> 7\\.6\\.3\\.`))
  assert.match(text, /## Not planned\n\n- other: 1\.0\.0 -> 1\.1\.0\n\n/)
  const check = text.slice(text.indexOf('## What to check')).replace(/\s+/g, ' ')
  assert.match(check, /A dependency update whose whole suite \(and build, when the project has one\) passed after it \(the Updates list says so\) needs no new test unless the change edited code/)
})

// Wave 3b: the Updates line names only the steps that ran: with no build command, no build.
test('an update with no build step says only that the whole suite passed (wave 3b)', async () => {
  const { root, change } = host({ '.adf.json': '{"base":"develop","schema":"deps"}\n' })
  commitIn(root, 'package-lock.json', lockText('npm', { qs: '1.0.0' }))
  git(change, 'merge', '-q', 'develop')
  const deps = join(change, 'adf', 'changes', 'add-x', 'deps')
  records(change, {
    'plan-r1.json': { entries: [{ key: 'qs@1.0.0', package: 'qs', version: '1.0.0', target: '1.0.4', kind: 'bump' }] },
    'apply-r1.json': { good: ['qs@1.0.0'], bad: [], steps: [{ name: 'r1-update-1', command: 'npm install qs@1.0.4', status: 0, log: 'adf/changes/add-x/deps/logs/r1-update-1.log', tail: [] }, { name: 'r1-tests', command: 'npm test', status: 0, log: 'adf/changes/add-x/deps/logs/r1-tests.log', tail: [] }] }
  })
  writeFileSync(join(change, 'package-lock.json'), lockText('npm', { qs: '1.0.4' }))
  git(change, 'add', 'package-lock.json', join(deps, 'apply-r1.json'))
  git(change, 'commit', '-qm', 'fix(deps): update 1 package')
  const text = reviewContext(change, 'add-x').replace(/\s+/g, ' ')
  assert.match(text, /- Round 1 \(apply-r1\.json, commit [0-9a-f]{7}\): `qs`\. The whole suite passed after it: r1-tests\.log\./)
  assert.doesNotMatch(text, /The build and the whole suite passed after it/)
})
