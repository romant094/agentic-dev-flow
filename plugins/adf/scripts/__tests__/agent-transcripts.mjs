// Synthetic Claude Code transcripts of dispatched agents, for the specs of the refused agent's last
// run (lib/transcripts.mjs refusedRun): a projects directory with one session's agents, and
// builders of the records an agent transcript holds. No real transcript is read or copied.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeKeys } from '../lib/transcripts.mjs'

const jsonl = (records) => `${records.map((r) => JSON.stringify(r)).join('\n')}\n`

// Writes each agent as `<projectsDir>/<key>/<session>/subagents/agent-<id>.jsonl` beside its
// `.meta.json` (`agentType`, `description`). Returns the projects directory.
export function writeAgents({ repoPath, session = 'S1', agents, projectsDir = mkdtempSync(join(tmpdir(), 'adf-agents-')) }) {
  for (const { id, description, agentType = 'adf:mechanical', key = encodeKeys(repoPath)[0], records } of agents) {
    const dir = join(projectsDir, key, session, 'subagents')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `agent-${id}.jsonl`), jsonl(records))
    writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify({ agentType, description }))
  }
  return projectsDir
}

const user = (at, content, extra = {}) => ({ type: 'user', isSidechain: true, timestamp: at, message: { role: 'user', content }, ...extra })

// The dispatch prompt or a resume message.
export const prompt = (at, text) => user(at, text)
// Text the runtime injects itself, such as a loaded skill.
export const meta = (at, text) => user(at, [{ type: 'text', text }], { isMeta: true })
export const toolResult = (at) => user(at, [{ type: 'tool_result', tool_use_id: `tool-${at}`, content: 'ok' }])

// One API response: a text block when `text` is given, else a tool call.
export function response(id, at, { text = null, stopReason = 'tool_use' } = {}) {
  const content = text === null ? [{ type: 'tool_use', id: `tool-${at}`, name: 'Bash', input: { command: 'true' } }] : [{ type: 'text', text }]
  return {
    type: 'assistant',
    isSidechain: true,
    timestamp: at,
    message: {
      id,
      model: 'claude-opus-5-5',
      role: 'assistant',
      content,
      stop_reason: stopReason,
      usage: { input_tokens: 1, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens_details: { thinking_tokens: 0 } }
    }
  }
}

// `n` tool calls, each a response and its tool result, every record one second after the last.
export function toolRun(n, from = '2026-10-01T10:00:00.000Z') {
  const at = (s) => new Date(Date.parse(from) + s * 1000).toISOString()
  return Array.from({ length: n }, (_, i) => [response(`msg-${at(2 * i)}`, at(2 * i)), toolResult(at(2 * i + 1))]).flat()
}
