// The developer's version changes against the versions Jira holds now. The changes are checked
// in order, each against the versions as the earlier ones leave them, and the changes to one
// version merge into one row with one step. Pure: the caller reads the versions and writes the plan.
export const DATE = /^\d{4}-\d{2}-\d{2}$/
const KINDS = ['create', 'rename', 'dates', 'release']
const FIELDS = { create: ['name', 'startDate', 'releaseDate'], rename: ['name', 'to'], dates: ['name', 'startDate', 'releaseDate'], release: ['name', 'date', 'moveUnfixedTo'] }
const TOP = ['version', 'project', 'changes']

export const projectError = (project, allowlist) =>
  `project ${String(project)} is not in the allowlist (${allowlist.join(', ')})`

const isDate = (value) => typeof value === 'string' && DATE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value)
const isName = (value) => typeof value === 'string' && value.trim() !== ''
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// The errors in the shape of the intent: the file's own fields, one kind per change, the types
// of the values and the YYYY-MM-DD dates. Needs no Jira.
export function intentErrors(intent) {
  if (!isObject(intent)) return ['the changes file is not an object']
  const errors = []
  for (const key of Object.keys(intent)) if (!TOP.includes(key)) errors.push(`unknown key ${key}; the file takes ${TOP.join(', ')}`)
  if (intent.version !== 1) errors.push(`unsupported version ${String(intent.version)}; expected 1`)
  if (!isName(intent.project)) errors.push('project is missing')
  if (!Array.isArray(intent.changes) || intent.changes.length === 0) {
    errors.push('changes must be a non-empty array')
    return errors
  }
  intent.changes.forEach((change, i) => {
    const at = `change ${i + 1}`
    const kinds = isObject(change) ? Object.keys(change) : []
    if (kinds.length !== 1 || !KINDS.includes(kinds[0])) {
      errors.push(`${at} must hold exactly one of ${KINDS.join(', ')}`)
      return
    }
    const kind = kinds[0]
    const body = change[kind]
    if (!isObject(body)) {
      errors.push(`${at} (${kind}) must be an object`)
      return
    }
    for (const key of Object.keys(body)) if (!FIELDS[kind].includes(key)) errors.push(`${at} (${kind}) has unknown key ${key}; it takes ${FIELDS[kind].join(', ')}`)
    if (!isName(body.name)) errors.push(`${at} (${kind}) needs a name`)
    if (kind === 'rename' && !isName(body.to)) errors.push(`${at} (rename) needs a "to" name`)
    if (kind === 'release' && body.moveUnfixedTo !== undefined && !isName(body.moveUnfixedTo)) errors.push(`${at} (release) moveUnfixedTo must be a version name`)
    if (kind === 'release' && !isDate(body.date)) errors.push(`${at} (release) date must be YYYY-MM-DD`)
    if (kind === 'dates' && body.startDate === undefined && body.releaseDate === undefined) errors.push(`${at} (dates) needs startDate or releaseDate`)
    for (const field of ['startDate', 'releaseDate']) {
      if (kind !== 'release' && body[field] !== undefined && !isDate(body[field])) errors.push(`${at} (${kind}) ${field} must be YYYY-MM-DD`)
    }
  })
  return errors
}

