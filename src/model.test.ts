import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { addPhotosToLayout, customPuzzleSize, duplicateLayout, findUnusedAsset, generateGrid, generateMixed, imageGeometry, newLayout, resizeSlot, setCustomDimension, setSlotAspectRatio, snapPosition, splitSlot, swapSlotImages, type Asset, type Slot } from './model.ts'

const assets: Asset[] = [1, 2, 3, 4, 5].map((n) => ({
  id: String(n), name: String(n), path: `${n}.png`, width: n === 1 ? 300 : 100, height: 100,
}))

test('custom dimensions respect project limits and locked slots', () => {
  const layout = newLayout()
  layout.pieces = customPuzzleSize
  assert.equal(setCustomDimension(layout, 'widthCm', 35.5), null)
  assert.equal(setCustomDimension(layout, 'heightCm', 200), null)
  for (const value of [NaN, Infinity, 0, 200.01]) {
    assert.equal(setCustomDimension(layout, 'widthCm', value), 'invalid')
    assert.equal(layout.widthCm, 35.5)
  }
  layout.slots = generateGrid([assets[0]!], layout.widthCm, layout.heightCm)
  layout.slots[0]!.locked = true
  assert.equal(setCustomDimension(layout, 'widthCm', 35.5), null)
  assert.equal(setCustomDimension(layout, 'widthCm', 1), 'locked')
  assert.equal(layout.widthCm, 35.5)
  layout.slots[0]!.locked = false
  assert.equal(setCustomDimension(layout, 'widthCm', 1), null)
  const copy = duplicateLayout(JSON.parse(JSON.stringify(layout)), [layout])
  assert.deepEqual([copy.pieces, copy.widthCm, copy.heightCm], [customPuzzleSize, 1, 200])
})

test('duplicating a layout preserves its contents independently with distinct IDs and names', () => {
  const original = newLayout()
  original.slots = generateGrid(assets.slice(0, 2), 18, 18)
  Object.assign(original.slots[0]!, { locked: true, rotation: 30, zoom: 2, panX: 0.3 })
  const copy = duplicateLayout(original, [original])
  assert.notEqual(copy.id, original.id)
  assert.equal(copy.name, 'Layout 1 copy')
  assert.notEqual(copy.slots[0]!.id, original.slots[0]!.id)
  assert.notEqual(copy.slots[1]!.id, original.slots[1]!.id)
  assert.deepEqual({ ...copy, id: original.id, name: original.name, slots: copy.slots.map((item, index) => ({ ...item, id: original.slots[index]!.id })) }, original)
  copy.slots[0]!.zoom = 3
  assert.equal(original.slots[0]!.zoom, 2)
  assert.equal(duplicateLayout(original, [original, copy]).name, 'Layout 1 copy 2')
  assert.equal(duplicateLayout({ ...original, name: '' }, []).name, 'Untitled layout copy')
})

test('unused photo navigation skips used photos and wraps in either direction', () => {
  const used = new Set(['1', '3', '5'])
  assert.equal(findUnusedAsset(assets, used, '3', 1)?.id, '4')
  assert.equal(findUnusedAsset(assets, used, '3', -1)?.id, '2')
  assert.equal(findUnusedAsset(assets, used, '5', 1)?.id, '2')
  assert.equal(findUnusedAsset(assets, used, '1', -1)?.id, '4')
  assert.equal(findUnusedAsset(assets, used, null, 1)?.id, '2')
  assert.equal(findUnusedAsset(assets, used, null, -1)?.id, '4')
  assert.equal(findUnusedAsset(assets, new Set(assets.map((asset) => asset.id)), '1', 1), undefined)
  assert.equal(findUnusedAsset([], new Set(), null, -1), undefined)
})

test('generated arrangements use each photo once and fill the canvas', () => {
  for (const generate of [generateGrid, generateMixed]) {
    const result = generate(assets, 49, 36)
    assert.deepEqual(result.map((s) => s.assetId), assets.map((a) => a.id))
    assert.ok(Math.abs(result.reduce((sum, s) => sum + s.w * s.h, 0) - 1) < 1e-12)
    for (const s of result) assert.ok(s.x >= 0 && s.y >= 0 && s.x + s.w <= 1.000001 && s.y + s.h <= 1.000001)
  }
})

test('grid generation adapts to the selected photos aspect ratios', () => {
  const wide = assets.slice(0, 4).map((a) => ({ ...a, width: 400, height: 100 }))
  const tall = assets.slice(0, 4).map((a) => ({ ...a, width: 100, height: 400 }))
  assert.equal(generateGrid(wide, 18, 18)[0]!.w, 1)
  assert.equal(generateGrid(tall, 18, 18)[0]!.h, 1)
  assert.equal(generateMixed(wide.slice(0, 2), 18, 18)[0]!.w, 1)
  assert.equal(generateMixed(tall.slice(0, 2), 18, 18)[0]!.h, 1)
})

