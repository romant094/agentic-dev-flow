// The project's flow settings: `<root>/<SETTINGS_FILE>`, one key per value the flow's scripts
// read, checked against schema/settings.schema.json. The instructions for each key live in the
// schema's `description`, in the plugin; the project's file holds only the values, so a release
// changes the instructions without touching the project.
//
//   readSettings  the file's values over DEFAULTS; a missing file reads as DEFAULTS; a file that
//                 is not JSON or fails the schema throws, naming the file and each error
//                 (over both, the machine's own values, below)
//   settingsOf    the same from a settings text and the place it was read, such as a ref's tree
//                 (lib/window.mjs reads `sharedFiles` so); a null text reads as DEFAULTS
//   getSetting    one key's value
//   setSetting    writes one key, checked first; the other keys stay as they are
//   recordLevelModels  sets levelModels for one runtime and keeps the other runtime's map
//   recordDeps    sets fields of `deps` and keeps the others; depsOf reads them over DEPS_DEFAULTS
//   renderSettings  the text the plan and verify agents read: each key, its value and the first
//                 sentence of its description
//
// `reviewMode` (per-task, final-only or null) is read once per change: the first apply preflight
// records it in the change's ledger (lib/review-mode.mjs), and every later script reads that
// record, not this file.
//
// The machine's own values: `.adf/settings.local.json` of the main checkout, so every worktree
// reads it, gitignored. It may set only LOCAL_KEYS, the keys that say how this machine runs
// something; a key it holds replaces the project's, `levelModels` one runtime at a time. The other
// keys change what a change records or what the team shares, so the project alone sets them.
// setSetting never copies a local value into the project's file.
//
// A key that is absent takes its default. `testFirstShares` keeps absent and empty apart: null
// (the default) leaves the test-first proof to the task's reviewer, a list (even an empty one)
// has the flow prove each test-first task itself.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDirectoryKey } from './affected-tests.mjs'
import { readSchema, validateJson } from './json-schema.mjs'
import { mainCheckout } from './installed.mjs'
import { COMMIT_SCOPE, LOCAL_SETTINGS_FILE, SETTINGS_FILE } from './layout.mjs'

export { LOCAL_SETTINGS_FILE, SETTINGS_FILE }
// The message of the commit `settings.mjs set --commit` makes, and whether a subject is one.
export const setMessage = (key) => `docs(${COMMIT_SCOPE}): record ${key} in the settings`
export const isSetMessage = (subject) => new RegExp(`^docs\\(${COMMIT_SCOPE}\\): record \\w+ in the settings$`).test(subject)
export const SCHEMA_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'schema', 'settings.schema.json')

export const DEFAULTS = Object.freeze({
  packages: [],
  checks: [],
  wholeSuiteCommand: null,
  affectedTestsCommand: null,
  failedTestsCommand: null,
  freshRunProof: null,
  testFirstShares: null,
  worktreeCopies: [],
  worktreePreparation: [],
  formatCommand: null,
  levelModels: {},
  sharedFiles: [],
  reviewMode: null,
  deps: null
})
// The fields of `deps` when the key or a field is absent (the schema's description says what each does).
export const DEPS_DEFAULTS = Object.freeze({ packageManager: null, buildCommand: null, runtimeScope: 'dependencies', bundleStats: null, maxRounds: 5, hold: [], exclude: [], accept: [] })
export const KEYS = Object.keys(DEFAULTS)
// The keys a machine may set for itself.
export const LOCAL_KEYS = ['wholeSuiteCommand', 'affectedTestsCommand', 'failedTestsCommand', 'checks', 'levelModels']
// What /adf:init writes into a new project: every key, the test-first proof on with no share.
export const INITIAL = Object.freeze({ ...DEFAULTS, testFirstShares: [] })

// The keys that hold one command line, and the keys that hold paths inside the project.
const ONE_LINE = ['wholeSuiteCommand', 'affectedTestsCommand', 'failedTestsCommand', 'freshRunProof', 'formatCommand']
const PATHS = ['packages', 'testFirstShares', 'worktreeCopies', 'sharedFiles']
const inside = (path) => !isAbsolute(path) && !normalize(path).startsWith('..') && !path.includes('`')

let schema = null
export const settingsSchema = () => (schema ??= readSchema(SCHEMA_PATH))