// `versions` as Jira returns them (id, name, released, self, dates). Returns every error at
// once, and the rows when there is none.
export function checkChanges(intent, versions, allowlist) {
  const errors = intentErrors(intent)
  if (errors.length > 0) return { errors, rows: [] }
  const project = intent.project
  if (!allowlist.includes(project)) errors.push(projectError(project, allowlist))

  // The versions by their current name; a rename moves an entry to its new name.
  const state = new Map(versions.map((v) => [v.name, { name: v.name, was: v.name, wasReleased: v.released === true, id: v.id, self: v.self, released: v.released === true, created: false, row: null }]))
  const rows = []
  // The names held now, and the moves checked after all changes: a target a later change releases.
  const heldNow = new Set(versions.map((v) => v.name))
  const moves = []
  const rowOf = (entry) => {
    if (entry.row === null) {
      entry.row = entry.created
        ? { key: entry.name, project, summary: '', steps: [{ version: { action: 'create', fields: { name: entry.name, project } } }], state: 'pending' }
        : { key: entry.was, project, summary: '', expect: { name: entry.was, released: entry.wasReleased }, steps: [{ version: { action: 'update', id: entry.id, fields: {} } }], state: 'pending' }
      rows.push(entry.row)
    }
    return entry.row
  }
  const touch = (entry, fields, text) => {
    const row = rowOf(entry)
    Object.assign(row.steps[0].version.fields, fields)
    row.summary = row.summary === '' ? text : `${row.summary}; ${text}`
  }

  intent.changes.forEach((change, i) => {
    const at = `change ${i + 1}`
    const kind = Object.keys(change)[0]
    const body = change[kind]
    const entry = state.get(body.name)
    if (kind === 'create') {
      if (entry !== undefined) {
        errors.push(`${at}: version ${body.name} already exists`)
        return
      }
      const fresh = { name: body.name, was: body.name, wasReleased: false, released: false, created: true, row: null }
      state.set(body.name, fresh)
      const fields = { name: body.name, project, ...(body.startDate === undefined ? {} : { startDate: body.startDate }), ...(body.releaseDate === undefined ? {} : { releaseDate: body.releaseDate }) }
      const row = rowOf(fresh)
      row.steps[0].version.fields = fields
      row.summary = `create${body.startDate === undefined ? '' : `, startDate ${body.startDate}`}${body.releaseDate === undefined ? '' : `, releaseDate ${body.releaseDate}`}`
      return
    }
    if (entry === undefined) {
      errors.push(`${at}: version ${body.name} does not exist`)
      return
    }
    if (kind === 'rename') {
      if (heldNow.has(body.to)) {
        errors.push(`${at}: cannot rename ${body.name} to ${body.to}: another version holds that name now, even if an earlier change frees it; rename to it in a later plan`)
        return
      }
      if (state.has(body.to)) {
        errors.push(`${at}: cannot rename ${body.name} to ${body.to}: that version exists`)
        return
      }
      state.delete(body.name)
      entry.name = body.to
      state.set(body.to, entry)
      touch(entry, { name: body.to }, `rename to ${body.to}`)
      if (entry.created) entry.row.key = body.to
      return
    }
    if (kind === 'dates') {
      const fields = { ...(body.startDate === undefined ? {} : { startDate: body.startDate }), ...(body.releaseDate === undefined ? {} : { releaseDate: body.releaseDate }) }
      touch(entry, fields, Object.entries(fields).map(([k, v]) => `${k} ${v}`).join(', '))
      return
    }
    // release
    if (entry.created) {
      errors.push(`${at}: version ${body.name} is created in this plan; create it in an earlier plan first, then release it`)
      return
    }
    if (entry.released) {
      errors.push(`${at}: version ${body.name} is already released`)
      return
    }
    const fields = { released: true, releaseDate: body.date }
    let text = `release on ${body.date}`
    if (body.moveUnfixedTo !== undefined) {
      const target = state.get(body.moveUnfixedTo)
      const refusal =
        target === undefined ? 'does not exist'
        : target.created ? 'is created in this plan; create it in an earlier plan first'
        : target === entry ? 'is the version being released'
        : target.released ? 'is released'
        : null
      if (refusal !== null) {
        errors.push(`${at}: moveUnfixedTo ${body.moveUnfixedTo} ${refusal}`)
        return
      }
      fields.moveUnfixedIssuesTo = target.self
      moves.push({ at, target })
      text += `, unresolved issues to ${body.moveUnfixedTo}`
    }
    entry.released = true
    touch(entry, fields, text)
  })

  for (const { at, target } of moves) {
    if (target.released) errors.push(`${at}: moveUnfixedTo ${target.name} is released by another change of this plan; release it in a later plan`)
  }
  return errors.length > 0 ? { errors, rows: [] } : { errors, rows }
}

// The versions as `list` prints them.
export const listed = (versions) =>
  versions.map((v) => ({ id: v.id, name: v.name, released: v.released === true, archived: v.archived === true, startDate: v.startDate ?? null, releaseDate: v.releaseDate ?? null }))
