import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildOrder, checkQuickPlan, checkDepsSummary, checkQuickSummary, GATES, loadSchema, loadSchemaDir, SCHEMA_DIR, validateSchema } from '../lib/schema.mjs'
import { STEPS } from '../lib/archive.mjs'
import { STEPS as RETRO_STEPS } from '../lib/retro-run.mjs'
import { checkRecord } from '../lib/review-state.mjs'
import { CHECKS, REPLACEABLE } from '../lib/verify.mjs'

const artifact = (id, requires = [], extra = {}) => ({ id, generates: `${id}.md`, description: id, requires, ...extra })
const graph = (...artifacts) => ({ name: 'test', version: 1, artifacts })
const dir = mkdtempSync(join(tmpdir(), 'adf-schema-'))

test('the shipped schema loads, and its order puts brainstorm first and review last', () => {
  const schema = loadSchema()
  const order = buildOrder(schema)
  assert.equal(order[0], 'brainstorm')
  assert.equal(order.at(-1), 'review')
  assert.deepEqual(schema.apply.requires, ['plan'])
})

test('a valid graph has no errors', () => {
  assert.deepEqual(validateSchema(graph(artifact('a'), artifact('b', ['a'])), dir), [])
})

test('every structural error is named', () => {
  const errors = validateSchema({ name: '', version: 0, artifacts: [artifact('A'), artifact('b', ['zzz']), artifact('b')] }, dir)
  assert.ok(errors.includes('name is required'))
  assert.ok(errors.includes('version must be a positive integer'))
  assert.ok(errors.some((e) => /"A" is not kebab-case/.test(e)))
  assert.ok(errors.some((e) => /"b" is duplicated/.test(e)))
  assert.ok(errors.some((e) => /unknown artifact "zzz"/.test(e)))
})

test('a cycle is refused', () => {
  assert.deepEqual(validateSchema(graph(artifact('a', ['b']), artifact('b', ['a'])), dir), ['the artifact graph has a cycle'])
})

test('a template, an instruction or an apply block that points at nothing is refused', () => {
  const schema = { ...graph(artifact('a', [], { template: 'a.md', instruction: 'a.md' })), apply: { requires: ['x'] } }
  const errors = validateSchema(schema, dir)
  assert.ok(errors.includes('artifact "a": template templates/a.md does not exist'))
  assert.ok(errors.includes('artifact "a": instruction instructions/a.md does not exist'))
  assert.ok(errors.includes('apply requires unknown artifact "x"'))
})

test('loadSchema throws with every error', () => {
  const bad = mkdtempSync(join(tmpdir(), 'adf-schema-'))
  writeFileSync(join(bad, 'schema.json'), JSON.stringify(graph(artifact('a', ['a']))))
  assert.throws(() => loadSchemaDir(bad), /cycle/)
  mkdirSync(join(bad, 'templates'))
  writeFileSync(join(bad, 'templates', 'a.md'), 'x')
  writeFileSync(join(bad, 'schema.json'), JSON.stringify(graph(artifact('a', [], { template: 'a.md' }))))
  assert.equal(loadSchemaDir(bad).name, 'test')
})

test('guides must name markdown files', () => {
  const bad = { ...artifact('a'), guides: ['../escape.md'] }
  assert.ok(validateSchema(graph(bad), dir).some((e) => /guides must list file names/.test(e)))
  assert.deepEqual(validateSchema(graph({ ...artifact('a'), guides: ['planning.md'] }), dir), [])
})

test('gates must name known checks, once each', () => {
  assert.deepEqual(validateSchema(graph(artifact('a', [], { gates: ['tasks-lint'] })), dir), [])
  assert.ok(validateSchema(graph(artifact('a', [], { gates: ['lint-everything'] })), dir).some((e) => /unknown gate "lint-everything"/.test(e)))
  assert.ok(validateSchema(graph(artifact('a', [], { gates: ['tasks-lint', 'tasks-lint'] })), dir).some((e) => /listed twice/.test(e)))
  assert.ok(validateSchema(graph(artifact('a', [], { gates: 'tasks-lint' })), dir).some((e) => /gates must be an array/.test(e)))
})

test('skippable is a boolean, and the shipped schema lets only specs be skipped with a reason', () => {
  assert.deepEqual(validateSchema(graph(artifact('a', [], { skippable: true })), dir), [])
  assert.ok(validateSchema(graph(artifact('a', [], { skippable: 'yes' })), dir).some((e) => /"a": skippable must be a boolean/.test(e)))
  assert.deepEqual(loadSchema().artifacts.filter((a) => a.skippable).map((a) => a.id), ['specs'])
})

