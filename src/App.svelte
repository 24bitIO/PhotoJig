<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
  import { getCurrentWindow } from '@tauri-apps/api/window'
  import { ask, open, save } from '@tauri-apps/plugin-dialog'
  import { ArrowDown, ArrowLeftRight, ArrowUp, CheckCheck, ChevronLeft, ChevronRight, Download, FilePlus, FolderOpen, Grid2X2, Image as ImageIcon, ImageOff, ImagePlus, LayoutGrid, Plus, RotateCw, Save, SaveAll, SplitSquareHorizontal, SplitSquareVertical, Trash2, X, ZoomIn, ZoomOut } from '@lucide/svelte'
  import { findUnusedAsset, generateGrid, generateMixed, imageGeometry, newLayout, newProject, presets, resizeSlot, setSlotAspectRatio, snapPosition, splitSlot, swapSlotImages, type Asset, type Layout, type Project, type Slot } from './model'

  interface Progress { label: string; completed: number; total: number }
  interface ImportProgress { completed: number; total: number; name: string }

  let project: Project = newProject()
  let projectPath: string | null = null
  let savedJson = JSON.stringify(project)
  let selectedLayout = project.layouts[0]!.id
  let selectedSlot: string | null = null
  let selectedAssets: string[] = []
  let previews: Record<string, HTMLImageElement> = {}
  let pendingPreviews = new Set<string>()
  let progress: Progress | null = null
  let canvas: HTMLCanvasElement
  let canvasWrap: HTMLDivElement
  let workspace: HTMLElement
  let viewportWidth = 0
  let viewportHeight = 0
  let workspaceZoom = 1
  let spaceDown = false
  let workspacePan: { pointerId: number; x: number; y: number; left: number; top: number } | null = null
  let message = 'Create or open a project to get started.'
  let busy = false
  let dpi = 300
  let arrangement = 'grid'
  let resizeMode: 'neighbors' | 'free' = 'neighbors'
  let ratio = 'free'
  let swapFrom: string | null = null
  let drag: DragState | null = null
  let pendingMove: { x: number; y: number; disableSnap: boolean } | null = null
  let snapGuides: { axis: 'x' | 'y'; position: number }[] = []
  let moveFrame = 0
  let gestureActive = false
  let pinch: { initialZoom: number; slotId: string | null } | null = null

  type Edge = 'left' | 'right' | 'top' | 'bottom'
  interface DragState {
    kind: 'pan' | 'rotate' | 'resize' | 'move'
    id: string
    pointerId: number
    x: number
    y: number
    original: Slot
    slots: Slot[]
    edge?: Edge
    width: number
    height: number
    moved: boolean
  }

  $: layout = project.layouts.find((item) => item.id === selectedLayout) ?? project.layouts[0]!
  $: slot = layout.slots.find((item) => item.id === selectedSlot)
  $: asset = slot ? project.assets.find((item) => item.id === slot.assetId) : undefined
  $: usedAssetIds = new Set(layout.slots.flatMap((item) => item.assetId ? [item.assetId] : []))
  $: previousUnused = slot && findUnusedAsset(project.assets, usedAssetIds, slot.assetId, -1)
  $: nextUnused = slot && findUnusedAsset(project.assets, usedAssetIds, slot.assetId, 1)
  $: dirty = isDirty(project, layout, slot, savedJson)
  $: fitWidth = Math.max(1, Math.min(viewportWidth - 70, (viewportHeight - 70) * layout.widthCm / layout.heightCm))
  $: fitHeight = fitWidth * layout.heightCm / layout.widthCm
  $: if (canvas && layout) draw(canvas, layout, project.assets, previews, selectedSlot, slot, snapGuides)

  function isDirty(current: Project, _layout: Layout, _slot: Slot | undefined, saved: string) {
    return JSON.stringify(current) !== saved
  }

  async function run(action: () => Promise<void>) {
    if (busy) return
    busy = true
    try { await action() } catch (error) { message = String(error) } finally { busy = false; progress = null }
  }

  async function discardChanges(): Promise<boolean> {
    return !dirty || await ask('Discard unsaved changes?', { title: 'Unsaved changes', kind: 'warning' })
  }

  async function chooseProjectPath(): Promise<string | null> {
    return await save({ title: 'Save project', defaultPath: projectPath ?? 'Untitled.photojig',
      filters: [{ name: 'PhotoJig project', extensions: ['photojig'] }] })
  }

  async function saveCurrent(as = false): Promise<boolean> {
    const path = as || !projectPath ? await chooseProjectPath() : projectPath
    if (!path) return false
    if (projectPath && path !== projectPath) {
      await invoke('save_project_as', { oldPath: projectPath, newPath: path, project })
    } else {
      await invoke('save_project', { path, project })
    }
    projectPath = path
    savedJson = JSON.stringify(project)
    message = 'Project saved.'
    return true
  }

  async function newDocument() {
    if (!await discardChanges()) return
    project = newProject()
    projectPath = null
    selectedLayout = project.layouts[0]!.id
    selectedSlot = null
    selectedAssets = []
    previews = {}
    pendingPreviews = new Set()
    swapFrom = null
    savedJson = JSON.stringify(project)
    message = 'New project. Save it before importing photos.'
  }

  async function loadPreviews(path: string, assets: Asset[], reuse = false) {
    if (!reuse) previews = {}
    const needed = assets.filter((item) => !previews[item.id])
    pendingPreviews = new Set(needed.map((item) => item.id))
    const errors: string[] = []
    for (const [index, item] of needed.entries()) {
      progress = { label: `Preparing preview: ${item.name}`, completed: index, total: needed.length }
      try {
        const url = await invoke<string>('image_preview', { path, relative: item.path, width: item.width, height: item.height })
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
          const next = new Image()
          next.onload = () => resolve(next)
          next.onerror = () => reject(new Error('Preview image could not be displayed'))
          next.src = url
        })
        previews = { ...previews, [item.id]: image }
      } catch (error) { errors.push(`${item.name}: ${String(error)}`) }
      pendingPreviews.delete(item.id)
      pendingPreviews = new Set(pendingPreviews)
      progress = { label: `Preparing preview: ${item.name}`, completed: index + 1, total: needed.length }
    }
    if (errors.length) message = `Some photos could not be loaded:\n${errors.join('\n')}`
  }

  async function openDocument() {
    if (!await discardChanges()) return
    const path = await open({ title: 'Open project', multiple: false,
      filters: [{ name: 'PhotoJig project', extensions: ['photojig'] }] })
    if (!path) return
    const loaded = await invoke<Project>('open_project', { path })
    if (!loaded.layouts.length) throw new Error('Project contains no layouts.')
    project = loaded
    projectPath = path
    selectedLayout = project.layouts[0]!.id
    selectedSlot = null
    swapFrom = null
    selectedAssets = project.assets.map((item) => item.id)
    savedJson = JSON.stringify(project)
    message = 'Project opened.'
    await loadPreviews(path, project.assets)
  }

  async function importPhotos() {
    if (!projectPath && !await saveCurrent()) return
    const sources = await open({ title: 'Import photos', multiple: true,
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'tif', 'tiff'] }] })
    if (!sources?.length || !projectPath) return
    progress = { label: 'Importing photos', completed: 0, total: sources.length }
    await tick()
    const onProgress = new Channel<ImportProgress>()
    let importing = true
    onProgress.onmessage = ({ completed, total, name }) => {
      if (importing) progress = { label: `Importing: ${name}`, completed, total }
    }
    try {
      project = await invoke<Project>('import_images', { path: projectPath, project, sources, onProgress })
    } finally { importing = false }
    savedJson = JSON.stringify(project)
    selectedAssets = project.assets.map((item) => item.id)
    message = `Imported ${sources.length} photo${sources.length === 1 ? '' : 's'}.`
    await loadPreviews(projectPath, project.assets, true)
  }

  async function exportImage(extension: 'png' | 'jpg') {
    if (!projectPath && !await saveCurrent()) return
    if (!projectPath) return
    const output = await save({ title: `Export ${extension.toUpperCase()}`, defaultPath: `${layout.name}.${extension}`,
      filters: [{ name: extension === 'png' ? 'PNG image' : 'JPEG image', extensions: [extension] }] })
    if (!output) return
    message = 'Rendering export…'
    await invoke('export_layout', { path: projectPath, project, layoutId: layout.id, output, dpi })
    message = `Exported ${output}`
  }

  function changeLayout(id: string) { selectedLayout = id; selectedSlot = null; swapFrom = null; ratio = 'free' }
  function layoutTabKey(event: KeyboardEvent, index: number) {
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % project.layouts.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + project.layouts.length) % project.layouts.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = project.layouts.length - 1
    else return
    event.preventDefault()
    const id = project.layouts[next]!.id
    changeLayout(id)
    document.getElementById(`layout-tab-${id}`)?.focus()
  }
  function addLayout() {
    const next = newLayout()
    next.name = `Layout ${project.layouts.length + 1}`
    project.layouts.push(next)
    project = project
    changeLayout(next.id)
  }
  async function removeLayout() {
    if (project.layouts.length === 1) { message = 'A project needs at least one layout.'; return }
    if (!await ask(`Delete "${layout.name}"?`, { title: 'Delete layout', kind: 'warning' })) return
    project.layouts = project.layouts.filter((item) => item.id !== layout.id)
    project = project
    changeLayout(project.layouts[0]!.id)
  }
  async function generate() {
    const assets = project.assets.filter((item) => selectedAssets.includes(item.id))
    if (!assets.length) { message = 'Select at least one photo.'; return }
    if (layout.slots.length && !await ask('Replace the current slots and their edits?', { title: 'Generate layout', kind: 'warning' })) return
    layout.slots = arrangement === 'grid'
      ? generateGrid(assets, layout.widthCm, layout.heightCm)
      : generateMixed(assets, layout.widthCm, layout.heightCm)
    selectedSlot = null
    project = project
    message = `Generated ${layout.slots.length} photo slots.`
  }
  function setPreset(pieces: number) {
    const preset = presets.find((item) => item.pieces === pieces)
    if (!preset) return
    const portrait = layout.widthCm < layout.heightCm
    const newWidth = portrait ? preset.heightCm : preset.widthCm
    const newHeight = portrait ? preset.widthCm : preset.heightCm
    if (layout.slots.some((item) => item.locked) && newWidth / newHeight !== layout.widthCm / layout.heightCm) {
      message = 'Unlock slot aspect ratios before changing the canvas proportions.'
      project = project
      return
    }
    layout.pieces = preset.pieces
    layout.widthCm = newWidth
    layout.heightCm = newHeight
    project = project
  }
  function swapOrientation() {
    if (layout.widthCm !== layout.heightCm && layout.slots.some((item) => item.locked)) {
      message = 'Unlock slot aspect ratios before changing the canvas proportions.'
      return
    }
    ;[layout.widthCm, layout.heightCm] = [layout.heightCm, layout.widthCm]
    project = project
  }
  function toggleAsset(id: string, checked: boolean) {
    selectedAssets = checked ? [...selectedAssets, id] : selectedAssets.filter((value) => value !== id)
  }
  function resizeSelected(axis: 'w' | 'h', value: number) {
    if (!slot || !Number.isFinite(value)) return
    const error = resizeSlot(slot, layout.slots, axis, value, resizeMode)
    if (error) message = error
    else {
      ratio = 'free'
      if (Math.abs(slot[axis] - value) > 0.0001) message = 'Resize limited by the layout and locked ratios.'
    }
    project = project
  }
  function setRatio(value: string) {
    if (!slot) return
    if (value === 'free') { ratio = value; return }
    if (value === 'original' && !asset) { message = 'Select a photo to use its original aspect ratio.'; return }
    const target = value === 'original' && asset ? asset.width / asset.height : Number(value)
    const error = setSlotAspectRatio(slot, layout.slots, target, layout.widthCm, layout.heightCm, resizeMode)
    if (error) { message = error; return }
    ratio = value
    message = 'Slot aspect ratio updated.'
    project = project
  }
  function splitSelected(direction: 'right' | 'below') {
    if (!slot) return
    const index = layout.slots.indexOf(slot)
    const empty = splitSlot(slot, direction)
    layout.slots.splice(index + 1, 0, empty)
    selectedSlot = empty.id
    ratio = 'free'
    swapFrom = null
    project = project
    message = `Created an empty slot ${direction}. Select a photo to fill it.`
  }
  function usePhoto(item: Asset) {
    if (!slot) return
    slot.assetId = item.id
    ratio = 'free'
    project = project
  }
  async function deleteSelectedSlot() {
    if (!slot) return
    const id = slot.id
    if (!await ask('Delete this slot? Its photo will remain in the project.', { title: 'Delete slot', kind: 'warning' })) return
    deselect()
    layout.slots = layout.slots.filter((item) => item.id !== id)
    project = project
    message = 'Slot deleted. Its photo remains in the project.'
    canvasWrap.focus()
  }
  function moveSlot(direction: number) {
    if (!slot) return
    const index = layout.slots.indexOf(slot)
    const next = index + direction
    if (next < 0 || next >= layout.slots.length) return
    ;[layout.slots[index], layout.slots[next]] = [layout.slots[next]!, layout.slots[index]!]
    project = project
  }
  function slotAt(clientX: number, clientY: number): Slot | undefined {
    const bounds = canvas.getBoundingClientRect()
    const x = (clientX - bounds.left) / bounds.width
    const y = (clientY - bounds.top) / bounds.height
    return [...layout.slots].reverse().find((item) => x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h)
  }
  function handleAt(event: PointerEvent, current: Slot): Edge | undefined {
    const bounds = canvas.getBoundingClientRect()
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top
    const points: [Edge, number, number][] = [
      ['left', current.x, current.y + current.h / 2], ['right', current.x + current.w, current.y + current.h / 2],
      ['top', current.x + current.w / 2, current.y], ['bottom', current.x + current.w / 2, current.y + current.h],
    ]
    return points.find(([, px, py]) => Math.abs(x - px * bounds.width) <= 9 && Math.abs(y - py * bounds.height) <= 9)?.[0]
  }
  function contentRect(current: Layout, item: Slot, width: number, height: number) {
    const x0 = Math.round(item.x * width), y0 = Math.round(item.y * height)
    const x1 = Math.round((item.x + item.w) * width), y1 = Math.round((item.y + item.h) * height)
    const border = current.borderMm / (current.widthCm * 10) * width
    return {
      x0, y0, x1, y1,
      left: Math.ceil(Math.max(x0 + border / 2, border)),
      top: Math.ceil(Math.max(y0 + border / 2, border)),
      right: Math.floor(Math.min(x1 - border / 2, width - border)),
      bottom: Math.floor(Math.min(y1 - border / 2, height - border)),
    }
  }
  function finishSwap(target: Slot | undefined) {
    if (!swapFrom) return
    if (!target || target.id === swapFrom) { message = 'Select a different slot to swap, or cancel.'; return }
    const source = layout.slots.find((item) => item.id === swapFrom)
    if (!source) { swapFrom = null; message = 'The original slot is no longer available.'; return }
    swapSlotImages(source, target)
    selectedSlot = target.id
    ratio = 'free'
    swapFrom = null
    project = project
    message = 'Photos swapped.'
  }
  function deselect() {
    if (drag) finishDrag(true)
    if (swapFrom) { swapFrom = null; message = 'Swap cancelled.' }
    selectedSlot = null
    ratio = 'free'
  }
  function workspacePointerDown(event: PointerEvent) {
    const target = event.target
    if (!(target instanceof Element) || !workspace?.contains(target) || target === canvas
      || target.closest('button, input, select, textarea, a')) return
    deselect()
  }
  function setWorkspaceZoom(value: number) {
    const next = Math.max(0.25, Math.min(4, value))
    if (next === workspaceZoom) return
    const view = canvasWrap.getBoundingClientRect()
    const bounds = canvas.getBoundingClientRect()
    const centerX = view.left + canvasWrap.clientWidth / 2
    const centerY = view.top + canvasWrap.clientHeight / 2
    const x = (centerX - bounds.left) / bounds.width
    const y = (centerY - bounds.top) / bounds.height
    workspaceZoom = next
    void tick().then(() => {
      const updated = canvas.getBoundingClientRect()
      canvasWrap.scrollLeft += updated.left + x * updated.width - centerX
      canvasWrap.scrollTop += updated.top + y * updated.height - centerY
    })
  }
  function workspaceKey(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      if (selectedSlot || drag || swapFrom) { event.preventDefault(); deselect() }
      return
    }
    const target = event.target
    if (event.code === 'Space' && !selectedSlot && !event.metaKey && !event.ctrlKey && !event.altKey
      && !(target instanceof Element && target.closest('input:not([type="range"]), textarea, select, button, [contenteditable="true"]'))) {
      event.preventDefault()
      spaceDown = true
      return
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey
      || (target instanceof Element && target.closest('input:not([type="range"]), textarea, select, [contenteditable="true"]'))) return
    if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') {
      event.preventDefault()
      setWorkspaceZoom(workspaceZoom * 1.25)
    } else if (event.key === '-' || event.key === '_' || event.code === 'NumpadSubtract') {
      event.preventDefault()
      setWorkspaceZoom(workspaceZoom / 1.25)
    } else if (event.key === '0' || event.code === 'Numpad0') {
      event.preventDefault()
      setWorkspaceZoom(1)
    }
  }
  function pointerDown(event: PointerEvent) {
    if (busy || event.button !== 0 || (spaceDown && !selectedSlot)) return
    const hit = slotAt(event.clientX, event.clientY)
    if (swapFrom) {
      if (!hit || hit.id === swapFrom) deselect()
      else finishSwap(hit)
      return
    }
    const edge = slot ? handleAt(event, slot) : undefined
    if (!edge && hit?.id !== selectedSlot) {
      selectedSlot = hit?.id ?? null
      ratio = 'free'
      return
    }
    if (!slot) return
    if (!edge && event.altKey && resizeMode !== 'free') {
      message = 'Switch to free resize to move a slot.'
      return
    }
    const bounds = canvas.getBoundingClientRect()
    drag = {
      kind: edge ? 'resize' : event.altKey ? 'move' : event.metaKey || event.ctrlKey ? 'rotate' : 'pan',
      id: slot.id, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      original: { ...slot }, slots: layout.slots.map((item) => ({ ...item })),
      edge, width: bounds.width, height: bounds.height, moved: false,
    }
    canvas.setPointerCapture(event.pointerId)
    event.preventDefault()
  }
  function applyDrag(x: number, y: number, disableSnap: boolean) {
    if (!drag) return
    const current = layout.slots.find((item) => item.id === drag!.id)
    if (!current) return
    const dx = x - drag.x, dy = y - drag.y
    snapGuides = []
    if (drag.kind === 'resize' && drag.edge) {
      for (const original of drag.slots) {
        const item = layout.slots.find((candidate) => candidate.id === original.id)
        if (item) Object.assign(item, original)
      }
      const horizontal = drag.edge === 'left' || drag.edge === 'right'
      const start = drag.edge === 'left' || drag.edge === 'top'
      const axis = horizontal ? 'w' : 'h'
      const delta = horizontal ? dx / drag.width : dy / drag.height
      const position = horizontal ? 'x' : 'y'
      const fixed = drag.original[position] + (start ? drag.original[axis] : 0)
      const rawEdge = drag.original[position] + (start ? 0 : drag.original[axis]) + delta
      const minSize = Math.min(0.01, drag.original[axis])
      const snap = disableSnap ? null : snapPosition(rawEdge, [0], drag.slots, current.id, position,
        8 / (horizontal ? drag.width : drag.height), start ? 0 : fixed + minSize, start ? fixed - minSize : 1)
      const requested = start ? fixed - (snap?.position ?? rawEdge) : (snap?.position ?? rawEdge) - fixed
      const error = resizeSlot(current, layout.slots, axis, requested, resizeMode, start ? 'start' : 'end')
      if (error) message = error
      else {
        ratio = 'free'
        if (Math.abs(current[axis] - requested) > 0.0001) message = 'Resize limited by the layout and locked ratios.'
        const actualEdge = current[position] + (start ? 0 : current[axis])
        const targetStillAligned = snap && (snap.guide === 0 || snap.guide === 1 || layout.slots.some((item) =>
          item.id !== current.id && (Math.abs(item[position] - snap.guide) < 1e-7
            || Math.abs(item[position] + item[axis] - snap.guide) < 1e-7)))
        if (snap && targetStillAligned && Math.abs(actualEdge - snap.guide) < 1e-7) {
          snapGuides = [{ axis: position, position: snap.guide }]
        }
      }
    } else if (drag.kind === 'move') {
      for (const [axis, delta, size, pixels] of [
        ['x', dx / drag.width, 'w', drag.width], ['y', dy / drag.height, 'h', drag.height],
      ] as const) {
        const raw = Math.max(0, Math.min(1 - drag.original[size], drag.original[axis] + delta))
        const snap = disableSnap ? null : snapPosition(raw, [0, drag.original[size]], drag.slots, current.id,
          axis, 8 / pixels, 0, 1 - drag.original[size])
        current[axis] = snap?.position ?? raw
        if (snap) snapGuides = [...snapGuides, { axis, position: snap.guide }]
      }
    } else if (drag.kind === 'rotate') {
      current.rotation = ((drag.original.rotation + dx * 0.5 + 180) % 360 + 360) % 360 - 180
    } else {
      const photo = project.assets.find((item) => item.id === current.assetId)
      if (!photo) return
      const rect = contentRect(layout, drag.original, canvas.width, canvas.height)
      const w = rect.right - rect.left, h = rect.bottom - rect.top
      if (w <= 0 || h <= 0) return
      const geometry = imageGeometry(drag.original, photo, w, h)
      const canvasDx = dx * canvas.width / drag.width, canvasDy = dy * canvas.height / drag.height
      const cos = Math.cos(geometry.angle), sin = Math.sin(geometry.angle)
      const imageDx = (canvasDx * cos + canvasDy * sin) / geometry.scale
      const imageDy = (-canvasDx * sin + canvasDy * cos) / geometry.scale
      if (geometry.panLimitX > 0) current.panX = Math.max(-1, Math.min(1, drag.original.panX - imageDx / geometry.panLimitX))
      if (geometry.panLimitY > 0) current.panY = Math.max(-1, Math.min(1, drag.original.panY - imageDy / geometry.panLimitY))
    }
    project = project
  }
  function pointerMove(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return
    drag.moved = true
    pendingMove = { x: event.clientX, y: event.clientY, disableSnap: event.metaKey || event.ctrlKey }
    if (!moveFrame) moveFrame = requestAnimationFrame(() => {
      moveFrame = 0
      if (pendingMove) applyDrag(pendingMove.x, pendingMove.y, pendingMove.disableSnap)
      pendingMove = null
    })
  }
  function workspacePanDown(event: PointerEvent) {
    if (busy || selectedSlot || (!spaceDown && event.button !== 1) || (event.button !== 0 && event.button !== 1)) return
    event.preventDefault()
    workspacePan = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      left: canvasWrap.scrollLeft, top: canvasWrap.scrollTop }
    canvasWrap.setPointerCapture(event.pointerId)
  }
  function workspacePanMove(event: PointerEvent) {
    if (!workspacePan || workspacePan.pointerId !== event.pointerId) return
    canvasWrap.scrollLeft = workspacePan.left - (event.clientX - workspacePan.x)
    canvasWrap.scrollTop = workspacePan.top - (event.clientY - workspacePan.y)
  }
  function workspacePanEnd(event: PointerEvent) {
    if (!workspacePan || workspacePan.pointerId !== event.pointerId) return
    workspacePan = null
    if (canvasWrap.hasPointerCapture(event.pointerId)) canvasWrap.releasePointerCapture(event.pointerId)
  }
  function finishDrag(cancel = false) {
    if (!drag) return
    if (moveFrame) cancelAnimationFrame(moveFrame)
    moveFrame = 0
    if (!cancel && pendingMove && Math.hypot(pendingMove.x - drag.x, pendingMove.y - drag.y) >= 3) drag.moved = true
    if (!cancel && drag.moved && pendingMove) applyDrag(pendingMove.x, pendingMove.y, pendingMove.disableSnap)
    const deselectClick = !cancel && !drag.moved
    if (cancel) {
      for (const original of drag.slots) {
        const item = layout.slots.find((candidate) => candidate.id === original.id)
        if (item) Object.assign(item, original)
      }
      project = project
    }
    pendingMove = null
    snapGuides = []
    const pointerId = drag.pointerId
    drag = null
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId)
    if (deselectClick) deselect()
  }
  function gestureStart(event: Event) {
    event.preventDefault()
    gestureActive = true
    pinch = null
    if (busy) return
    if (!slot) {
      pinch = { initialZoom: workspaceZoom, slotId: null }
    } else if (slot.assetId) {
      if (!('clientX' in event) || typeof event.clientX !== 'number'
        || !('clientY' in event) || typeof event.clientY !== 'number'
        || slotAt(event.clientX, event.clientY)?.id === slot.id) {
        pinch = { initialZoom: slot.zoom, slotId: slot.id }
      }
    }
  }
  function gestureChange(event: Event) {
    event.preventDefault()
    if (!pinch || !('scale' in event) || typeof event.scale !== 'number'
      || !Number.isFinite(event.scale) || event.scale <= 0) return
    if (pinch.slotId === null) {
      if (!selectedSlot) setWorkspaceZoom(pinch.initialZoom * event.scale)
    } else if (slot?.id === pinch.slotId && slot.assetId) {
      const next = Math.max(1, Math.min(5, pinch.initialZoom * event.scale))
      if (next !== slot.zoom) { slot.zoom = next; project = project }
    }
  }
  function gestureEnd(event: Event) {
    event.preventDefault()
    gestureActive = false
    pinch = null
  }
  function zoomAt(event: WheelEvent) {
    if (!event.ctrlKey) return
    event.preventDefault()
    if (busy || gestureActive) return
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvasWrap.clientHeight : 1)
    const scale = Math.exp(-delta * 0.0015)
    if (!slot) {
      setWorkspaceZoom(workspaceZoom * scale)
    } else if (slot.assetId && slotAt(event.clientX, event.clientY)?.id === slot.id) {
      slot.zoom = Math.max(1, Math.min(5, slot.zoom * scale))
      project = project
    }
  }
  function canvasKey(event: KeyboardEvent) {
    if (event.key === 'Enter' && swapFrom) {
      event.preventDefault()
      finishSwap(slot)
      return
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if (!layout.slots.length) return
    event.preventDefault()
    const index = layout.slots.findIndex((item) => item.id === selectedSlot)
    const direction = event.key === 'ArrowRight' ? 1 : -1
    selectedSlot = layout.slots[(index + direction + layout.slots.length) % layout.slots.length]!.id
    ratio = 'free'
  }
  function draw(target: HTMLCanvasElement, current: Layout, assets: Asset[], images: Record<string, HTMLImageElement>, selected: string | null, _activeSlot: Slot | undefined, guides: typeof snapGuides) {
    const width = current.widthCm >= current.heightCm ? 1200 : Math.round(1200 * current.widthCm / current.heightCm)
    const height = current.heightCm >= current.widthCm ? 1200 : Math.round(1200 * current.heightCm / current.widthCm)
    target.width = width
    target.height = height
    const ctx = target.getContext('2d')
    if (!ctx) return
    ctx.fillStyle = current.borderColor
    ctx.fillRect(0, 0, width, height)
    for (const item of current.slots) {
      const { x0, y0, x1, y1, left, top, right, bottom } = contentRect(current, item, width, height)
      ctx.fillStyle = current.borderColor
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0)
      const w = right - left, h = bottom - top
      const photo = assets.find((a) => a.id === item.assetId)
      const image = item.assetId ? images[item.assetId] : undefined
      if (!item.assetId && w > 0 && h > 0) {
        ctx.fillStyle = '#e2e3dc'
        ctx.fillRect(left, top, w, h)
        const bounds = target.getBoundingClientRect()
        const fontSize = 12 * width / (bounds.width || width)
        if (w >= fontSize * 5 && h >= fontSize * 2) {
          ctx.fillStyle = '#75776b'
          ctx.font = `${fontSize}px system-ui, sans-serif`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText('Empty slot', left + w / 2, top + h / 2, w)
        }
      }
      if (photo && image && w > 0 && h > 0) {
        const geometry = imageGeometry(item, photo, w, h)
        ctx.save()
        ctx.beginPath()
        ctx.rect(left, top, w, h)
        ctx.clip()
        ctx.translate(left + w / 2, top + h / 2)
        ctx.rotate(geometry.angle)
        ctx.scale(geometry.scale, geometry.scale)
        ctx.drawImage(image, -photo.width / 2 - item.panX * geometry.panLimitX,
          -photo.height / 2 - item.panY * geometry.panLimitY, photo.width, photo.height)
        ctx.restore()
      }
    }
    if (guides.length) {
      ctx.save()
      ctx.strokeStyle = '#ee6d35'
      ctx.lineWidth = 2
      ctx.setLineDash([8, 5])
      for (const guide of guides) {
        ctx.beginPath()
        if (guide.axis === 'x') {
          ctx.moveTo(guide.position * width, 0)
          ctx.lineTo(guide.position * width, height)
        } else {
          ctx.moveTo(0, guide.position * height)
          ctx.lineTo(width, guide.position * height)
        }
        ctx.stroke()
      }
      ctx.restore()
    }
    const active = current.slots.find((item) => item.id === selected)
    if (active) {
      const x0 = active.x * width, y0 = active.y * height, x1 = (active.x + active.w) * width, y1 = (active.y + active.h) * height
      const bounds = target.getBoundingClientRect()
      const handleW = 10 * width / (bounds.width || width), handleH = 10 * height / (bounds.height || height)
      ctx.strokeStyle = '#ee6d35'
      ctx.lineWidth = 3
      ctx.strokeRect(x0 + 1.5, y0 + 1.5, Math.max(0, x1 - x0 - 3), Math.max(0, y1 - y0 - 3))
      ctx.fillStyle = '#ee6d35'
      for (const [x, y] of [[x0, (y0 + y1) / 2], [x1, (y0 + y1) / 2], [(x0 + x1) / 2, y0], [(x0 + x1) / 2, y1]]) {
        ctx.fillRect(x! - handleW / 2, y! - handleH / 2, handleW, handleH)
      }
    }
  }
  onMount(() => {
    canvasWrap.addEventListener('gesturestart', gestureStart, { passive: false })
    canvasWrap.addEventListener('gesturechange', gestureChange, { passive: false })
    canvasWrap.addEventListener('gestureend', gestureEnd, { passive: false })
    const observer = new ResizeObserver(() => draw(canvas, layout, project.assets, previews, selectedSlot, slot, snapGuides))
    const viewportObserver = new ResizeObserver(() => {
      viewportWidth = canvasWrap.clientWidth
      viewportHeight = canvasWrap.clientHeight
    })
    observer.observe(canvas)
    viewportObserver.observe(canvasWrap)
    const cleanup = () => {
      observer.disconnect()
      viewportObserver.disconnect()
      canvasWrap.removeEventListener('gesturestart', gestureStart)
      canvasWrap.removeEventListener('gesturechange', gestureChange)
      canvasWrap.removeEventListener('gestureend', gestureEnd)
    }
    if (!isTauri()) {
      message = 'Run PhotoJig as a desktop app to use project and export features.'
      return cleanup
    }
    let unlisten: (() => void) | undefined
    getCurrentWindow().onCloseRequested(async (event) => {
      if (busy) {
        event.preventDefault()
        message = 'Wait for the current operation to finish before closing.'
      } else if (dirty) {
        event.preventDefault()
        try {
          if (await discardChanges()) await getCurrentWindow().destroy()
        } catch (error) { message = `Cannot close window: ${String(error)}` }
      }
    }).then((fn) => { unlisten = fn }).catch((error: unknown) => { message = `Cannot register close confirmation: ${String(error)}` })
    return () => { cleanup(); unlisten?.() }
  })
