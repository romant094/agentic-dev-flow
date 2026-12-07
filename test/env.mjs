// Loaded by `node --import` before every spec: the suite runs the same in either runtime. The
// variables that select a runtime or its home are removed, so child processes inherit the clean
// environment too; a test that needs one sets it itself.
// Each process also gets one temp dir, removed on exit, so a run leaves nothing in the system
// temp dir. Child processes inherit the variables, so a child that loads this file again makes
// its dir inside its parent's.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

for (const name of ['CODEX_THREAD_ID', 'CODEX_HOME', 'ADF_RUNTIME', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CONFIG_DIR']) delete process.env[name]

const dir = mkdtempSync(join(tmpdir(), 'adf-test-'))
for (const name of ['TMPDIR', 'TMP', 'TEMP']) process.env[name] = dir
process.on('exit', () => {
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
})
