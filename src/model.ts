export interface Asset {
  id: string
  name: string
  path: string
  width: number
  height: number
}

export interface Slot {
  id: string
  assetId: string | null
  x: number
  y: number
  w: number
  h: number
  rotation: number
  zoom: number
  panX: number
  panY: number
  locked: boolean
}

export interface Layout {
  id: string
  name: string
  pieces: number
  widthCm: number
  heightCm: number
  borderMm: number
  borderColor: string
  slots: Slot[]
}

export interface Project {
  version: 1
  assets: Asset[]
  layouts: Layout[]
}

export const presets = [
  { pieces: 49, widthCm: 18, heightCm: 18 },
  { pieces: 100, widthCm: 49, heightCm: 36 },
  { pieces: 200, widthCm: 49, heightCm: 36 },
  { pieces: 500, widthCm: 49, heightCm: 36 },
  { pieces: 1000, widthCm: 70, heightCm: 50 },
  { pieces: 2000, widthCm: 98, heightCm: 75 },
]

export const customPuzzleSize = 0

export function setCustomDimension(layout: Layout, axis: 'widthCm' | 'heightCm', value: number): 'invalid' | 'locked' | null {
  if (!Number.isFinite(value) || value < 1 || value > 200) return 'invalid'
  if (value !== layout[axis] && layout.slots.some((item) => item.locked)) return 'locked'
  layout[axis] = value
  return null
}

export function newLayout(): Layout {
  return {
    id: crypto.randomUUID(), name: 'Layout 1', ...presets[0]!,
    borderMm: 2, borderColor: '#ffffff', slots: [],
  }
}

export function duplicateLayout(layout: Layout, layouts: readonly Layout[]): Layout {
  const base = `${layout.name || 'Untitled layout'} copy`
  const names = new Set(layouts.map((item) => item.name))
  let name = base
  for (let suffix = 2; names.has(name); suffix++) name = `${base} ${suffix}`
  return {
    ...layout, id: crypto.randomUUID(), name,
    slots: layout.slots.map((item) => ({ ...item, id: crypto.randomUUID() })),
  }
}

export function newProject(): Project {
  return { version: 1, assets: [], layouts: [newLayout()] }
}

export function findUnusedAsset(assets: Asset[], used: ReadonlySet<string>, currentId: string | null, direction: -1 | 1): Asset | undefined {
  const current = assets.findIndex((asset) => asset.id === currentId)
  const start = current < 0 && direction === -1 ? 0 : current
  for (let offset = 1; offset <= assets.length; offset++) {
    const index = (start + direction * offset + assets.length) % assets.length
    const asset = assets[index]!
    if (!used.has(asset.id)) return asset
  }
  return undefined
}

function slot(asset: Asset, x: number, y: number, w: number, h: number): Slot {
  return { id: crypto.randomUUID(), assetId: asset.id, x, y, w, h,
    rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false }
}

// Minimize total logarithmic aspect-ratio distortion over all possible row counts.
export function generateGrid(assets: Asset[], width: number, height: number): Slot[] {
  if (!assets.length) return []
  let bestRows = 1
  let bestScore = Infinity
  for (let rows = 1; rows <= assets.length; rows++) {
    let score = 0
    let index = 0
    for (let row = 0; row < rows; row++) {
      const count = Math.floor(assets.length / rows) + (row < assets.length % rows ? 1 : 0)
      const ratio = width * rows / (height * count)
      for (let col = 0; col < count; col++) {
        const asset = assets[index++]!
        score += Math.abs(Math.log(ratio / (asset.width / asset.height)))
      }
    }
    if (score < bestScore) { bestScore = score; bestRows = rows }
  }
  const slots: Slot[] = []
  let index = 0
  for (let row = 0; row < bestRows; row++) {
    const count = Math.floor(assets.length / bestRows) + (row < assets.length % bestRows ? 1 : 0)
    for (let col = 0; col < count; col++) {
      slots.push(slot(assets[index++]!, col / count, row / bestRows, 1 / count, 1 / bestRows))
    }
  }
  return slots
}