</script>

<svelte:head><title>PhotoJig</title></svelte:head>
<svelte:window on:keydown={workspaceKey} on:keyup={(event) => { if (event.code === 'Space') spaceDown = false }} on:blur={() => { spaceDown = false }} on:pointerdown={workspacePointerDown} />

<div class="app">
  <aside class="panel">
    <header class="brand"><div class="brand-mark"><Grid2X2 size={23} aria-hidden="true" /></div><div><h1>PhotoJig</h1><p>COLLAGE STUDIO</p></div></header>
    <div class="progress-panel" role="status" aria-live="polite">
      {#if progress}
        <div>{progress.label}</div>
        <progress value={progress.completed} max={progress.total} aria-label={progress.label}></progress>
        <span>{progress.completed} / {progress.total}</span>
      {:else}
        <p class="status">{message}</p>
      {/if}
    </div>
    <fieldset disabled={busy}>
    <div class="project-name" title={projectPath ?? 'Unsaved project'}>
      <span>{projectPath?.split(/[\\/]/).pop() ?? 'Untitled project'}</span><span>{dirty ? '●' : '✓'}</span>
    </div>
    <div class="button-row">
      <button disabled={busy} on:click={() => run(newDocument)}><FilePlus size={14} aria-hidden="true" />New</button>
      <button disabled={busy} on:click={() => run(openDocument)}><FolderOpen size={14} aria-hidden="true" />Open</button>
      <button disabled={busy} on:click={() => run(async () => { await saveCurrent() })}><Save size={14} aria-hidden="true" />Save</button>
      <button disabled={busy} on:click={() => run(async () => { await saveCurrent(true) })}><SaveAll size={14} aria-hidden="true" />Save as</button>
    </div>

    <section>
      <div class="section-title"><h2>Layout settings</h2><button class="small" disabled={busy} on:click={() => run(removeLayout)}><Trash2 size={14} aria-hidden="true" />Delete</button></div>
      <label>Name <input bind:value={layout.name} /></label>
      <label>Puzzle size
        <select value={layout.pieces} on:change={(event) => { setPreset(Number(event.currentTarget.value)); event.currentTarget.value = String(layout.pieces) }}>
          {#each presets as preset}<option value={preset.pieces}>{preset.pieces} pieces · {preset.widthCm} × {preset.heightCm} cm</option>{/each}
        </select>
      </label>
      <div class="inline"><span>{layout.widthCm} × {layout.heightCm} cm</span><button class="small" on:click={swapOrientation}><RotateCw size={14} aria-hidden="true" />Swap orientation</button></div>
      <div class="two-col">
        <label>Border (mm)<input type="number" min="0" max="100" step="0.5" value={layout.borderMm} on:change={(event) => { layout.borderMm = Math.max(0, Math.min(100, Number(event.currentTarget.value))); event.currentTarget.value = String(layout.borderMm); project = project }} /></label>
        <label>Border color<input type="color" bind:value={layout.borderColor} /></label>
      </div>
    </section>

    <section>
      <div class="section-title"><h2>Photos</h2><button class="small accent" disabled={busy} on:click={() => run(importPhotos)}><ImagePlus size={14} aria-hidden="true" />Import</button></div>
      {#if project.assets.length}
        <div class="asset-actions"><button class="text-button" on:click={() => selectedAssets = project.assets.map((item) => item.id)}><CheckCheck size={13} aria-hidden="true" />Select all</button><button class="text-button" on:click={() => selectedAssets = []}><X size={13} aria-hidden="true" />Clear</button><span>{selectedAssets.length} selected</span></div>
        <div class="asset-list">
          {#each project.assets as item (item.id)}
            <label class="asset-item"><input type="checkbox" checked={selectedAssets.includes(item.id)} on:change={(event) => toggleAsset(item.id, event.currentTarget.checked)} />
              {#if previews[item.id]}<img src={previews[item.id].src} alt="" />{:else if pendingPreviews.has(item.id)}<span class="loading" aria-label="Preparing preview">…</span>{:else}<span class="missing" aria-label="Preview unavailable"><ImageOff size={16} aria-hidden="true" /></span>{/if}
              <span class="asset-name">{item.name}</span></label>
          {/each}
        </div>
      {:else}<p class="hint">Import photos to start creating a layout.</p>{/if}
      <label>Arrangement<select bind:value={arrangement}><option value="grid">Optimized grid</option><option value="mixed">Mixed tiles</option></select></label>
      <button class="full primary" disabled={busy || selectedAssets.length === 0} on:click={() => run(generate)}><LayoutGrid size={15} aria-hidden="true" />Generate layout</button>
    </section>

    <section>
      <div class="section-title"><h2>Selected slot</h2><span class="muted">{slot ? 'Editing' : 'None'}</span></div>
      {#if slot}
        <label>Photo<select bind:value={slot.assetId} on:change={() => { ratio = 'free'; project = project }}><option value={null}>Empty slot</option>{#each project.assets as item}<option value={item.id} class:used={usedAssetIds.has(item.id)}>{item.name}{usedAssetIds.has(item.id) ? ' (used in layout)' : ''}</option>{/each}</select></label>
        <div class="button-row photo-navigation">
          <button disabled={!previousUnused} on:click={() => previousUnused && usePhoto(previousUnused)}><ChevronLeft size={14} aria-hidden="true" />Previous unused</button>
          <button disabled={!nextUnused} on:click={() => nextUnused && usePhoto(nextUnused)}>Next unused<ChevronRight size={14} aria-hidden="true" /></button>
        </div>
        <label>Resize mode<select bind:value={resizeMode}><option value="neighbors">Adjust neighbors</option><option value="free">Free resize</option></select></label>
        <details>
          <summary>Slot measurements</summary>
        <div class="two-col">
          <label>Width (%)<input type="number" min="1" max="100" step="1" value={Math.round(slot.w * 1000) / 10} on:change={(event) => { resizeSelected('w', Number(event.currentTarget.value) / 100); event.currentTarget.value = String(Math.round(slot!.w * 1000) / 10) }} /></label>
          <label>Height (%)<input type="number" min="1" max="100" step="1" value={Math.round(slot.h * 1000) / 10} on:change={(event) => { resizeSelected('h', Number(event.currentTarget.value) / 100); event.currentTarget.value = String(Math.round(slot!.h * 1000) / 10) }} /></label>
        </div>
        {#if resizeMode === 'free'}
          <div class="two-col">
            <label>Left (%)<input type="number" min="0" max="100" step="1" value={Math.round(slot.x * 1000) / 10} on:change={(event) => { slot!.x = Math.max(0, Math.min(1 - slot!.w, Number(event.currentTarget.value) / 100)); event.currentTarget.value = String(Math.round(slot!.x * 1000) / 10); project = project }} /></label>
            <label>Top (%)<input type="number" min="0" max="100" step="1" value={Math.round(slot.y * 1000) / 10} on:change={(event) => { slot!.y = Math.max(0, Math.min(1 - slot!.h, Number(event.currentTarget.value) / 100)); event.currentTarget.value = String(Math.round(slot!.y * 1000) / 10); project = project }} /></label>
          </div>
        {/if}
        </details>
        <label>Aspect ratio<select value={ratio} on:change={(event) => { setRatio(event.currentTarget.value); event.currentTarget.value = ratio }}><option value="free">Current</option><option value="original" disabled={!asset}>Original</option><option value="1">1:1</option><option value="1.3333333333">4:3</option><option value="0.75">3:4</option><option value="1.5">3:2</option><option value="0.6666666667">2:3</option><option value="1.7777777778">16:9</option></select></label>
        <label class="check"><input type="checkbox" bind:checked={slot.locked} /> Lock aspect ratio</label>
        <div class="button-row"><button on:click={() => splitSelected('right')}><SplitSquareHorizontal size={14} aria-hidden="true" />Split right</button><button on:click={() => splitSelected('below')}><SplitSquareVertical size={14} aria-hidden="true" />Split below</button></div>
        <button class="full" on:click={() => { swapFrom = swapFrom ? null : slot!.id; message = swapFrom ? 'Select another slot to swap photos. Press Escape to cancel.' : 'Swap cancelled.'; canvasWrap.focus() }}><ArrowLeftRight size={14} aria-hidden="true" />{swapFrom ? 'Cancel swap' : 'Swap photos'}</button>
        <div class="button-row"><button on:click={() => moveSlot(-1)}><ArrowDown size={14} aria-hidden="true" />Send backward</button><button on:click={() => moveSlot(1)}><ArrowUp size={14} aria-hidden="true" />Bring forward</button></div>
        <button class="full" on:click={() => run(deleteSelectedSlot)}><Trash2 size={14} aria-hidden="true" />Delete slot</button>
        {#if asset}
          <label>Zoom <span>{slot.zoom.toFixed(2)}×</span><input type="range" min="1" max="5" step="0.01" bind:value={slot.zoom} /></label>
          <label>Rotation <span>{slot.rotation}°</span><input type="range" min="-180" max="180" step="1" bind:value={slot.rotation} /></label>
          <label>Horizontal crop<input type="range" min="-1" max="1" step="0.01" bind:value={slot.panX} /></label>
          <label>Vertical crop<input type="range" min="-1" max="1" step="0.01" bind:value={slot.panY} /></label>
        {/if}
      {:else}<p class="hint">Select a photo on the canvas to edit its slot and crop.</p>{/if}
    </section>
    <section>
      <div class="section-title"><h2>Export</h2></div>
      <label>Resolution (DPI)<input type="number" min="1" max="1200" step="1" value={dpi} on:change={(event) => { dpi = Math.max(1, Math.min(1200, Math.round(Number(event.currentTarget.value)))); event.currentTarget.value = String(dpi) }} /></label>
      <div class="button-row"><button disabled={busy} on:click={() => run(() => exportImage('png'))}><Download size={14} aria-hidden="true" />Export PNG</button><button disabled={busy} on:click={() => run(() => exportImage('jpg'))}><Download size={14} aria-hidden="true" />Export JPEG</button></div>
    </section>
    </fieldset>
  </aside>
  <main bind:this={workspace}>
    <div class="layout-navigation">
      <div class="layout-tabs" role="tablist" aria-label="Layouts">
        {#each project.layouts as item, index (item.id)}
          <button role="tab" id={`layout-tab-${item.id}`} aria-controls="layout-panel" aria-selected={item.id === selectedLayout} tabindex={item.id === selectedLayout ? 0 : -1} disabled={busy} on:click={() => changeLayout(item.id)} on:keydown={(event) => layoutTabKey(event, index)}><LayoutGrid size={14} aria-hidden="true" /><span>{item.name || 'Untitled layout'}</span></button>
        {/each}
      </div>
      <button class="small add-layout" disabled={busy} on:click={addLayout}><Plus size={14} aria-hidden="true" />Add layout</button>
    </div>
    <div class="workspace-content" role="tabpanel" id="layout-panel" aria-labelledby={`layout-tab-${selectedLayout}`} tabindex="0">
    <div class="workspace-header"><div><p class="eyebrow">YOUR CANVAS</p><h2>{layout.name}</h2></div><span>{layout.pieces} PIECES <i>·</i> {layout.widthCm} × {layout.heightCm} CM</span></div>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex a11y_no_noninteractive_element_interactions -->
    <div class="canvas-wrap" bind:this={canvasWrap} role="application" tabindex="0" aria-label="Collage preview. Select a slot, drag to pan its photo, pinch to zoom, or Command-drag to rotate. Scroll to move the workspace. With no slot selected, pinch to zoom and Space-drag to pan the workspace. In free resize mode, Option-drag to move a slot. Hold Command while moving or resizing to disable snapping. Use arrow keys to select slots." on:keydown={canvasKey} on:wheel|nonpassive={zoomAt} on:pointerdown={workspacePanDown} on:pointermove={workspacePanMove} on:pointerup={workspacePanEnd} on:pointercancel={workspacePanEnd}>
      <div class="canvas-stage">
        {#if layout.slots.length === 0}<div class="empty"><div class="empty-icon"><ImageIcon size={40} aria-hidden="true" /></div><h3>A little space for big ideas.</h3><p>Import photos and generate a layout to get started.</p></div>{/if}
        <canvas bind:this={canvas} class:blank={layout.slots.length === 0} aria-label="Collage"
          style:width={`${fitWidth * workspaceZoom}px`} style:height={`${fitHeight * workspaceZoom}px`}
          on:pointerdown={pointerDown} on:pointermove={pointerMove} on:pointerup={(event) => { if (drag?.pointerId === event.pointerId) { pendingMove = { x: event.clientX, y: event.clientY, disableSnap: event.metaKey || event.ctrlKey }; finishDrag() } }} on:pointercancel={(event) => { if (drag?.pointerId === event.pointerId) finishDrag(true) }}></canvas>
      </div>
    </div>
    <div class="workspace-footer">
      <span>{layout.slots.length} SLOTS · {selectedSlot ? 'SLOT SELECTED' : 'CLICK A SLOT TO EDIT'}</span>
      <div class="workspace-zoom">
        <button aria-label="Zoom workspace out" on:click={() => setWorkspaceZoom(workspaceZoom / 1.25)}><ZoomOut size={15} aria-hidden="true" /></button>
        <input type="range" min="25" max="400" step="1" value={Math.round(workspaceZoom * 100)} aria-label="Workspace zoom" on:input={(event) => setWorkspaceZoom(Number(event.currentTarget.value) / 100)} />
        <button aria-label="Zoom workspace in" on:click={() => setWorkspaceZoom(workspaceZoom * 1.25)}><ZoomIn size={15} aria-hidden="true" /></button>
        <button aria-label="Fit workspace" title="Fit workspace" on:click={() => setWorkspaceZoom(1)}>{Math.round(workspaceZoom * 100)}%</button>
      </div>
    </div>
    </div>
  </main>
</div>