test('optional is a boolean', () => {
  assert.deepEqual(validateSchema(graph(artifact('a', [], { optional: true })), dir), [])
  assert.ok(validateSchema(graph(artifact('a', [], { optional: 'yes' })), dir).some((e) => /"a": optional must be a boolean/.test(e)))
})

test('the shipped schema gates specs, tasks and plan with the checks propose used to run by hand', () => {
  const gates = Object.fromEntries(loadSchema().artifacts.filter((a) => a.gates).map((a) => [a.id, a.gates]))
  assert.deepEqual(gates, {
    proposal: ['scope-sources'],
    specs: ['specs-validate', 'specs-capabilities', 'specs-against-main', 'specs-base'],
    tasks: ['tasks-lint'],
    plan: ['plan-symbols', 'plan-lint']
  })
  const quick = loadSchema('quick').artifacts.flatMap((a) => a.gates ?? [])
  // quick-summary and deps-summary guard no artifact: the end of the change runs them.
  assert.deepEqual([...new Set([...Object.values(gates).flat(), ...quick, 'quick-summary', 'deps-summary'])].sort(), [...GATES].sort())
})

test('full and adf load the core schema, quick loads its own, any other name throws', () => {
  assert.equal(loadSchema('full').name, 'full')
  assert.equal(loadSchema('adf').name, 'full')
  assert.equal(loadSchema().dir, SCHEMA_DIR)
  const quick = loadSchema('quick')
  assert.equal(quick.name, 'quick')
  assert.deepEqual(quick.artifacts.map((a) => [a.id, a.optional ?? false]), [['quick', false], ['specs', true]])
  assert.equal(quick.apply, undefined)
  assert.deepEqual(validateSchema(quick, quick.dir), [])
  assert.throws(() => loadSchema('other'), { message: 'unknown schema "other"; known: full, quick, deps' })
})

test('the deps schema loads and has one artifact deps.md with no gate', () => {
  const deps = loadSchema('deps')
  assert.equal(deps.name, 'deps')
  assert.deepEqual(deps.artifacts.map((a) => a.generates), ['deps.md'])
  assert.deepEqual(deps.artifacts[0].gates, [])
  assert.deepEqual(validateSchema(deps, deps.dir), [])
})

test('checkDepsSummary refuses an empty Summary or Policy', () => {
  assert.equal(checkDepsSummary('## Goal\n\ng\n\n## Policy\n\n<!-- c -->\n\n## Summary\n\n').length, 2)
  assert.equal(checkDepsSummary('## Goal\n\ng\n\n## Policy\n\nruntime High\n\n## Summary\n\n').length, 1)
  assert.deepEqual(checkDepsSummary('## Goal\n\ng\n\n## Policy\n\nruntime High\n\n## Summary\n\ndone\n'), [])
})

const STEP = (n, files = '`a.mjs`') => `${n}. Do it\n   **Files:** ${files}\n   **Check:** run\n`

test('the quick-plan gate refuses four steps and a step with no file', () => {
  const plan = (...steps) => `## Goal\n\ng\n\n## Plan\n\n${steps.join('\n')}\n## Summary\n\n`
  assert.equal(checkQuickPlan(plan(STEP(1), STEP(2), STEP(3))).ok, true)
  const four = checkQuickPlan(plan(STEP(1), STEP(2), STEP(3), STEP(4)))
  assert.equal(four.ok, false)
  assert.match(four.findings[0].message, /4 steps/)
  const bare = checkQuickPlan(plan(STEP(1), '2. No file\n   **Check:** run\n'))
  assert.equal(bare.ok, false)
  assert.match(bare.findings[0].message, /step 2 names no file/)
  assert.equal(checkQuickPlan(plan(STEP(1, '<!-- path -->'))).ok, false)
  assert.equal(checkQuickPlan('## Goal\n\ng\n').ok, false)
  assert.equal(checkQuickPlan(plan()).ok, false)
})

test('the shipped quick template fails both gates until it is written', () => {
  const template = readFileSync(join(loadSchema('quick').dir, 'templates', 'quick.md'), 'utf8')
  assert.equal(checkQuickPlan(template).ok, false)
  assert.equal(checkQuickSummary(template).ok, false)
  assert.equal(checkQuickSummary(`${template}\nFixed it.\n`).ok, true)
})

test('the core text an agent copies from is written in English', () => {
  const root = join(SCHEMA_DIR, '..')
  const files = ['schema', 'skills', 'host'].flatMap((folder) =>
    readdirSync(join(root, folder), { recursive: true }).map((f) => join(root, folder, f)).filter((f) => f.endsWith('.md') || f.endsWith('.json'))
  )
  assert.ok(files.length > 10)
  for (const file of files) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /[Ѐ-ӿ　-〿一-鿿＀-￯]/, file)
  }
})