// Choose each partition by minimizing aspect-ratio distortion for both groups.
export function generateMixed(assets: Asset[], width: number, height: number): Slot[] {
  const result: Slot[] = []
  function split(items: Asset[], x: number, y: number, w: number, h: number) {
    if (!items.length) return
    if (items.length === 1) { result.push(slot(items[0]!, x, y, w, h)); return }
    let best = Infinity
    let cut = 1
    let horizontal = true
    const minCut = Math.max(1, Math.floor(items.length / 4))
    const maxCut = Math.min(items.length - 1, Math.ceil(items.length * 3 / 4))
    for (let candidate = minCut; candidate <= maxCut; candidate++) {
      const fraction = candidate / items.length
      for (const across of [true, false]) {
        const firstRatio = width * w * (across ? fraction : 1) / (height * h * (across ? 1 : fraction))
        const secondRatio = width * w * (across ? 1 - fraction : 1) / (height * h * (across ? 1 : 1 - fraction))
        let score = 0
        for (let i = 0; i < items.length; i++) {
          const item = items[i]!
          score += Math.abs(Math.log((i < candidate ? firstRatio : secondRatio) / (item.width / item.height)))
        }
        if (score < best) { best = score; cut = candidate; horizontal = across }
      }
    }
    const fraction = cut / items.length
    if (horizontal) {
      split(items.slice(0, cut), x, y, w * fraction, h)
      split(items.slice(cut), x + w * fraction, y, w * (1 - fraction), h)
    } else {
      split(items.slice(0, cut), x, y, w, h * fraction)
      split(items.slice(cut), x, y + h * fraction, w, h * (1 - fraction))
    }
  }
  split(assets, 0, 0, 1, 1)
  return result
}

export function addPhotosToLayout(layout: Layout, assets: Asset[], added: Asset[], arrangement: 'grid' | 'mixed'): Slot[] | string {
  const used = new Set(layout.slots.flatMap((item) => item.assetId ? [item.assetId] : []))
  const additions = added.filter((item) => !used.has(item.id))
  if (!additions.length) return 'Select photos not already used in this layout.'
  const existing = layout.slots.map((item) => ({ ...item }))
  const slots = [...existing, ...additions.map((item) => slot(item, 0, 0, 1, 1))]
  const assetsById = new Map(assets.map((item) => [item.id, item]))
  const input = slots.map((item) => {
    const photo = item.assetId ? assetsById.get(item.assetId) : undefined
    return {
      id: item.id, name: '', path: '',
      width: item.locked || !photo ? item.w * layout.widthCm : photo.width,
      height: item.locked || !photo ? item.h * layout.heightCm : photo.height,
    }
  })
  const ratios = new Map(existing.filter((item) => item.locked).map((item) => [item.id, item.w / item.h]))
  const generators = arrangement === 'grid' ? [generateGrid, generateMixed] : [generateMixed, generateGrid]
  let best: Slot[] | undefined
  let bestSpread = Infinity
  for (const generate of generators) {
    const geometry = generate(input, layout.widthCm, layout.heightCm)
    const candidate = slots.map((item, index) => {
      const { x, y, w, h } = geometry[index]!
      return { ...item, x, y, w, h }
    })
    const locked = candidate.find((item) => item.locked)
    if (!locked) return candidate
    const error = resizeTiling(locked, candidate, { ratio: ratios.get(locked.id)! }, ratios)
    if (error) {
      if (error !== NO_TILING_FIT) return error
      continue
    }
    const areas = candidate.map((item) => item.w * item.h)
    const spread = Math.max(...areas) / Math.min(...areas)
    if (spread < bestSpread) { best = candidate; bestSpread = spread }
  }
  if (best) return best
  return 'Could not add photos while preserving the locked aspect ratios. Unlock slots and try again.'
}

export function imageGeometry(slot: Slot, asset: Asset, width: number, height: number) {
  const angle = slot.rotation * Math.PI / 180
  const cos = Math.abs(Math.cos(angle))
  const sin = Math.abs(Math.sin(angle))
  const scale = Math.max((width * cos + height * sin) / asset.width,
    (width * sin + height * cos) / asset.height) * Math.max(1, slot.zoom)
  const panLimitX = Math.max(0, (asset.width - (width * cos + height * sin) / scale) / 2)
  const panLimitY = Math.max(0, (asset.height - (width * sin + height * cos) / scale) / 2)
  return { angle, scale, panLimitX, panLimitY }
}

export function swapSlotImages(first: Slot, second: Slot): void {
  for (const key of ['assetId', 'zoom', 'rotation', 'panX', 'panY'] as const) {
    if (key === 'assetId') [first.assetId, second.assetId] = [second.assetId, first.assetId]
    else [first[key], second[key]] = [second[key], first[key]]
  }
}

