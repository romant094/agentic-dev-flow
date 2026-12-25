#!/usr/bin/env node
// The Superpowers gate. Prints one JSON object and exits 1 when Superpowers is unavailable:
//
//   {"ok":true,"reason":null}
//   {"ok":true,"reason":null,"warning":"..."}   a release newer than the checked ones
//   {"ok":false,"reason":"...","install":"claude plugin install ..."}
//
// --root <dir> names the host project (default: the current directory); --home <dir> the
// runtime's home (default: $CLAUDE_CONFIG_DIR, else ~/.claude; in Codex $CODEX_HOME, else
// ~/.codex).
import { checkSuperpowers } from './lib/superpowers.mjs'
import { isMain } from './lib/main.mjs'

function option(args, name) {
  const i = args.indexOf(name)
  return i === -1 ? undefined : args[i + 1]
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2)
  const home = option(args, '--home')
  const result = checkSuperpowers(option(args, '--root') ?? process.cwd(), home ? { home } : {})
  process.stdout.write(`${JSON.stringify(result)}\n`)
  process.exitCode = result.ok ? 0 : 1
}