test('adding photos reflows existing slots while preserving locked ratios and edits', () => {
  for (const arrangement of ['grid', 'mixed'] as const) {
    const layout = newLayout()
    const base = { rotation: 20, zoom: 2, panX: 0.3, panY: -0.2 }
    layout.slots = [
      { ...base, id: 'existing', assetId: '1', x: 0, y: 0, w: 0.5, h: 1, locked: true },
      { ...base, id: 'empty', assetId: null, x: 0.5, y: 0, w: 0.5, h: 1, locked: false },
    ]
    const before = structuredClone(layout)
    const result = addPhotosToLayout(layout, assets, [assets[0]!, assets[1]!, assets[2]!], arrangement)
    assert.ok(Array.isArray(result), typeof result === 'string' ? result : undefined)
    assert.deepEqual(layout, before)
    assert.equal(result.length, 4)
    assert.equal(result[0]!.id, 'existing')
    assert.equal(result[1]!.assetId, null)
    assert.deepEqual([result[0]!.rotation, result[0]!.zoom, result[0]!.panX, result[0]!.panY], [20, 2, 0.3, -0.2])
    assert.ok(Math.abs(result[0]!.w / result[0]!.h - 0.5) < 1e-6)
    assert.deepEqual(result.slice(2).map((item) => item.assetId), ['2', '3'])
    assert.ok(Math.abs(result.reduce((sum, item) => sum + item.w * item.h, 0) - 1) < 1e-6)
    const areas = result.map((item) => item.w * item.h)
    assert.ok(Math.max(...areas) / Math.min(...areas) <= 4)
  }
})

test('adding photos leaves the original layout unchanged when locked ratios cannot be tiled', () => {
  const layout = newLayout()
  const base = { assetId: null, x: 0, y: 0, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: true }
  layout.slots = [
    { ...base, id: 'a', w: 0.8, h: 0.9 },
    { ...base, id: 'b', w: 0.05, h: 0.4 },
    { ...base, id: 'c', w: 0.2, h: 0.1 },
  ]
  const before = structuredClone(layout)
  const result = addPhotosToLayout(layout, assets, [assets[0]!], 'grid')
  assert.equal(typeof result, 'string')
  assert.deepEqual(layout, before)
})

test('adding only already used photos leaves the layout unchanged', () => {
  const layout = newLayout()
  layout.slots = generateGrid([assets[0]!], layout.widthCm, layout.heightCm)
  const before = structuredClone(layout)
  assert.equal(addPhotosToLayout(layout, assets, [assets[0]!], 'grid'), 'Select photos not already used in this layout.')
  assert.deepEqual(layout, before)
})

test('rotated photo cover accounts for every slot corner', () => {
  const slot = { rotation: 45, zoom: 1, panX: 0, panY: 0 } as Slot
  const geometry = imageGeometry(slot, assets[0]!, 200, 100)
  assert.ok(assets[0]!.height * geometry.scale >= (200 + 100) / Math.sqrt(2) - 1e-9)
  assert.ok(geometry.panLimitY < 1e-9)
})

test('splitting a slot keeps its photo and creates an empty half to the right or below', () => {
  for (const direction of ['right', 'below'] as const) {
    const original: Slot = { id: 'a', assetId: 'photo', x: 0.1, y: 0.2, w: 0.6, h: 0.4,
      rotation: 30, zoom: 2, panX: 0.3, panY: -0.4, locked: true }
    const empty = splitSlot(original, direction)
    assert.deepEqual([original.assetId, original.rotation, original.zoom, original.panX, original.panY, original.locked],
      ['photo', 30, 2, 0.3, -0.4, true])
    assert.notEqual(empty.id, original.id)
    assert.deepEqual([empty.assetId, empty.rotation, empty.zoom, empty.panX, empty.panY, empty.locked],
      [null, 0, 1, 0, 0, false])
    assert.ok(Math.abs(original.w * original.h + empty.w * empty.h - 0.24) < 1e-10)
    if (direction === 'right') {
      assert.ok(Math.abs(original.w - 0.3) < 1e-10)
      assert.ok(Math.abs(empty.x - (original.x + original.w)) < 1e-10)
      assert.equal(empty.y, original.y)
      assert.equal(empty.h, original.h)
    } else {
      assert.ok(Math.abs(original.h - 0.2) < 1e-10)
      assert.ok(Math.abs(empty.y - (original.y + original.h)) < 1e-10)
      assert.equal(empty.x, original.x)
      assert.equal(empty.w, original.w)
    }
  }
})

