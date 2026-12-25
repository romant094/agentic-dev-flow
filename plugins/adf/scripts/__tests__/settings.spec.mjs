// lib/settings.mjs and settings.mjs: the project's settings file, checked against
// schema/settings.schema.json.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { unknownKeywords } from '../lib/json-schema.mjs'
import { RUNTIMES } from '../lib/runtime.mjs'
import { DEFAULTS, depsOf, getSetting, INITIAL, isSetMessage, KEYS, LOCAL_SETTINGS_FILE, readSettings, recordDeps, recordLevelModels, renderSettings, setMessage, setSetting, SETTINGS_FILE, settingsErrors, settingsOf, settingsSchema, writeSettings } from '../lib/settings.mjs'
import { run as cli, UsageError } from '../settings.mjs'
import { git, host } from './git-host.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'adf-settings-'))
const put = (root, text) => {
  mkdirSync(dirname(join(root, SETTINGS_FILE)), { recursive: true })
  writeFileSync(join(root, SETTINGS_FILE), text)
}

test('the schema uses only the keywords the validator implements, and names every key with a description', () => {
  const schema = settingsSchema()
  assert.deepEqual(unknownKeywords(schema), [])
  assert.deepEqual(Object.keys(schema.properties), KEYS)
  for (const key of KEYS) assert.ok(schema.properties[key].description.length > 40, key)
  assert.deepEqual(settingsErrors(INITIAL), [])
  assert.deepEqual(settingsErrors({}), [])
})

test('a missing file reads as the defaults; a key the file lacks takes its default', () => {
  const root = tmp()
  assert.deepEqual(readSettings(root), DEFAULTS)
  assert.equal(getSetting(root, 'testFirstShares'), null)
  put(root, JSON.stringify({ wholeSuiteCommand: 'npm test' }))
  assert.equal(getSetting(root, 'wholeSuiteCommand'), 'npm test')
  assert.deepEqual(getSetting(root, 'worktreeCopies'), [])
})

test('testFirstShares keeps absent and empty apart', () => {
  const root = tmp()
  put(root, JSON.stringify({ testFirstShares: [] }))
  assert.deepEqual(getSetting(root, 'testFirstShares'), [])
  put(root, JSON.stringify({ testFirstShares: null }))
  assert.equal(getSetting(root, 'testFirstShares'), null)
})

test('a file that is not JSON, or fails the schema, throws with the file and each error', () => {
  const root = tmp()
  put(root, '{ nope')
  assert.throws(() => readSettings(root), /settings\.json is not valid JSON/)
  put(root, JSON.stringify({ wholeSuiteCommand: 3, other: true }))
  assert.throws(() => readSettings(root), /fails its schema: .*wholeSuiteCommand: expected string or null.*other is not allowed/)
  put(root, JSON.stringify({ formatCommand: 'a\nb', worktreeCopies: ['../x'] }))
  assert.throws(() => readSettings(root), /formatCommand: must be one line.*"\.\.\/x" is not a path inside the project/)
  put(root, JSON.stringify({ worktreePreparation: [{ command: 'npm run build', inputs: [] }] }))
  assert.throws(() => readSettings(root), /inputs: must hold at least 1 item/)
})

test('setSetting writes one key, checked first, and keeps the others in key order', () => {
  const root = tmp()
  writeSettings(root, INITIAL)
  setSetting(root, 'formatCommand', '  npx biome format --write {files}  ')
  setSetting(root, 'worktreeCopies', ['.env'])
  const text = readFileSync(join(root, SETTINGS_FILE), 'utf8')
  assert.deepEqual(Object.keys(JSON.parse(text)), KEYS)
  assert.ok(text.endsWith('}\n'))
  assert.equal(getSetting(root, 'formatCommand'), 'npx biome format --write {files}')
  assert.deepEqual(getSetting(root, 'worktreeCopies'), ['.env'])
  assert.throws(() => setSetting(root, 'worktreeCopies', ['/etc/passwd']), /not a path inside the project/)
  assert.throws(() => setSetting(root, 'nope', 1), /unknown settings key "nope"/)
  assert.deepEqual(getSetting(root, 'worktreeCopies'), ['.env'])
  assert.equal(setSetting(root, 'formatCommand', '').value, null)
})