// The errors of a settings object: the schema's, then one line per command and paths inside the
// project, which the schema cannot say.
export function settingsErrors(value) {
  const errors = validateJson(settingsSchema(), value)
  if (errors.length > 0) return errors
  for (const key of ONE_LINE) if (typeof value[key] === 'string' && /[\r\n]/.test(value[key])) errors.push(`$.${key}: must be one line`)
  // `affectedTestsCommand` is one command or a map of directories to commands.
  const map = value.affectedTestsCommand
  if (map !== null && typeof map === 'object') {
    if (Object.keys(map).length === 0) errors.push('$.affectedTestsCommand: name at least one directory, or use null')
    for (const [dir, command] of Object.entries(map)) {
      if (!isDirectoryKey(dir)) errors.push(`$.affectedTestsCommand: "${dir}" is not a directory of the project; write a path such as apps/client, a pattern such as packages/*, or "." for the root`)
      if (typeof command !== 'string' || command.trim() === '') errors.push(`$.affectedTestsCommand["${dir}"]: must be a command`)
      else if (/[\r\n]/.test(command)) errors.push(`$.affectedTestsCommand["${dir}"]: must be one line`)
    }
  }
  for (const key of PATHS) for (const path of value[key] ?? []) if (!inside(path)) errors.push(`$.${key}: "${path}" is not a path inside the project`)
  // A shared-files glob is matched against paths relative to the project root (globToRegExp): a
  // leading `./` or a trailing `/` matches no file, and the rule would do nothing.
  for (const glob of value.sharedFiles ?? []) {
    if (glob.startsWith('./') || glob.endsWith('/')) errors.push(`$.sharedFiles: "${glob}" matches no file: write a glob relative to the project root, with no leading ./ and no trailing /, such as i18n/locales/*.json`)
  }
  for (const [i, step] of (value.worktreePreparation ?? []).entries()) {
    if (/[\r\n]/.test(step.command)) errors.push(`$.worktreePreparation[${i}].command: must be one line`)
    for (const path of step.inputs) if (!inside(path)) errors.push(`$.worktreePreparation[${i}].inputs: "${path}" is not a path inside the project`)
  }
  if (value.deps !== null && typeof value.deps === 'object') {
    const { buildCommand, bundleStats } = value.deps
    if (typeof buildCommand === 'string' && /[\r\n]/.test(buildCommand)) errors.push('$.deps.buildCommand: must be one line')
    if (bundleStats) {
      if (/[\r\n]/.test(bundleStats.command)) errors.push('$.deps.bundleStats.command: must be one line')
      if (!inside(bundleStats.file)) errors.push(`$.deps.bundleStats.file: "${bundleStats.file}" is not a path inside the project`)
    }
  }
  for (const [level, model] of Object.entries(value.levelModels?.['claude-code'] ?? {})) {
    if (model === 'inherit') errors.push(`$.levelModels.claude-code.${level}: Claude Code's Agent tool takes a model alias, not inherit; leave the level out for the runtime's choice`)
  }
  return errors
}

const fileOf = (root) => join(resolve(root), SETTINGS_FILE)

// A settings text's own object, or null for a null text; throws, naming `where`, when it cannot
// be used.
function parseRaw(text, where) {
  if (text === null) return null
  let value
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error(`${where} is not valid JSON: ${error.message}`)
  }
  const errors = settingsErrors(value)
  if (errors.length > 0) throw new Error(`${where} fails its schema: ${errors.join('; ')}`)
  return value
}

// The file's text, or null when there is none.
const textOf = (root) => (existsSync(fileOf(root)) ? readFileSync(fileOf(root), 'utf8') : null)

// The file's own object, or null when there is none; throws when it cannot be used.
const readRaw = (root) => parseRaw(textOf(root), SETTINGS_FILE)

// A settings text's values over DEFAULTS; `where` names the text in an error.
export function settingsOf(text, where = SETTINGS_FILE) {
  return { ...DEFAULTS, ...(parseRaw(text, where) ?? {}) }
}

const localFileOf = (root) => join(mainCheckout(root), LOCAL_SETTINGS_FILE)

function checkLocalKey(key) {
  if (!LOCAL_KEYS.includes(key)) throw new Error(`${LOCAL_SETTINGS_FILE}: ${key} belongs to the project alone; a local file may set ${LOCAL_KEYS.join(', ')}; remove the key with settings.mjs unset --key ${key} --local`)
}

function rawLocal(root) {
  const file = localFileOf(root)
  return parseRaw(existsSync(file) ? readFileSync(file, 'utf8') : null, LOCAL_SETTINGS_FILE) ?? {}
}

