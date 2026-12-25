// The routes the flow takes between the statuses a project chose, checked on the workflow of each
// issue type: `start` (initial to start), `handoff` (start to hand-off) and `return` (a partial
// issue, start back to initial, never through the hand-off status, as lib/tracker.mjs moves it).
//
// Discovery samples existing issues, so a status no issue of a type sits in has unknown
// transitions. A route's state says how much the record proves:
//   verified     every hop was seen
//   conditional  every hop was seen, and Jira marks one conditional: another account may lack it
//   blocked      a hop requires a field, which the plugin never fills
//   unverified   the route would cross an unsampled status
//   none         the sampled workflow has no route
//   missing      the type does not have one of the two statuses
// This is a report. The tracker plans a move on `workflow`, the graph of all types together, so it can
// plan a route that this report calls none or missing for a type; Jira then refuses the hop.
import { solvePath } from './paths.mjs'

const LEGS = [
  { route: 'start', from: 'initial', to: 'start' },
  { route: 'handoff', from: 'start', to: 'handoff' },
  { route: 'return', from: 'start', to: 'initial', avoid: 'handoff' }
]
const TITLES = { start: 'start', handoff: 'hand-off', return: 'return of a partial issue' }

function checkRoute(record, from, to, avoid) {
  const lacks = [from, to].filter((s) => !(s in record.workflow))
  if (lacks.length > 0) return { state: 'missing', detail: `this type has no status ${lacks.map((s) => `"${s}"`).join(', ')}` }
  const path = solvePath(record.workflow, from, to, record.unsampledStatuses.map((u) => u.status), avoid)
  if (path.kind === 'unknown') return { state: 'unverified', detail: `no issue of this type to sample in: ${path.unsampled.join(', ')}` }
  if (path.kind === 'unreachable') return { state: 'none', detail: 'the discovered workflow has no route' }
  const via = path.transitions.map((t) => t.name).join(', ') || 'already there'
  const demanding = path.transitions.find((t) => t.requiredFields.length > 0)
  if (demanding) return { state: 'blocked', detail: `"${demanding.name}" requires ${demanding.requiredFields.join(', ')}` }
  return { state: path.transitions.some((t) => t.conditional) ? 'conditional' : 'verified', detail: via }
}

// [{ type, route, from, to, state, detail }], the types in the profile's order.
export function checkRoutes(facts, statuses) {
  return Object.entries(facts.workflowByType).flatMap(([type, record]) =>
    LEGS.filter((leg) => statuses[leg.from] && statuses[leg.to]).map((leg) => {
      const [from, to] = [statuses[leg.from], statuses[leg.to]]
      return { type, route: leg.route, from, to, ...checkRoute(record, from, to, leg.avoid && statuses[leg.avoid] ? [statuses[leg.avoid]] : []) }
    })
  )
}

export const routeLines = (routes) => routes.map((r) => `${r.type}: ${TITLES[r.route]} "${r.from}" → "${r.to}": ${r.state} (${r.detail})`)