test('shared-edge resizing adjusts multiple neighbors and respects their locks', () => {
  const base = { assetId: null, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false }
  const left: Slot = { ...base, id: 'left', x: 0, y: 0, w: 0.5, h: 1 }
  const top: Slot = { ...base, id: 'top', x: 0.5, y: 0, w: 0.5, h: 0.5 }
  const bottom: Slot = { ...base, id: 'bottom', x: 0.5, y: 0.5, w: 0.5, h: 0.5 }
  assert.equal(resizeSlot(left, [left, top, bottom], 'w', 0.7, 'neighbors'), null)
  assert.ok(Math.abs(top.x - 0.7) < 1e-10 && Math.abs(bottom.w - 0.3) < 1e-10)
  bottom.locked = true
  const ratio = bottom.w / bottom.h
  assert.equal(resizeSlot(left, [left, top, bottom], 'w', 0.8, 'neighbors'), null)
  assert.ok(Math.abs(left.w - 0.8) < 1e-8)
  assert.ok(Math.abs(bottom.w / bottom.h - ratio) < 1e-7)
})

test('height resizing can stagger a row without changing its other slots', () => {
  const base = { assetId: null, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false, w: 0.5, h: 0.5 }
  const slots: Slot[] = [
    { ...base, id: 'a', x: 0, y: 0 },
    { ...base, id: 'b', x: 0.5, y: 0, locked: true },
    { ...base, id: 'c', x: 0, y: 0.5 },
    { ...base, id: 'd', x: 0.5, y: 0.5 },
  ]
  const right = { ...slots[1]! }
  assert.equal(resizeSlot(slots[0]!, slots, 'h', 0.7, 'neighbors', 'end'), null)
  assert.ok(Math.abs(slots[0]!.h - 0.7) < 1e-8)
  assert.ok(Math.abs(slots[2]!.y - 0.7) < 1e-8)
  assert.ok(Math.abs(slots[2]!.h - 0.3) < 1e-8)
  assert.deepEqual(slots[1], right)
  assert.ok(Math.abs(slots[3]!.h - 0.5) < 1e-8)
  assert.equal(resizeSlot(slots[1]!, slots, 'h', 0.4, 'neighbors', 'end'), null)
  assert.ok(Math.abs(slots[0]!.h - 0.7) < 1e-8)
  assert.ok(Math.abs(slots[1]!.w / slots[1]!.h - 1) < 1e-7)
  assert.ok(Math.abs(slots.reduce((sum, s) => sum + s.w * s.h, 0) - 1) < 1e-7)
})

test('width resizing can stagger slots in a column', () => {
  const base = { assetId: null, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false, w: 0.5, h: 0.5 }
  const slots: Slot[] = [
    { ...base, id: 'a', x: 0, y: 0 },
    { ...base, id: 'b', x: 0.5, y: 0 },
    { ...base, id: 'c', x: 0, y: 0.5 },
    { ...base, id: 'd', x: 0.5, y: 0.5 },
  ]
  assert.equal(resizeSlot(slots[0]!, slots, 'w', 0.7, 'neighbors', 'end'), null)
  assert.ok(Math.abs(slots[0]!.w - 0.7) < 1e-8)
  assert.ok(Math.abs(slots[1]!.x - 0.7) < 1e-8)
  assert.ok(Math.abs(slots[2]!.w - 0.5) < 1e-8)
  assert.ok(Math.abs(slots[3]!.x - 0.5) < 1e-8)
})

test('locked slot resizing moves both shared edges while preserving its ratio', () => {
  const base = { assetId: null, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false, w: 0.5, h: 0.5 }
  const slots: Slot[] = [
    { ...base, id: 'a', x: 0, y: 0, locked: true },
    { ...base, id: 'b', x: 0.5, y: 0 },
    { ...base, id: 'c', x: 0, y: 0.5 },
    { ...base, id: 'd', x: 0.5, y: 0.5 },
  ]
  assert.equal(resizeSlot(slots[0]!, slots, 'w', 0.7, 'neighbors'), null)
  assert.ok(Math.abs(slots[0]!.w - 0.7) < 1e-8)
  assert.ok(Math.abs(slots[0]!.h - 0.7) < 1e-8)
  assert.ok(Math.abs(slots.reduce((sum, s) => sum + s.w * s.h, 0) - 1) < 1e-8)
})