// The machine's own values, {} with no file; throws when the file cannot be used.
export function readLocal(root) {
  const value = rawLocal(root)
  for (const key of Object.keys(value)) checkLocalKey(key)
  return value
}

// The project's own values over DEFAULTS, the machine's left out.
export const readProject = (root) => settingsOf(textOf(root))

export function readSettings(root) {
  const project = readProject(root)
  const local = readLocal(root)
  return { ...project, ...local, ...(local.levelModels ? { levelModels: { ...project.levelModels, ...local.levelModels } } : {}) }
}

// Sets one key of the local file, or removes it, any key, with `value` undefined. Setting is
// refused for a key the project alone sets, and in a repository that does not ignore the file.
export function setLocal(root, key, value) {
  if (value !== undefined) checkLocalKey(key)
  const main = mainCheckout(root)
  const file = localFileOf(root)
  // Exit 1: not ignored. Outside a repository (128) there is nothing to commit it to.
  if (spawnSync('git', ['-C', main, 'check-ignore', '-q', LOCAL_SETTINGS_FILE]).status === 1) throw new Error(`git does not ignore ${LOCAL_SETTINGS_FILE}; run /adf:init, which adds the line, then set the key again`)
  const { [key]: _, ...rest } = rawLocal(root)
  const clean = typeof value === 'string' ? value.trim() || null : value
  const next = clean === undefined ? rest : { ...rest, [key]: clean }
  const errors = settingsErrors(next)
  if (errors.length > 0) throw new Error(`the settings fail their schema: ${errors.join('; ')}`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(Object.fromEntries(KEYS.filter((k) => Object.hasOwn(next, k)).map((k) => [k, next[k]])), null, 2)}\n`)
  return { file, key, value: clean ?? null }
}

export function getSetting(root, key) {
  if (!KEYS.includes(key)) throw new Error(`unknown settings key "${key}"; known: ${KEYS.join(', ')}`)
  return readSettings(root)[key]
}

// Writes the file in the order of KEYS, two-space JSON with a final newline.
export function writeSettings(root, value) {
  const errors = settingsErrors(value)
  if (errors.length > 0) throw new Error(`the settings fail their schema: ${errors.join('; ')}`)
  const file = fileOf(root)
  mkdirSync(dirname(file), { recursive: true })
  const ordered = Object.fromEntries(KEYS.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]))
  writeFileSync(file, `${JSON.stringify(ordered, null, 2)}\n`)
  return { file, settings: { ...DEFAULTS, ...ordered } }
}

// Sets one key; the value is checked with the rest of the file before anything is written. A
// string value is trimmed; an empty one is null.
export function setSetting(root, key, value) {
  if (!KEYS.includes(key)) throw new Error(`unknown settings key "${key}"; known: ${KEYS.join(', ')}`)
  const own = readRaw(root) ?? {}
  const clean = typeof value === 'string' ? value.trim() || null : value
  const result = writeSettings(root, { ...own, [key]: clean })
  return { ...result, key, value: result.settings[key] }
}

// Records one runtime's level map; the other runtime's map stays.
export const recordLevelModels = (root, runtime, map) => setSetting(root, 'levelModels', { ...readProject(root).levelModels, [runtime]: map })

// The `deps` object with every field, a missing one at its default.
export const depsOf = (settings) => ({ ...DEPS_DEFAULTS, ...(settings.deps ?? {}) })

// Records fields of `deps`; the fields the patch leaves out stay.
export const recordDeps = (root, patch) => setSetting(root, 'deps', { ...depsOf(readSettings(root)), ...patch })

const firstSentence = (text) => /^.*?\.(?=\s|$)/.exec(text)?.[0] ?? text

// The settings as the plan and verify agents read them, with the file they come from; `local` lists
// the keys whose value is the machine's own.
export function renderSettings(settings, { local = [] } = {}) {
  const properties = settingsSchema().properties
  const lines = [`# Project settings (${SETTINGS_FILE})`, '']
  for (const key of KEYS) {
    const value = settings[key]
    const empty = Array.isArray(value) ? value.length === 0 : value !== null && typeof value === 'object' && Object.keys(value).length === 0
    const shown = value === null || empty ? (value === null ? 'not set' : 'none') : JSON.stringify(value)
    const from = local.includes(key) ? ` (from ${LOCAL_SETTINGS_FILE}, this machine only)` : ''
    lines.push(`- \`${key}\`: ${shown}${from}. ${firstSentence(properties[key].description)}`)
  }
  return `${lines.join('\n')}\n`
}
