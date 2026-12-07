// The checks of a plan against the profile, before anything renders or applies: the link type
// of a link step, and the priority of a create row. Pure; the runner throws what they return.

// { fields, priorities } of an issue type's create screen, or null when the profile has no
// screen fields for it (an older profile, or an unknown type).
export function createScreen(facts, typeName) {
  const type = (facts.issueTypes ?? []).find((t) => t.name === typeName)
  if (!type || !Array.isArray(type.fields)) return null
  return { fields: type.fields, priorities: Array.isArray(type.priorities) ? type.priorities : [] }
}

// Null when the row is in another project than the discovered one, or its priority fits its
// create screen; else the reason.
export function priorityError(facts, { project, type, priority }) {
  if (project !== facts.project?.key) return null
  const screen = createScreen(facts, type)
  if (screen === null) return `${type} has no create screen fields in discovered.json; run /adf-jira:setup to refresh the profile`
  if (!screen.fields.includes('priority')) return priority === undefined ? null : `${type} has no priority on its create screen; remove the priority`
  if (priority === undefined) return `${type} takes a priority on its create screen (${screen.priorities.join(', ')}); set one`
  if (!screen.priorities.includes(priority)) return `priority ${priority} is not one of ${screen.priorities.join(', ')} for ${type}`
  return null
}

// Link type errors first, then the priority errors of create rows.
export function planCheckErrors(plan, facts) {
  const errors = []
  const known = (facts.linkTypes ?? []).map((t) => t.name)
  const links = plan.rows.flatMap((row) => row.steps.filter((s) => s.link !== undefined).map((s) => s.link))
  if (links.length > 0 && known.length === 0) {
    errors.push(Array.isArray(facts.linkTypes)
      ? 'the plan has a link step, but the instance has no link types (issue linking may be disabled); run /adf-jira:setup to refresh the profile'
      : 'the plan has a link step, but discovered.json has no link types; run /adf-jira:setup to refresh the profile')
  } else {
    for (const name of new Set(links.map((l) => l.type))) {
      if (!known.includes(name)) errors.push(`link type "${name}" is not in discovered.json (${known.join(', ')})`)
    }
  }
  for (const row of plan.rows) {
    for (const step of row.steps) {
      const fields = step.create?.fields
      if (fields === undefined) continue
      const error = priorityError(facts, {
        project: fields.project?.key ?? row.project,
        type: fields.issuetype?.name,
        priority: fields.priority?.name
      })
      if (error !== null) errors.push(error)
    }
  }
  return errors
}
