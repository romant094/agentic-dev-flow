// lib/reply-v1.mjs `replyBodies`: the file a Bash heredoc writes is the redirect of the heredoc's
// own command, not a file descriptor's redirect or another command's earlier on the line.
// `computedDiffers`: the class of a status that the port computed differently from the v1 reply.
// `portCheck`: a v1 task review, which answered no acceptance item, is checked with
// `acceptance: []`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NO_COUNT_LINE } from '../../../plugins/adf/scripts/lib/suite.mjs'
import { computedDiffers, makeFixture, portCheck, replyBodies } from '../lib/reply-v1.mjs'

const bash = (command) => ({ message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } })
const paths = (command) => replyBodies(bash(command)).map((b) => b.path)

test('a heredoc after a command with a stderr redirect writes the file its own `>` names', () => {
  assert.deepEqual(paths("git log 2>/dev/null | head -5; cd /w; cat > replies/T37-review.json <<'E'\n{}\nE"), ['replies/T37-review.json'])
})

test('the last `>` before the heredoc wins; a redirect after the marker is taken when none comes before', () => {
  assert.deepEqual(paths("echo a > a.txt; cat > b.json <<'E'\n{}\nE"), ['b.json'])
  assert.deepEqual(paths("cat <<'E' > c.json\n{}\nE"), ['c.json'])
  assert.deepEqual(paths("cat >> d.json <<E\n{}\nE"), ['d.json'])
  assert.deepEqual(paths("x &>/dev/null; cat 2>&1 <<'E'\n{}\nE"), [null])
})

test('computedDiffers names a status that only the no-count-line concern changed', () => {
  assert.deepEqual(computedDiffers('impl', { status: 'DONE' }, { status: 'DONE_WITH_CONCERNS', concerns: [{ text: NO_COUNT_LINE, source: 'script' }] }), ['status-computed (DONE -> DONE_WITH_CONCERNS, no-count-line)'])
})

test('portCheck gives a v1 task review acceptance [], and the port accepts it for a task with no item', () => {
  const fixture = makeFixture(1)
  try {
    const out = portCheck('review', JSON.stringify({ role: 'review', verdict: 'pass', findings: [] }), fixture)
    assert.deepEqual(out.errors, [])
    assert.deepEqual([out.converted, out.accepted, out.value.acceptance, out.result.result], [true, true, [], 'clean'])
  } finally {
    fixture.remove()
  }
})