test('neighbor resizing chooses the edge that gets closest to the requested size', () => {
  const base = { assetId: null, y: 0, h: 1, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false }
  const left: Slot = { ...base, id: 'left', x: 0, w: 0.6 }
  const center: Slot = { ...base, id: 'center', x: 0.6, w: 0.2 }
  const right: Slot = { ...base, id: 'right', x: 0.8, w: 0.2 }
  assert.equal(resizeSlot(center, [left, center, right], 'w', 0.7, 'neighbors'), null)
  assert.ok(Math.abs(center.w - 0.7) < 1e-10)
  assert.ok(Math.abs(right.w - 0.2) < 1e-10)
})

test('resizing can move a locked neighbor and use space from a farther unlocked slot', () => {
  const base = { assetId: null, y: 0, h: 1, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false, w: 0.25 }
  const first: Slot = { ...base, id: 'first', x: 0 }
  const locked: Slot = { ...base, id: 'locked', x: 0.25, locked: true }
  const other: Slot = { ...base, id: 'other', x: 0.5, w: 0.5 }
  assert.equal(resizeSlot(first, [first, locked, other], 'w', 0.35, 'neighbors', 'end'), null)
  assert.ok(Math.abs(first.w - 0.35) < 1e-8)
  assert.ok(Math.abs(locked.w - 0.25) < 1e-8)
  assert.ok(Math.abs(locked.x - 0.35) < 1e-8)
  assert.ok(Math.abs(other.w - 0.4) < 1e-8)
})

test('neighbor resizing clamps requests that cannot fit a locked slot', () => {
  const base = { assetId: null, y: 0, h: 1, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false, w: 0.25 }
  const first: Slot = { ...base, id: 'first', x: 0 }
  const locked: Slot = { ...base, id: 'locked', x: 0.25, locked: true }
  const other: Slot = { ...base, id: 'other', x: 0.5, w: 0.5 }
  assert.equal(resizeSlot(first, [first, locked, other], 'w', 0.95, 'neighbors', 'end'), null)
  assert.ok(Math.abs(first.w - 0.74) < 1e-8)
  assert.ok(Math.abs(locked.w - 0.25) < 1e-8)
  assert.ok(Math.abs(other.w - 0.01) < 1e-8)
})

test('neighbor resizing works after free resizing leaves a gap', () => {
  const base = { assetId: null, y: 0, h: 1, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false, w: 0.5 }
  const slots: Slot[] = [{ ...base, id: 'a', x: 0 }, { ...base, id: 'b', x: 0.5 }]
  assert.equal(resizeSlot(slots[0]!, slots, 'w', 0.4, 'free', 'end'), null)
  assert.equal(resizeSlot(slots[0]!, slots, 'w', 0.7, 'neighbors', 'end'), null)
  assert.ok(Math.abs(slots[0]!.w - 0.7) < 1e-8)
  assert.ok(Math.abs(slots[1]!.x - 0.7) < 1e-8)
  assert.ok(Math.abs(slots[1]!.w - 0.3) < 1e-8)
})

test('neighbor resizing remains available after free resizing creates an overlap', () => {
  const base = { assetId: null, y: 0, h: 1, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false, w: 0.5 }
  const slots: Slot[] = [{ ...base, id: 'a', x: 0 }, { ...base, id: 'b', x: 0.5, locked: true }]
  assert.equal(resizeSlot(slots[0]!, slots, 'w', 0.6, 'free', 'end'), null)
  const locked = { ...slots[1]! }
  assert.equal(resizeSlot(slots[0]!, slots, 'w', 0.7, 'neighbors', 'end'), null)
  assert.ok(Math.abs(slots[0]!.w - 0.7) < 1e-8)
  assert.deepEqual(slots[1], locked)
})

test('snapping aligns either edge to other slots or the canvas within the threshold', () => {
  const base = { assetId: null, y: 0, h: 1, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false }
  const slots: Slot[] = [
    { ...base, id: 'a', x: 0, w: 0.3 },
    { ...base, id: 'b', x: 0.55, w: 0.25 },
  ]
  assert.deepEqual(snapPosition(0.543, [0], slots, 'a', 'x', 0.01, 0, 1), { position: 0.55, guide: 0.55 })
  assert.equal(snapPosition(0.53, [0], slots, 'a', 'x', 0.01, 0, 1), null)
  const move = snapPosition(0.246, [0, 0.3], slots, 'a', 'x', 0.01, 0, 0.7)
  assert.ok(move && Math.abs(move.position - 0.25) < 1e-10 && move.guide === 0.55)
  assert.deepEqual(snapPosition(0.003, [0], slots, 'a', 'x', 0.01, 0, 1), { position: 0, guide: 0 })
  assert.equal(snapPosition(0.796, [0], slots, 'a', 'x', 0.01, 0, 0.7), null)
})

