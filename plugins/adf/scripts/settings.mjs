#!/usr/bin/env node
// CLI over lib/settings.mjs: the project's settings, `<root>/adf/settings.json`, checked
// against schema/settings.schema.json. Every value a skill records goes through `set`; no skill
// edits the file by hand. Prints one JSON object on stdout; exit 1 on a refusal, 2 on a usage
// error.
//
//   settings.mjs show [--root <dir>]
//       every key with its value (a key the file lacks at its default): { file, settings, text },
//       `text` the rendering the plan and verify agents read
//   settings.mjs get --key <key> [--root <dir>]
//       one key: { file, key, value, local, projectValue, description }, `local` true when the
//       value is this machine's own (.adf/settings.local.json of the main checkout), and
//       `projectValue` the project's, the one to edit for `set`; `description` the schema's instructions for
//       the key, to show the developer when asking for a value
//   settings.mjs set --key <key> --value <json> [--root <dir>] [--commit]
//       record one value, given as JSON (a string in quotes, null, a list), checked with the rest
//       of the file before anything is written; the file is created when absent:
//       { file, key, value }. --commit then commits the file alone through lib/commit.mjs with
//       the message setMessage(<key>): { ..., commit }. With --commit, a root that is not a change's
//       worktree refuses before the file is written
//   settings.mjs set --key <key> --value <json> --local [--root <dir>]
//       the same into .adf/settings.local.json of the main checkout, for this machine alone; only
//       the keys of LOCAL_KEYS, never committed
//   settings.mjs unset --key <key> --local [--root <dir>]
//       remove the key from the local file, so the project's value counts again
//   settings.mjs models [--set '<map>'] [--root <dir>]
//       the level models of the runtime that runs the script: { file, runtime, models, recorded, local },
//       `recorded` true when levelModels has a member for that runtime, `local` true when this
//       machine's own map is in force. --set records the map,
//       JSON such as '{"mechanical":"<model>"}' or '{}' for the runtime's choice, and keeps the
//       other runtime's map
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkCommitPlace, commitPaths } from './lib/commit.mjs'
import { isMain } from './lib/main.mjs'
import { detectRuntime } from './lib/runtime.mjs'
import { getSetting, KEYS, readLocal, readProject, readSettings, recordLevelModels, renderSettings, setLocal, setMessage, setSetting, SETTINGS_FILE, settingsSchema } from './lib/settings.mjs'

export const USAGE = 'usage: settings.mjs show [--root <dir>] | settings.mjs get --key <key> [--root <dir>] | settings.mjs set --key <key> --value <json> [--root <dir>] [--commit | --local] | settings.mjs unset --key <key> --local [--root <dir>] | settings.mjs models [--set <map>] [--root <dir>]'
export { setMessage }

export class UsageError extends Error {}

const VALUED = ['--root', '--key', '--value', '--set']
const FLAGS = ['--commit', '--local']
const ALLOWED = { show: [], get: ['key'], set: ['key', 'value', 'commit', 'local'], unset: ['key', 'local'], models: ['set'] }

function parse(argv) {
  const values = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (FLAGS.includes(arg)) {
      values[arg.slice(2)] = true
      continue
    }
    if (!VALUED.includes(arg)) {
      if (arg.startsWith('--')) throw new UsageError(`unknown option ${arg}`)
      rest.push(arg)
      continue
    }
    const value = argv[i + 1]
    if (value === undefined) throw new UsageError(`${arg} needs a value`)
    if (values[arg.slice(2)] !== undefined) throw new UsageError(`${arg} is given twice`)
    values[arg.slice(2)] = value
    i++
  }
  return { values, rest }
}

const keyOf = (values) => {
  if (!values.key) throw new UsageError('--key is required')
  if (!KEYS.includes(values.key)) throw new UsageError(`unknown key "${values.key}"; known: ${KEYS.join(', ')}`)
  return values.key
}

export function run(argv, { cwd = process.cwd(), env = process.env, runtime = detectRuntime({ env, scriptPath: fileURLToPath(import.meta.url) }) } = {}) {
  const { values, rest } = parse(argv)
  const [sub, ...extra] = rest
  if (extra.length > 0 || !Object.hasOwn(ALLOWED, sub)) throw new UsageError(USAGE)
  const stray = Object.keys(values).filter((k) => k !== 'root' && !ALLOWED[sub].includes(k))
  if (stray.length) throw new UsageError(`--${stray[0]} does not belong to ${sub}`)
  const root = resolve(cwd, values.root ?? '.')
  const file = join(root, SETTINGS_FILE)
  switch (sub) {
    case 'show': {
      const settings = readSettings(root)
      return { file, settings, text: renderSettings(settings, { local: Object.keys(readLocal(root)) }) }
    }
    case 'get': {
      const key = keyOf(values)
      return { file, key, value: getSetting(root, key), local: Object.hasOwn(readLocal(root), key), projectValue: readProject(root)[key], description: settingsSchema().properties[key].description }
    }
    case 'models': {
      if (values.set !== undefined) {
        let map
        try {
          map = JSON.parse(values.set)
        } catch {
          throw new UsageError(`--set must be JSON, such as '{"mechanical":"<model>"}' or '{}'; got ${values.set}`)
        }
        recordLevelModels(root, runtime, map)
      }
      const local = Object.hasOwn(readLocal(root).levelModels ?? {}, runtime)
      // After --set, the map it recorded; else the one in force.
      const own = (values.set !== undefined ? readProject(root) : readSettings(root)).levelModels[runtime]
      return { file, runtime, models: own ?? {}, recorded: own !== undefined, local }
    }
    case 'unset': {
      if (!values.local) throw new UsageError('unset needs --local: a key of the project is set to null instead')
      return setLocal(root, keyOf(values), undefined)
    }
    case 'set': {
      const key = keyOf(values)
      if (values.value === undefined) throw new UsageError('set needs --value')
      let value
      try {
        value = JSON.parse(values.value)
      } catch {
        throw new UsageError(`--value must be JSON, such as "\\"npm test\\"", null or "[\\".env\\"]"; got ${values.value}`)
      }
      if (values.local) {
        if (values.commit) throw new UsageError('--local and --commit do not go together: the local file is never committed')
        return setLocal(root, key, value)
      }
      // A commit is made only in a change's worktree: check the place before the file is written,
      // so a refusal leaves no dirty file in the main checkout.
      if (values.commit) checkCommitPlace(root)
      const written = setSetting(root, key, value)
      const out = { file: written.file, key, value: written.value }
      if (!values.commit) return out
      return { ...out, commit: commitPaths(root, { only: [SETTINGS_FILE], message: setMessage(key) }).commit }
    }
  }
}

if (isMain(import.meta.url)) {
  try {
    process.stdout.write(`${JSON.stringify(run(process.argv.slice(2)), null, 2)}\n`)
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: error.message, ...(error instanceof UsageError ? { usage: USAGE } : {}) })}\n`)
    process.exitCode = error instanceof UsageError ? 2 : 1
  }
}
