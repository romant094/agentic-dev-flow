// Semver 2.0 precedence, and the one question the plan asks of OSV ranges: the lowest fixed
// version above an installed one.
export function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v).trim())
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.') : [] } : null
}

const cmpId = (a, b) => {
  const na = /^\d+$/.test(a)
  const nb = /^\d+$/.test(b)
  if (na && nb) return Math.sign(+a - +b)
  if (na !== nb) return na ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

export function compare(a, b) {
  const x = parse(a)
  const y = parse(b)
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return Math.sign(x[k] - y[k])
  if (!x.pre.length || !y.pre.length) return x.pre.length ? -1 : y.pre.length ? 1 : 0
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    if (x.pre[i] === undefined) return -1
    if (y.pre[i] === undefined) return 1
    const c = cmpId(x.pre[i], y.pre[i])
    if (c) return c
  }
  return 0
}

export function kindOf(from, to) {
  const a = parse(from)
  const b = parse(to)
  if (b.major > a.major) return 'major'
  if (a.major === 0 && b.minor > a.minor) return 'major'
  // A caret range pins 0.0.x: a patch step there is a major one.
  if (a.major === 0 && a.minor === 0 && b.patch > a.patch) return 'major'
  return b.minor > a.minor ? 'minor' : 'patch'
}

export function lowestFixed(installed, events) {
  let start = null
  for (const e of events) {
    if (e.introduced !== undefined) start = e.introduced
    const end = e.fixed ?? e.last_affected
    if (end === undefined || start === null) continue
    const inside = (start === '0' || compare(installed, start) >= 0) && compare(installed, end) < (e.fixed ? 0 : 1)
    if (inside) return e.fixed ?? null
    start = null
  }
  return null
}