test('sharedFiles: an empty list by default, globs inside the project, a path outside refused', () => {
  const root = tmp()
  assert.deepEqual(readSettings(tmp()).sharedFiles, [])
  assert.deepEqual(setSetting(root, 'sharedFiles', ['i18n/locales/*.json']).value, ['i18n/locales/*.json'])
  assert.throws(() => setSetting(root, 'sharedFiles', ['../x']), /sharedFiles: "\.\.\/x" is not a path inside the project/)
  assert.throws(() => setSetting(root, 'sharedFiles', ['/abs/x']), /sharedFiles: "\/abs\/x" is not a path inside the project/)
})

test('a settings file without sharedFiles reads it as []; setting another key does not add it', () => {
  const root = tmp()
  put(root, '{"packages":["a"]}')
  assert.deepEqual(readSettings(root).sharedFiles, [])
  setSetting(root, 'formatCommand', 'x {files}')
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(root, SETTINGS_FILE), 'utf8'))), ['packages', 'formatCommand'])
})

test('sharedFiles refuses a leading ./ and a trailing /, which match no file, with the hint to write a glob from the project root', () => {
  const root = tmp()
  assert.throws(() => setSetting(root, 'sharedFiles', ['./i18n/locales/*.json']), /\$\.sharedFiles: "\.\/i18n\/locales\/\*\.json" matches no file: write a glob relative to the project root/)
  assert.throws(() => setSetting(root, 'sharedFiles', ['i18n/locales/']), /\$\.sharedFiles: "i18n\/locales\/" matches no file: write a glob relative to the project root/)
  assert.equal(existsSync(join(root, SETTINGS_FILE)), false, 'nothing written')
  assert.deepEqual(settingsErrors({ sharedFiles: ['i18n/locales/*.json', 'i18n/locales/**'] }), [])
})

test('reviewMode takes per-task, final-only or null; null by default and in the initial file', () => {
  const root = tmp()
  assert.equal(readSettings(tmp()).reviewMode, null)
  assert.equal(INITIAL.reviewMode, null)
  assert.equal(KEYS.at(-1), 'deps')
  assert.equal(setSetting(root, 'reviewMode', 'final-only').value, 'final-only')
  assert.throws(() => setSetting(root, 'reviewMode', 'weekly'), /reviewMode: must be one of per-task, final-only/)
  assert.match(renderSettings(DEFAULTS), /- `reviewMode`: not set\. How apply reviews the code of a change/)
})

test('deps is null by default and takes the documented object', () => {
  const root = tmp()
  assert.equal(readSettings(tmp()).deps, null)
  const bundle = { runtimeScope: 'bundle', bundleStats: { command: 'npm run stats', file: 'dist/stats.json' } }
  assert.equal(setSetting(root, 'deps', bundle).value.runtimeScope, 'bundle')
  assert.throws(() => setSetting(root, 'deps', { maxRounds: 0 }), /maxRounds/)
  assert.throws(() => setSetting(root, 'deps', { exclude: [{ package: 'a', reason: 'r', until: '2027-3-1' }] }), /until/)
  assert.throws(() => setSetting(root, 'deps', { buildCommand: 'a\nb' }), /deps\.buildCommand: must be one line/)
  assert.throws(() => setSetting(root, 'deps', { bundleStats: { command: 'x', file: '../out.json' } }), /not a path inside the project/)
  const other = tmp()
  recordDeps(other, { buildCommand: 'npm run build' })
  assert.equal(recordDeps(other, { packageManager: 'pnpm' }).value.buildCommand, 'npm run build')
  assert.equal(depsOf(DEFAULTS).maxRounds, 5)
})

test('settingsOf reads a settings text over the defaults and names the given place in an error', () => {
  assert.deepEqual(settingsOf(null), DEFAULTS)
  assert.deepEqual(settingsOf('{"sharedFiles":["a/*.json"]}').sharedFiles, ['a/*.json'])
  assert.throws(() => settingsOf('{ nope', 'develop:adf/settings.json'), /develop:adf\/settings\.json is not valid JSON/)
  assert.throws(() => settingsOf('{"sharedFiles":"a"}', 'develop:adf/settings.json'), /develop:adf\/settings\.json fails its schema/)
})