export function splitSlot(slot: Slot, direction: 'right' | 'below'): Slot {
  const horizontal = direction === 'right'
  const width = horizontal ? slot.w / 2 : slot.w
  const height = horizontal ? slot.h : slot.h / 2
  const empty: Slot = {
    id: crypto.randomUUID(), assetId: null,
    x: horizontal ? slot.x + width : slot.x, y: horizontal ? slot.y : slot.y + height,
    w: width, h: height, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false,
  }
  slot.w = width
  slot.h = height
  return empty
}

export function snapPosition(position: number, offsets: number[], slots: Slot[], selectedId: string,
  axis: 'x' | 'y', tolerance: number, min: number, max: number): { position: number; guide: number } | null {
  const size = axis === 'x' ? 'w' : 'h'
  const targets = [0, 1]
  for (const other of slots) {
    if (other.id !== selectedId) targets.push(other[axis], other[axis] + other[size])
  }
  let best: { position: number; guide: number } | null = null
  let distance = tolerance
  for (const offset of offsets) {
    for (const target of targets) {
      const snapped = target - offset
      const difference = Math.abs(snapped - position)
      if (snapped >= min && snapped <= max && difference <= distance) {
        best = { position: snapped, guide: target }
        distance = difference
      }
    }
  }
  return best
}

export function resizeSlot(slot: Slot, slots: Slot[], axis: 'w' | 'h', value: number, mode: 'neighbors' | 'free', edge?: 'start' | 'end'): string | null {
  if (!Number.isFinite(value)) return 'Enter a valid size.'
  const old = slot[axis]
  const position = axis === 'w' ? 'x' : 'y'
  if (mode === 'free') {
    const anchor = slot[position] + old
    let next = Math.max(0.01, Math.min(edge === 'start' ? anchor : 1 - slot[position], value))
    if (slot.locked) {
      const other = axis === 'w' ? 'h' : 'w'
      const otherPosition = axis === 'w' ? 'y' : 'x'
      next = Math.min(next, old * (1 - slot[otherPosition]) / slot[other])
      slot[other] *= next / old
    }
    slot[axis] = next
    if (edge === 'start') slot[position] = anchor - next
    return null
  }
  return resizeTiling(slot, slots, { axis, value, edge })
}

export function setSlotAspectRatio(slot: Slot, slots: Slot[], ratio: number, widthCm: number, heightCm: number, mode: 'neighbors' | 'free'): string | null {
  if (!Number.isFinite(ratio) || ratio <= 0 || !Number.isFinite(widthCm) || widthCm <= 0
    || !Number.isFinite(heightCm) || heightCm <= 0) return 'Enter a valid aspect ratio and canvas size.'
  const normalizedRatio = ratio * heightCm / widthCm
  if (mode === 'neighbors') {
    const request = { ratio: normalizedRatio }
    const error = resizeTiling(slot, slots, request)
    if (error !== NO_TILING_FIT || slots.length < 2) return error

    const lockedRatios = new Map(slots.filter((item) => item.locked).map((item) => [item.id, item.w / item.h]))
    const selectedIndex = slots.indexOf(slot)
    for (const across of [true, false]) {
      const candidates = slots.map((item) => ({ ...item }))
      const selected = candidates[selectedIndex]!
      Object.assign(selected, across
        ? { x: 0, y: 0, w: 0.5, h: 1 }
        : { x: 0, y: 0, w: 1, h: 0.5 })
      const others = candidates.filter((item) => item !== selected)
      for (const [index, item] of others.entries()) {
        Object.assign(item, across
          ? { x: 0.5, y: index / others.length, w: 0.5, h: 1 / others.length }
          : { x: index / others.length, y: 0.5, w: 1 / others.length, h: 0.5 })
      }
      const reflowError = resizeTiling(selected, candidates, request, lockedRatios)
      if (!reflowError) {
        for (const [index, item] of slots.entries()) Object.assign(item, candidates[index])
        return null
      }
      if (reflowError !== NO_TILING_FIT) return reflowError
    }
    return error
  }
  const width = Math.min(slot.w, (1 - slot.y) * normalizedRatio)
  const height = width / normalizedRatio
  if (width < 0.01 || height < 0.01) return 'This ratio does not fit at the slot’s current position.'
  slot.w = width
  slot.h = height
  return null
}
import { NO_TILING_FIT, resizeTiling } from './resize.ts'