test('changing aspect ratio resizes neighbors while preserving their locked ratios', () => {
  const base = { assetId: null, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false, w: 0.5, h: 0.5 }
  const slots: Slot[] = [
    { ...base, id: 'a', x: 0, y: 0, locked: true },
    { ...base, id: 'b', x: 0.5, y: 0, locked: true },
    { ...base, id: 'c', x: 0, y: 0.5 },
    { ...base, id: 'd', x: 0.5, y: 0.5 },
  ]
  assert.equal(setSlotAspectRatio(slots[0]!, slots, 1.5, 49, 36, 'neighbors'), null)
  assert.ok(Math.abs(slots[0]!.w * 49 / (slots[0]!.h * 36) - 1.5) < 1e-6)
  assert.ok(Math.abs(slots[1]!.w / slots[1]!.h - 1) < 1e-6)
  assert.notEqual(slots[2]!.h, 0.5)
  assert.ok(Math.abs(slots.reduce((sum, s) => sum + s.w * s.h, 0) - 1) < 1e-7)
})

test('aspect ratio changes can rearrange neighbors when the current tiling cannot fit', () => {
  const base = { assetId: null, y: 0, w: 1 / 3, h: 1, rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false }
  const slots: Slot[] = [
    { ...base, id: 'a', x: 0 },
    { ...base, id: 'b', x: 1 / 3, locked: true },
    { ...base, id: 'c', x: 2 / 3 },
  ]
  assert.equal(setSlotAspectRatio(slots[0]!, slots, 16 / 9, 18, 18, 'neighbors'), null)
  assert.ok(Math.abs(slots[0]!.w / slots[0]!.h - 16 / 9) < 1e-6)
  assert.ok(Math.abs(slots[1]!.w / slots[1]!.h - 1 / 3) < 1e-6)
  assert.ok(slots[1]!.y > 0)
  assert.ok(Math.abs(slots.reduce((sum, s) => sum + s.w * s.h, 0) - 1) < 1e-7)
})

test('an infeasible neighbor aspect ratio leaves the layout unchanged', () => {
  const slot: Slot = { id: 'a', assetId: null, x: 0, y: 0, w: 1, h: 1,
    rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false }
  const original = { ...slot }
  assert.ok(setSlotAspectRatio(slot, [slot], 1.5, 18, 18, 'neighbors'))
  assert.deepEqual(slot, original)
})

test('free aspect-ratio resizing fits at the current position and does not change neighbors', () => {
  const slot: Slot = { id: 'a', assetId: null, x: 0, y: 0.8, w: 0.5, h: 0.2,
    rotation: 0, zoom: 1, panX: 0, panY: 0, locked: true }
  const neighbor = { ...slot, id: 'b', x: 0.5 }
  const original = { ...neighbor }
  assert.equal(setSlotAspectRatio(slot, [slot, neighbor], 1, 18, 18, 'free'), null)
  assert.ok(Math.abs(slot.w - 0.2) < 1e-8)
  assert.ok(Math.abs(slot.h - 0.2) < 1e-8)
  assert.deepEqual(neighbor, original)
})

test('free resizing from a start edge keeps the opposite edge fixed', () => {
  const slot = { id: 's', assetId: null, x: 0.2, y: 0.2, w: 0.4, h: 0.4,
    rotation: 0, zoom: 1, panX: 0, panY: 0, locked: false }
  assert.equal(resizeSlot(slot, [slot], 'w', 0.5, 'free', 'start'), null)
  assert.ok(Math.abs(slot.x - 0.1) < 1e-8)
  assert.ok(Math.abs(slot.x + slot.w - 0.6) < 1e-8)
})

test('swapping photos moves crop transforms but not slot geometry or locks', () => {
  const first: Slot = { id: 'a', assetId: 'one', x: 0, y: 0, w: 0.5, h: 1, rotation: 30, zoom: 2, panX: 0.3, panY: -0.4, locked: true }
  const second: Slot = { id: 'b', assetId: 'two', x: 0.5, y: 0, w: 0.5, h: 1, rotation: -10, zoom: 1, panX: 0, panY: 0, locked: false }
  swapSlotImages(first, second)
  assert.deepEqual([first.assetId, first.rotation, first.zoom], ['two', -10, 1])
  assert.deepEqual([second.assetId, second.rotation, second.zoom, second.panX, second.panY], ['one', 30, 2, 0.3, -0.4])
  assert.deepEqual([first.x, first.w, first.locked, second.x, second.locked], [0, 0.5, true, 0.5, false])
})