test('no dispatch-facing text asks for a repository-wide git mutation', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const files = [
    'schema/instructions/apply.md',
    'skills/apply/SKILL.md',
    'schema/instructions/verify.md',
    'skills/verify/SKILL.md',
    'schema/instructions/review.md',
    'skills/review/SKILL.md',
    'schema/instructions/archive.md',
    'skills/archive/SKILL.md',
    'schema/instructions/retro.md',
    'skills/retro/SKILL.md',
    ...readdirSync(join(root, 'agents')).map((f) => `agents/${f}`),
    ...readdirSync(join(root, 'schema', 'prompts')).map((f) => `schema/prompts/${f}`)
  ]
  const unsafe = [/git add (-A|--all|\.)(\s|$|`)/, /git checkout -- /, /git restore\b/, /git stash push/, /git clean\b/]
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const pattern of unsafe) assert.doesNotMatch(text, pattern, `${file} asks for ${pattern}`)
  }
})

// A check exists only when the instruction states it and the template has its section; the
// origin added one to the schema alone and the record had nowhere to put it.
test('the verify instruction and template carry every check, one section each, and the verdict line last', () => {
  const schema = loadSchema()
  const verify = schema.artifacts.find((a) => a.id === 'verify')
  assert.deepEqual([verify.template, verify.instruction, verify.requires], ['verify.md', 'verify.md', ['plan']])
  const instruction = readFileSync(join(SCHEMA_DIR, 'instructions', 'verify.md'), 'utf8')
  const template = readFileSync(join(SCHEMA_DIR, 'templates', 'verify.md'), 'utf8')
  const headings = [...template.matchAll(/^## (.+)$/gm)].map((m) => m[1])
  const dispatched = { c4: 'Design and specs coherence', c8: 'Stale skills' }
  for (const [id, title] of [...Object.entries(CHECKS), ...Object.entries(dispatched)]) {
    assert.equal(headings.filter((h) => h === title).length, 1, `the template has no single section "${title}"`)
    assert.match(instruction, new RegExp(`\`${id}\``), `the instruction does not name ${id}`)
  }
  for (const id of REPLACEABLE) assert.match(instruction, new RegExp(`\| \`${id}\` \|`), `no dispatch writes ${id}`)
  for (const name of ['verify c4', 'verify c8']) assert.match(instruction, new RegExp(`\`${name}\``))
  assert.match(template.trimEnd().split('\n').at(-1), /^Verdict: /)
})

// The review record is written by `review.mjs assemble`, which does not read the template: the
// template documents the record, so its sections must be the ones the script renders, and its
// unfilled verdict line must fail the parser archive reads it with.
test('the review template documents the sections assemble renders, and its unfilled verdict is refused', () => {
  const review = loadSchema().artifacts.find((a) => a.id === 'review')
  assert.deepEqual([review.template, review.instruction, review.requires], ['review.md', 'review.md', ['verify']])
  const template = readFileSync(join(SCHEMA_DIR, 'templates', 'review.md'), 'utf8')
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'review-state.mjs'), 'utf8')
  const rendered = [...source.matchAll(/'## ([^'$]+)'/g)].map((m) => m[1])
  const documented = [...template.matchAll(/^## (.+)$/gm)].map((m) => m[1])
  assert.deepEqual([...new Set(documented)].sort(), [...new Set(rendered)].sort())
  const parsed = checkRecord(template)
  assert.equal(parsed.ok, false)
  assert.equal(parsed.verdict, null)
})