test('renderSettings shows each key, its value and what it means', () => {
  const text = renderSettings({ ...DEFAULTS, packages: ['apps/server'], wholeSuiteCommand: 'npm test' })
  assert.match(text, /^# Project settings \(.*settings\.json\)/)
  assert.match(text, /- `packages`: \["apps\/server"\]\. The project's packages/)
  assert.match(text, /- `wholeSuiteCommand`: "npm test"\. The one command/)
  assert.match(text, /- `testFirstShares`: not set\./)
  assert.match(text, /- `checks`: none\./)
  assert.match(renderSettings(DEFAULTS), /- `levelModels`: none\. The model each capability level runs on, for each runtime\./)
})

test('levelModels is optional: one map per runtime, each level a model with no whitespace, inherit refused in Claude Code', () => {
  assert.deepEqual(settingsErrors({ levelModels: { 'claude-code': { mechanical: 'small-model' }, codex: {} } }), [])
  assert.ok(settingsErrors({ levelModels: { other: {} } }).includes('$.levelModels: other is not allowed'))
  assert.ok(settingsErrors({ levelModels: { codex: { fast: 'x' } } }).includes('$.levelModels.codex: fast is not allowed'))
  assert.match(settingsErrors({ levelModels: { codex: { mechanical: 'a b' } } })[0], /does not match/)
  assert.deepEqual(settingsErrors({ levelModels: { 'claude-code': { integration: 'inherit' } } }), ["$.levelModels.claude-code.integration: Claude Code's Agent tool takes a model alias, not inherit; leave the level out for the runtime's choice"])
  assert.deepEqual(Object.keys(settingsSchema().properties.levelModels.properties), RUNTIMES)
  assert.deepEqual(getSetting(tmp(), 'levelModels'), {})
})

// ---------------------------------------------------------------- settings.mjs, the CLI

test('settings.mjs set records one value from JSON, get shows it with its instructions, show renders all', () => {
  const root = tmp()
  assert.deepEqual(cli(['set', '--key', 'affectedTestsCommand', '--value', '"npx vitest related --run {files}"', '--root', root]), { file: join(root, SETTINGS_FILE), key: 'affectedTestsCommand', value: 'npx vitest related --run {files}' })
  cli(['set', '--key', 'worktreeCopies', '--value', '[".env"]', '--root', root])
  const got = cli(['get', '--key', 'worktreeCopies', '--root', root])
  assert.deepEqual(got.value, ['.env'])
  assert.match(got.description, /^The untracked files every worktree/)
  const shown = cli(['show', '--root', root])
  assert.equal(shown.settings.affectedTestsCommand, 'npx vitest related --run {files}')
  assert.match(shown.text, /- `worktreeCopies`: \[".env"\]\./)
  assert.equal(cli(['set', '--key', 'formatCommand', '--value', 'null', '--root', root]).value, null)
})

test('settings.mjs refuses an unknown key, a value that is not JSON or fails the schema, and writes nothing', () => {
  const root = tmp()
  assert.throws(() => cli(['set', '--key', 'nope', '--value', '1', '--root', root]), (e) => e instanceof UsageError && /unknown key "nope"/.test(e.message))
  assert.throws(() => cli(['set', '--key', 'checks', '--value', 'npm test', '--root', root]), (e) => e instanceof UsageError && /--value must be JSON/.test(e.message))
  assert.throws(() => cli(['set', '--key', 'checks', '--value', '"npm test"', '--root', root]), /\$\.checks: expected array/)
  assert.throws(() => cli(['get', '--root', root]), /--key is required/)
  assert.throws(() => cli(['show', '--key', 'checks', '--root', root]), /--key does not belong to show/)
  assert.equal(existsSync(join(root, SETTINGS_FILE)), false)
})

test('settings.mjs models records the member of the runtime that runs it and keeps the other', () => {
  const root = tmp()
  const file = join(root, SETTINGS_FILE)
  assert.deepEqual(cli(['models', '--root', root], { runtime: 'claude-code' }), { file, runtime: 'claude-code', models: {}, recorded: false, local: false })
  const set = (runtime, map) => cli(['models', '--set', map, '--root', root], { runtime })
  assert.deepEqual(set('claude-code', '{"mechanical":"small-model"}'), { file, runtime: 'claude-code', models: { mechanical: 'small-model' }, recorded: true, local: false })
  assert.deepEqual(set('codex', '{}'), { file, runtime: 'codex', models: {}, recorded: true, local: false })
  assert.deepEqual(getSetting(root, 'levelModels'), { 'claude-code': { mechanical: 'small-model' }, codex: {} })
  assert.equal(cli(['models', '--root', root], { runtime: 'codex' }).recorded, true)
  assert.throws(() => set('codex', 'x'), (e) => e instanceof UsageError && /--set must be JSON/.test(e.message))
  const before = readFileSync(file, 'utf8')
  assert.throws(() => set('claude-code', '{"fast":"x"}'), /levelModels\.claude-code: fast is not allowed/)
  assert.equal(readFileSync(file, 'utf8'), before)
  assert.throws(() => cli(['models', '--key', 'checks', '--root', root]), /--key does not belong to models/)
})

// P1: on the main checkout a --commit refuses before it writes the file.
test('settings.mjs set --commit on the main checkout refuses before it writes', () => {
  const { root } = host()
  assert.throws(() => cli(['set', '--key', 'wholeSuiteCommand', '--value', '"npm test"', '--root', root, '--commit']), /is the main checkout/)
  assert.equal(git(root, 'status', '--porcelain'), '')
})

test('settings.mjs set --commit commits the settings alone with its fixed message', () => {
  const { change } = host()
  writeFileSync(join(change, 'stray.txt'), 'not mine\n')
  const out = cli(['set', '--key', 'wholeSuiteCommand', '--value', '"npm test"', '--root', change, '--commit'])
  assert.equal(out.commit, git(change, 'rev-parse', 'HEAD'))
  assert.equal(git(change, 'log', '-1', '--format=%s'), setMessage('wholeSuiteCommand'))
  assert.equal(isSetMessage(setMessage('wholeSuiteCommand')), true)
  assert.equal(isSetMessage('docs(adf): record x'), false)
  assert.equal(git(change, 'show', '--name-only', '--format=', 'HEAD'), SETTINGS_FILE)
  assert.equal(git(change, 'status', '--porcelain', '--', 'stray.txt'), '?? stray.txt')
})

test('affectedTestsCommand takes one command or a map of directories to commands', () => {
  const errors = (value) => settingsErrors({ affectedTestsCommand: value }).join('; ')
  assert.equal(errors('npx vitest related {files}'), '')
  assert.equal(errors({ '.': 'a {files}', 'packages/*': 'b {files}', 'apps/client': 'c {files}' }), '')
  assert.notEqual(errors({}), '')
  assert.notEqual(errors({ a: 1 }), '')
  assert.match(errors({ a: 'one\ntwo' }), /affectedTestsCommand\["a"\]: must be one line/)
  for (const dir of ['../x', '/x', './x', 'x/', 'a//b', 'packages/**', '']) assert.match(errors({ [dir]: 'x {files}' }), /is not a directory of the project/, dir)
})

// ---------------------------------------------------------------- the machine-local settings

const putLocal = (root, value) => {
  mkdirSync(join(root, '.adf'), { recursive: true })
  writeFileSync(join(root, LOCAL_SETTINGS_FILE), typeof value === 'string' ? value : JSON.stringify(value))
}

test('the local file of the main checkout overrides the project in every worktree, key by key', () => {
  const { root, change } = host()
  setSetting(change, 'wholeSuiteCommand', 'npm test')
  setSetting(change, 'failedTestsCommand', 'npm test {tests}')
  putLocal(root, { wholeSuiteCommand: 'npm test -- --maxWorkers=4' })
  assert.equal(getSetting(change, 'wholeSuiteCommand'), 'npm test -- --maxWorkers=4')
  assert.equal(getSetting(change, 'failedTestsCommand'), 'npm test {tests}')
  putLocal(root, { wholeSuiteCommand: null })
  assert.equal(getSetting(change, 'wholeSuiteCommand'), null, 'a local null overrides too')
})

test('a local levelModels replaces the map of its runtime and keeps the other one', () => {
  const root = tmp()
  setSetting(root, 'levelModels', { 'claude-code': { mechanical: 'a' }, codex: { mechanical: 'b' } })
  putLocal(root, { levelModels: { 'claude-code': { integration: 'c' } } })
  assert.deepEqual(getSetting(root, 'levelModels'), { 'claude-code': { integration: 'c' }, codex: { mechanical: 'b' } })
  recordLevelModels(root, 'codex', { mechanical: 'd' })
  assert.deepEqual(JSON.parse(readFileSync(join(root, SETTINGS_FILE), 'utf8')).levelModels, { 'claude-code': { mechanical: 'a' }, codex: { mechanical: 'd' } }, 'the local map never leaks into the project file')
})

test('a local file with a project-only key, a bad value or no JSON throws and names the file', () => {
  const root = tmp()
  putLocal(root, { reviewMode: 'final-only' })
  assert.throws(() => readSettings(root), /\.adf\/settings\.local\.json: reviewMode belongs to the project alone; a local file may set wholeSuiteCommand, /)
  putLocal(root, { checks: 'npm test' })
  assert.throws(() => readSettings(root), /\.adf\/settings\.local\.json fails its schema: \$\.checks/)
  putLocal(root, '{')
  assert.throws(() => readSettings(root), /\.adf\/settings\.local\.json is not valid JSON/)
})

test('renderSettings marks the value that came from the local file', () => {
  const root = tmp()
  putLocal(root, { wholeSuiteCommand: 'npm test -- -w 1' })
  const { text } = cli(['show', '--root', root])
  assert.match(text, /- `wholeSuiteCommand`: "npm test -- -w 1" \(from \.adf\/settings\.local\.json, this machine only\)\./)
  assert.doesNotMatch(text, /`checks`: none \(from/)
  assert.equal(cli(['get', '--key', 'wholeSuiteCommand', '--root', root]).local, true)
  assert.equal(cli(['get', '--key', 'checks', '--root', root]).local, false)
})

test('settings.mjs set --local writes the local file of the main checkout alone, and unset --local removes the key', () => {
  const { root, change } = host()
  const out = cli(['set', '--key', 'wholeSuiteCommand', '--value', '"npm test -- -w 1"', '--local', '--root', change])
  assert.deepEqual(out, { file: join(root, LOCAL_SETTINGS_FILE), key: 'wholeSuiteCommand', value: 'npm test -- -w 1' })
  assert.equal(existsSync(join(change, SETTINGS_FILE)), false)
  assert.equal(git(root, 'status', '--porcelain'), '', 'git ignores it')
  cli(['set', '--key', 'checks', '--value', '["x"]', '--local', '--root', change])
  assert.deepEqual(cli(['unset', '--key', 'wholeSuiteCommand', '--local', '--root', change]), { file: join(root, LOCAL_SETTINGS_FILE), key: 'wholeSuiteCommand', value: null })
  assert.deepEqual(JSON.parse(readFileSync(join(root, LOCAL_SETTINGS_FILE), 'utf8')), { checks: ['x'] })
})

test('settings.mjs refuses --local with a project-only key, with --commit, and where git does not ignore the file', () => {
  const { root, change } = host()
  assert.throws(() => cli(['set', '--key', 'reviewMode', '--value', '"final-only"', '--local', '--root', change]), /reviewMode belongs to the project alone/)
  assert.throws(() => cli(['set', '--key', 'checks', '--value', '[]', '--local', '--commit', '--root', change]), (e) => e instanceof UsageError && /--local and --commit/.test(e.message))
  assert.throws(() => cli(['unset', '--key', 'checks', '--root', change]), (e) => e instanceof UsageError && /unset needs --local/.test(e.message))
  writeFileSync(join(root, '.gitignore'), '')
  assert.throws(() => cli(['set', '--key', 'checks', '--value', '[]', '--local', '--root', change]), /git does not ignore \.adf\/settings\.local\.json; run \/adf:init/)
  assert.equal(existsSync(join(root, LOCAL_SETTINGS_FILE)), false)
})

test('get and models tell the project value from the local one', () => {
  const root = tmp()
  setSetting(root, 'affectedTestsCommand', 'team {files}')
  putLocal(root, { affectedTestsCommand: 'mine {files}', levelModels: { codex: { mechanical: 'local' } } })
  const got = cli(['get', '--key', 'affectedTestsCommand', '--root', root])
  assert.deepEqual([got.value, got.local, got.projectValue], ['mine {files}', true, 'team {files}'])
  const set = cli(['models', '--set', '{"mechanical":"team"}', '--root', root], { runtime: 'codex' })
  assert.deepEqual([set.models, set.local], [{ mechanical: 'team' }, true], 'the map it recorded, and that this machine runs another')
})

test('unset --local repairs a local file that holds a project-only key', () => {
  const root = tmp()
  putLocal(root, { reviewMode: 'final-only', checks: ['x'] })
  assert.throws(() => readSettings(root), /settings\.mjs unset --key reviewMode --local/)
  cli(['unset', '--key', 'reviewMode', '--local', '--root', root])
  assert.deepEqual(readSettings(root).checks, ['x'])
})
