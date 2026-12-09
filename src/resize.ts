import solver, { type Model } from 'javascript-lp-solver'
import type { Slot } from './model.ts'

type Bound = { min?: number; max?: number; equal?: number }
type Terms = [string, number][]
type Edge = 'start' | 'end'
type ResizeRequest = { axis: 'w' | 'h'; value: number; edge?: Edge } | { ratio: number }
const epsilon = 1e-7
export const NO_TILING_FIT = 'Could not fit this size or aspect ratio with the locked slots. Try free resize to allow gaps or overlaps.'

function solve(model: Model): Record<string, unknown> & { feasible: boolean } {
  const result = solver.Solve(model)
  if (!result || typeof result !== 'object' || !('feasible' in result)) {
    throw new Error('The layout solver returned an invalid result.')
  }
  const feasible = result.feasible
  if (typeof feasible !== 'boolean') throw new Error('The layout solver returned an invalid result.')
  return { ...result, feasible }
}

// Keep each existing shared boundary together while allowing all other
// boundaries to move. Locked ratios are linear constraints on their edges.
export function resizeTiling(slot: Slot, slots: Slot[], request: ResizeRequest, lockedRatios?: ReadonlyMap<string, number>): string | null {
  const area = slots.reduce((sum, item) => sum + item.w * item.h, 0)
  const parent = Array.from({ length: slots.length * 4 }, (_, i) => i)
  const corners: [number, number, number, number][] = []
  const separated: { x: [number, number] | null; y: [number, number] | null }[] = []
  let hasOverlaps = false
  const root = (i: number): number => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]! }
    return i
  }
  const join = (a: number, b: number) => { parent[root(a)] = root(b) }
  for (let i = 0; i < slots.length; i++) {
    const a = slots[i]!
    for (let j = i + 1; j < slots.length; j++) {
      const b = slots[j]!
      const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
      const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
      if (overlapX > epsilon && overlapY > epsilon) hasOverlaps = true
      const x: [number, number] | null = overlapX < -epsilon
        ? (a.x < b.x ? [i * 4 + 1, j * 4] : [j * 4 + 1, i * 4]) : null
      const y: [number, number] | null = overlapY < -epsilon
        ? (a.y < b.y ? [i * 4 + 3, j * 4 + 2] : [j * 4 + 3, i * 4 + 2]) : null
      if (x || y) separated.push({ x, y })
      if (Math.abs(overlapX) <= epsilon && Math.abs(overlapY) <= epsilon) {
        corners.push([
          a.x < b.x ? i * 4 + 1 : j * 4 + 1, a.x < b.x ? j * 4 : i * 4,
          a.y < b.y ? i * 4 + 3 : j * 4 + 3, a.y < b.y ? j * 4 + 2 : i * 4 + 2,
        ])
      }
      if (overlapY > epsilon) {
        if (Math.abs(a.x + a.w - b.x) < epsilon) join(i * 4 + 1, j * 4)
        if (Math.abs(b.x + b.w - a.x) < epsilon) join(j * 4 + 1, i * 4)
      }
      if (overlapX > epsilon) {
        if (Math.abs(a.y + a.h - b.y) < epsilon) join(i * 4 + 3, j * 4 + 2)
        if (Math.abs(b.y + b.h - a.y) < epsilon) join(j * 4 + 3, i * 4 + 2)
      }
    }
  }
  const tiled = Math.abs(area - 1) <= epsilon && !hasOverlaps
  const model: Model = { optimize: 'cost', opType: 'min', constraints: {}, variables: {} }
  const coordinates = new Map<string, number>()
  const variable = (index: number) => `e${root(index)}`
  const constraint = (name: string, bound: Bound, terms: Terms) => {
    model.constraints[name] = bound
    for (const [id, coefficient] of terms) {
      const entry = model.variables[id] ??= {}
      entry[name] = (entry[name] ?? 0) + coefficient
    }
  }
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i]!
    const names = [0, 1, 2, 3].map((side) => variable(i * 4 + side))
    const values = [s.x, s.x + s.w, s.y, s.y + s.h]
    for (let side = 0; side < 4; side++) {
      const name = names[side]!
      const existing = coordinates.get(name)
      if (existing !== undefined && Math.abs(existing - values[side]!) > epsilon) {
        return 'The layout has inconsistent shared edges.'
      }
      coordinates.set(name, values[side]!)
      if (tiled && (Math.abs(values[side]!) < epsilon || Math.abs(values[side]! - 1) < epsilon)) {
        constraint(`border${i}_${side}`, { equal: values[side]! < 0.5 ? 0 : 1 }, [[name, 1]])
      }
    }
    constraint(`width${i}`, { min: Math.min(0.01, s.w) }, [[names[1]!, 1], [names[0]!, -1]])
    constraint(`height${i}`, { min: Math.min(0.01, s.h) }, [[names[3]!, 1], [names[2]!, -1]])
    if (s.locked && (s !== slot || !('ratio' in request))) {
      const ratio = lockedRatios?.get(s.id) ?? s.w / s.h
      constraint(`ratio${i}`, { equal: 0 }, [
        [names[1]!, 1], [names[0]!, -1], [names[3]!, -ratio], [names[2]!, ratio],
      ])
    }
  }
  // At a four-way junction, keep separation perpendicular to the edit so
  // boundaries in the edited direction can move independently.
  const separateHorizontally = 'axis' in request ? request.axis === 'h' : request.ratio < slot.w / slot.h
  if (!tiled) {
    for (const [i, pair] of separated.entries()) {
      const edges = (separateHorizontally ? pair.x ?? pair.y : pair.y ?? pair.x)!
      constraint(`separation${i}`, { max: 0 }, [[variable(edges[0]), 1], [variable(edges[1]), -1]])
    }
  }
  for (let i = 0; i < corners.length; i++) {
    const [left, right, top, bottom] = corners[i]!
    if (separateHorizontally) {
      constraint(`cornerX${i}`, { max: 0 }, [[variable(left), 1], [variable(right), -1]])
    } else {
      constraint(`cornerY${i}`, { max: 0 }, [[variable(top), 1], [variable(bottom), -1]])
    }
  }
  for (const name of coordinates.keys()) constraint(`limit_${name}`, { max: 1 }, [[name, 1]])
  const index = slots.indexOf(slot)
  if (index < 0) return 'Selected slot is no longer in the layout.'
  const number = (result: ReturnType<typeof solve>, key: string): number => {
    const n = result[key]
    return typeof n === 'number' ? n : 0
  }
  if ('ratio' in request) {
    constraint('requested_ratio', { equal: 0 }, [
      [variable(index * 4 + 1), 1], [variable(index * 4), -1],
      [variable(index * 4 + 3), -request.ratio], [variable(index * 4 + 2), request.ratio],
    ])
  } else {
    const { axis, value, edge } = request
    const start = variable(index * 4 + (axis === 'w' ? 0 : 2))
    const end = variable(index * 4 + (axis === 'w' ? 1 : 3))
    const originalStart = axis === 'w' ? slot.x : slot.y
    const originalEnd = originalStart + slot[axis]
    if (edge) constraint('anchor', { equal: edge === 'start' ? originalEnd : originalStart }, [[edge === 'start' ? end : start, 1]])
    const requested = Math.max(0.01, Math.min(1, value))
    constraint('requested', { equal: requested }, [[end, 1], [start, -1], ['over', -1], ['under', 1]])
    model.variables.over!.cost = 1
    model.variables.under!.cost = 1
    let first: ReturnType<typeof solve>
    try { first = solve(model) } catch (error) { return `Cannot solve the layout: ${String(error)}` }
    if (!first.feasible) return 'No valid resize can preserve the layout and locked ratios.'
    const actual = number(first, end) - number(first, start)
    constraint('best_size', { equal: Math.abs(actual - requested) < epsilon ? requested : actual }, [[end, 1], [start, -1]])
    model.variables.over!.cost = 0
    model.variables.under!.cost = 0
  }
  for (const [name, original] of coordinates) {
    const plus = `plus_${name}`, minus = `minus_${name}`
    constraint(`movement_${name}`, { equal: original }, [[name, 1], [plus, -1], [minus, 1]])
    model.variables[plus]!.cost = 1
    model.variables[minus]!.cost = 1
  }
  let best: ReturnType<typeof solve>
  try { best = solve(model) } catch (error) { return `Cannot solve the layout: ${String(error)}` }
  if (!best.feasible) return NO_TILING_FIT
  const coordinate = (name: string) => {
    const n = number(best, name)
    if (Math.abs(n) < epsilon) return 0
    if (Math.abs(n - 1) < epsilon) return 1
    return n
  }
  const next = slots.map((s, i) => {
    const x = coordinate(variable(i * 4))
    const right = coordinate(variable(i * 4 + 1))
    const y = coordinate(variable(i * 4 + 2))
    const bottom = coordinate(variable(i * 4 + 3))
    return { ...s, x, y, w: right - x, h: bottom - y }
  })
  const newArea = next.reduce((sum, s) => sum + s.w * s.h, 0)
  const overlaps = next.some((a, i) => next.slice(i + 1).some((b) =>
    Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > epsilon
    && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > epsilon))
  if ((tiled && (Math.abs(newArea - 1) > epsilon || overlaps)) || next.some((s, i) => s.x < -epsilon || s.y < -epsilon || s.x + s.w > 1 + epsilon
    || s.y + s.h > 1 + epsilon || s.w <= 0 || s.h <= 0
    || (s.locked && (slots[i] !== slot || !('ratio' in request))
      && Math.abs(s.w - s.h * (lockedRatios?.get(s.id) ?? slots[i]!.w / slots[i]!.h)) > epsilon))
    || ('ratio' in request && Math.abs(next[index]!.w - request.ratio * next[index]!.h) > epsilon)) {
    return 'The resize could not preserve the layout constraints.'
  }
  for (let i = 0; i < slots.length; i++) Object.assign(slots[i]!, next[i])
  return null
}