// Archive generates no artifact: its state is the step file, and the ledger it copies is a plain
// file. Its instruction, the schema's `archive` block, carries the rule of every step the script
// runs, and the command drives them through `archive.mjs next`.
test('the archive block points at an instruction naming every archive.mjs step, and archive generates no artifact', () => {
  const schema = loadSchema()
  assert.equal(schema.blocks.archive, 'archive.md')
  assert.deepEqual(schema.artifacts.filter((a) => a.id === 'archive' || /ledger/.test(a.generates)), [])
  const instruction = readFileSync(join(SCHEMA_DIR, 'instructions', 'archive.md'), 'utf8')
  for (const step of STEPS) assert.match(instruction, new RegExp(`^\\s*\\d+\\. \\*\\*\`${step}\``, 'm'), `the instruction gives no rule for ${step}`)
  const command = readFileSync(join(SCHEMA_DIR, '..', 'skills', 'archive', 'SKILL.md'), 'utf8')
  assert.match(command, /^effort: medium$/m)
  assert.match(command, /preflight\.mjs --phase archive/)
  assert.match(command, /archive\.mjs" next --change/)
  assert.match(command, /archive\.mjs" report --change <name> --root <main>/)
  for (const step of STEPS) assert.match(command, new RegExp(`\`${step}\``), `the command names no ${step}`)
})

// Wave 3b: quick step 9 and deps-audit step 11 run the archive preflight before the archive steps,
// as the archive instruction's step 1 states it, so they record an `archive` session too.
test('quick and deps-audit run the archive preflight before archive.mjs next', () => {
  const quick = readFileSync(join(SCHEMA_DIR, '..', 'skills', 'quick', 'SKILL.md'), 'utf8')
  const step9 = quick.slice(quick.indexOf('9. **End the change.**'), quick.indexOf('10. **Report.**'))
  assert.match(step9, /preflight\.mjs" --phase archive --change <name> --root <root>\n\s*node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/archive\.mjs" next --change/)
  const deps = readFileSync(join(SCHEMA_DIR, '..', 'skills', 'deps-audit', 'SKILL.md'), 'utf8')
  const step11 = deps.slice(deps.indexOf('11. **End the change.**')).replace(/\s+/g, ' ')
  assert.match(step11, /Run the archive's preflight and steps as quick step 9 states them, from `preflight\.mjs --phase archive` and `archive\.mjs next`/)
})

// Wave 3b: the deps-audit skill's prose wraps at the file's width, 100; the front matter, the
// shared runtime line, the tables and the code blocks are no prose.
test('every prose line of the deps-audit skill is at most 100 characters', () => {
  const lines = readFileSync(join(SCHEMA_DIR, '..', 'skills', 'deps-audit', 'SKILL.md'), 'utf8').split('\n')
  const end = lines.indexOf('---', 1)
  let fence = false
  const long = []
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) fence = !fence
    else if (!fence && i > end && !/^In a runtime that does not substitute them/.test(line) && !/^\s*\|/.test(line) && line.length > 100) long.push(`${i + 1}: ${line.length}`)
  })
  assert.deepEqual(long, [])
})

// The archive surfaces carry --no-ci and the report lines the script builds after the steps.
test('the archive instruction states --no-ci and every report line; the command points at both', () => {
  const instruction = readFileSync(join(SCHEMA_DIR, 'instructions', 'archive.md'), 'utf8')
  assert.match(instruction, /\*\*`--no-ci`\.\*\*/)
  assert.match(instruction, /`ci: false`/)
  for (const line of ['The window line', 'The corpus lint', 'Removal candidates', 'Hurt signals']) assert.match(instruction, new RegExp(`\\*\\*${line}\\*\\*`), line)
  assert.match(instruction, /`\/adf:retro --change <change>`/)
  assert.match(instruction, /from the states, from git and from\s+the change's metrics record/)
  assert.doesNotMatch(instruction, /from the states alone/)
  const command = readFileSync(join(SCHEMA_DIR, '..', 'skills', 'archive', 'SKILL.md'), 'utf8')
  assert.match(command, /`--no-ci`/)
  assert.match(command, /`\/adf:retro --change`/)
})

// The retrospective generates no artifact: its state is the step file, its output the files under
// .adf/retro/. Its instruction, the schema's `retro` block, carries the rule of every step
// retro.mjs runs, and the command drives them in the same order.
test('the retro block points at an instruction naming every retro.mjs step, and the command runs each in order', () => {
  const schema = loadSchema()
  assert.equal(schema.blocks.retro, 'retro.md')
  assert.deepEqual(schema.artifacts.filter((a) => a.id === 'retro'), [])
  const instruction = readFileSync(join(SCHEMA_DIR, 'instructions', 'retro.md'), 'utf8')
  for (const step of RETRO_STEPS) assert.match(instruction, new RegExp(`^\\s*\\d+\\. \\*\\*\`${step}\``, 'm'), `the instruction gives no rule for ${step}`)
  assert.match(instruction, /writes no debt/)
  assert.match(instruction, /`retro <id>`/)
  const command = readFileSync(join(SCHEMA_DIR, '..', 'skills', 'retro', 'SKILL.md'), 'utf8')
  assert.match(command, /^effort: medium$/m)
  assert.match(command, /schema\/instructions\/retro\.md/)
  const order = RETRO_STEPS.map((step) => command.search(new RegExp(`retro\\.mjs["\`]? ${step}\\b`)))
  assert.ok(order.every((at) => at >= 0), `the command runs no ${RETRO_STEPS[order.indexOf(-1)]}`)
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'the command runs the steps in the script order')
  assert.match(command, /record --id <id> --root <wt>/)
  assert.match(command, /remove --id <id> --root <main>/)
  for (const mode of ['--change <name>', '--from <YYYY-MM-DD> --to <YYYY-MM-DD>']) assert.ok(command.includes(mode), mode)
})
