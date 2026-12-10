<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { getVersion } from '@tauri-apps/api/app'
  import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
  import { getCurrentWindow } from '@tauri-apps/api/window'
  import { ask, open, save } from '@tauri-apps/plugin-dialog'
  import { fetch as tauriFetch } from '@tauri-apps/plugin-http'
  import { openUrl } from '@tauri-apps/plugin-opener'
  import { ArrowDown, ArrowLeftRight, ArrowUp, CheckCheck, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, CircleDashed, CopyPlus, Download, FilePlus, FolderOpen, Grid2X2, Image as ImageIcon, ImageOff, ImagePlus, LayoutGrid, Lock, LockOpen, Plus, Redo2, RefreshCw, RotateCw, Save, SaveAll, SplitSquareHorizontal, SplitSquareVertical, Trash2, Undo2, X, ZoomIn, ZoomOut } from '@lucide/svelte'
  import { History } from './history'
  import { addPhotosToLayout, customPuzzleSize, duplicateLayout, findUnusedAsset, generateGrid, generateMixed, imageGeometry, newLayout, newProject, presets, resizeSlot, setCustomDimension, setSlotAspectRatio, snapPosition, splitSlot, swapSlotImages, type Asset, type Layout, type Project, type Slot } from './model'
  import { checkForUpdate, DOWNLOAD_URL } from './updates'

  const canvasResolution = 2400
  const overlayScale = canvasResolution / 1200

  type Progress = { label: string; completed: number; total: number; detail?: string } | { label: string; completed?: never; total?: never }
  interface ImportProgress { completed: number; total: number; name: string }
  type ExportProgress = { phase: 'rendering'; completed: number; total: number } | { phase: 'encoding' }
  interface ImportTarget { layoutId: string; slotId: string }

  let project: Project = newProject()
  let projectPath: string | null = null
  let savedJson = JSON.stringify(project)
  const history = new History(savedJson)
  let canUndo = false
  let canRedo = false
  let wheelHistoryTimer: ReturnType<typeof setTimeout> | undefined
  let selectedLayout = project.layouts[0]!.id
  let selectedSlot: string | null = null
  let openPanel: 'layout' | 'photos' | 'slot' | 'export' | null = 'layout'
  let selectedAssets: string[] = []
  let photoFilter: 'all' | 'unused' = 'all'
  let previews: Record<string, HTMLImageElement> = {}
  let pendingPreviews = new Set<string>()
  let progress: Progress | null = null
  let previewProgress: Progress | null = null
  let previewGeneration = 0
  let canvas: HTMLCanvasElement
  let overlay: HTMLCanvasElement
  let canvasWrap: HTMLDivElement
  let workspace: HTMLElement
  let viewportWidth = 0
  let viewportHeight = 0
  let workspaceZoom = 1
  let spaceDown = false
  let workspacePan: { pointerId: number; x: number; y: number; left: number; top: number } | null = null
  let message = 'Create or open a project to get started.'
  let busy = false
  let checkingUpdates = false
  let updateNotice: { kind: 'available' | 'info' | 'error'; text: string } | null = null
  let updateOpenError = ''
  let updateMounted = false
  let dpi = 300
  let arrangement: 'grid' | 'mixed' = 'grid'
  let resizeMode: 'neighbors' | 'free' = 'neighbors'
  let ratio = 'free'
  let swapFrom: string | null = null
  let drag: DragState | null = null
  let pendingMove: { x: number; y: number; disableSnap: boolean } | null = null
  let snapGuides: { axis: 'x' | 'y'; position: number }[] = []
  let photoDrag: { id: string; pointerId: number; x: number; y: number; source: HTMLDivElement; active: boolean } | null = null
  let dropTarget: string | null = null
  let blockedSlots = new Set<string>()
  let blockedSlotsVersion = 0
  let sizeWarning = ''
  let blockedSlotsTimer: ReturnType<typeof setTimeout> | undefined
  let moveFrame = 0
  let drawFrame = 0
  let gestureActive = false
  let gestureHasScale = false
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
  $: visibleAssets = photoFilter === 'unused' ? project.assets.filter((item) => !usedAssetIds.has(item.id)) : project.assets
  $: projectUsedAssetIds = new Set(project.layouts.flatMap((item) => item.slots.flatMap((entry) => entry.assetId ? [entry.assetId] : [])))
  $: selectedUnusedCount = selectedAssets.filter((id) => !usedAssetIds.has(id)).length
  $: selectedRemovableCount = selectedAssets.filter((id) => !projectUsedAssetIds.has(id)).length
  $: previousUnused = slot && findUnusedAsset(project.assets, usedAssetIds, slot.assetId, -1)
  $: nextUnused = slot && findUnusedAsset(project.assets, usedAssetIds, slot.assetId, 1)
  $: projectJson = serializeProject(project, layout, slot)
  $: dirty = projectJson !== savedJson
  $: observeHistory(projectJson)
  $: displayProgress = progress ?? previewProgress
  $: fitWidth = Math.max(1, Math.min(viewportWidth - 70, (viewportHeight - 70) * layout.widthCm / layout.heightCm))
  $: fitHeight = fitWidth * layout.heightCm / layout.widthCm
  $: if (canvas && layout) scheduleDraw(canvas, layout, project.assets, previews, slot)
  $: if (overlay && canvas && layout) drawOverlay(overlay, canvas, layout, selectedSlot, snapGuides, dropTarget)

  function serializeProject(current: Project, _layout: Layout, _slot: Slot | undefined) {
    return JSON.stringify(current)
  }
  function updateHistoryButtons() {
    canUndo = history.canUndo
    canRedo = history.canRedo
  }
  function observeHistory(snapshot: string) {
    history.observe(snapshot)
    updateHistoryButtons()
  }
  function beginHistory() {
    endWheelHistory()
    history.begin(JSON.stringify(project))
    updateHistoryButtons()
  }
  function endHistory() {
    history.end(JSON.stringify(project))
    updateHistoryButtons()
  }
  function endWheelHistory() {
    if (wheelHistoryTimer === undefined) return
    clearTimeout(wheelHistoryTimer)
    wheelHistoryTimer = undefined
    endHistory()
  }
  function resetHistory() {
    if (wheelHistoryTimer !== undefined) clearTimeout(wheelHistoryTimer)
    wheelHistoryTimer = undefined
    history.reset(JSON.stringify(project))
    updateHistoryButtons()
  }
  function historyRange(node: HTMLInputElement) {
    const keydown = (event: KeyboardEvent) => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) beginHistory()
    }
    node.addEventListener('pointerdown', beginHistory)
    node.addEventListener('pointerup', endHistory)
    node.addEventListener('pointercancel', endHistory)
    node.addEventListener('keydown', keydown)
    node.addEventListener('keyup', endHistory)
    node.addEventListener('blur', endHistory)
    return { destroy() {
      node.removeEventListener('pointerdown', beginHistory)
      node.removeEventListener('pointerup', endHistory)
      node.removeEventListener('pointercancel', endHistory)
      node.removeEventListener('keydown', keydown)
      node.removeEventListener('keyup', endHistory)
      node.removeEventListener('blur', endHistory)
    } }
  }
  function applyHistory(direction: 'undo' | 'redo') {
    if (busy) return
    if (drag) finishDrag(true)
    endWheelHistory()
    if (pinch?.slotId) endHistory()
    pinch = null
    gestureActive = false
    gestureHasScale = false
    const snapshot = direction === 'undo' ? history.undo(JSON.stringify(project)) : history.redo(JSON.stringify(project))
    updateHistoryButtons()
    if (snapshot === undefined) return
    clearSizeWarning()
    const oldAssets = JSON.stringify(project.assets)
    const restored: Project = JSON.parse(snapshot)
    project = restored
    if (!restored.layouts.some((item) => item.id === selectedLayout)) selectedLayout = restored.layouts[0]!.id
    const currentLayout = restored.layouts.find((item) => item.id === selectedLayout)!
    if (!currentLayout.slots.some((item) => item.id === selectedSlot)) {
      selectedSlot = null
      if (openPanel === 'slot') openPanel = 'layout'
    }
    const assetIds = new Set(restored.assets.map((item) => item.id))
    selectedAssets = selectedAssets.filter((id) => assetIds.has(id))
    swapFrom = null
    ratio = 'free'
    if (oldAssets !== JSON.stringify(restored.assets) && projectPath) void loadPreviews(projectPath, restored.assets, true)
    message = direction === 'undo' ? 'Undone.' : 'Redone.'
  }

  async function run(action: () => Promise<void>) {
    if (busy) return
    endWheelHistory()
    observeHistory(JSON.stringify(project))
    busy = true
    try { await action() } catch (error) { message = String(error) } finally { busy = false; progress = null }
  }

  async function checkUpdates(showCurrent = false) {
    if (checkingUpdates) return
    checkingUpdates = true
    try {
      const [current, target] = await Promise.all([getVersion(), invoke<{ platform: string; arch: string }>('update_target')])
      const update = await checkForUpdate(current, target.platform, target.arch, tauriFetch)
      if (!updateMounted) return
      if (update.kind === 'available') updateNotice = { kind: 'available', text: `PhotoJig ${update.version} is available.` }
      else if (showCurrent) updateNotice = { kind: 'info', text: update.kind === 'current' ? `PhotoJig ${current} is up to date.` : 'No release is available for this platform yet.' }
      updateOpenError = ''
    } catch (error) {
      console.error('Update check failed:', error)
      if (updateMounted && showCurrent) updateNotice = { kind: 'error', text: `Update check failed: ${String(error)}` }
    } finally {
      checkingUpdates = false
    }
  }

  async function openDownload() {
    try { await openUrl(DOWNLOAD_URL); updateOpenError = '' }
    catch (error) { updateOpenError = `Cannot open download page: ${String(error)}` }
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
    const moved = !!projectPath && path !== projectPath
    const mediaMoved = moved && projectPath!.replace(/[\\/][^\\/]+$/, '') !== path.replace(/[\\/][^\\/]+$/, '')
    const currentMedia = new Set(project.assets.map((item) => item.path))
    const historyHasOtherMedia = mediaMoved && history.someSnapshot((snapshot) =>
      (JSON.parse(snapshot) as Project).assets.some((item) => !currentMedia.has(item.path)))
    if (projectPath && moved) {
      await invoke('save_project_as', { oldPath: projectPath, newPath: path, project })
    } else {
      await invoke('save_project', { path, project })
    }
    projectPath = path
    if (moved) void loadPreviews(path, project.assets, true, true)
    savedJson = JSON.stringify(project)
    if (historyHasOtherMedia) resetHistory()
    message = historyHasOtherMedia ? 'Project saved. Undo history cleared because older photos were not copied.' : 'Project saved.'
    return true
  }

  async function newDocument() {
    if (!await discardChanges()) return
    clearSizeWarning()
    project = newProject()
    projectPath = null
    selectedLayout = project.layouts[0]!.id
    selectedSlot = null
    openPanel = 'layout'
    selectedAssets = []
    previews = {}
    pendingPreviews = new Set()
    previewGeneration++
    previewProgress = null
    swapFrom = null
    savedJson = JSON.stringify(project)
    resetHistory()
    message = 'New project. Save it before importing photos.'
  }

  async function loadPreviews(path: string, assets: Asset[], reuse = false, refreshCache = false) {
    const generation = ++previewGeneration
    if (!reuse) previews = {}
    const needed = refreshCache ? assets : assets.filter((item) => !previews[item.id])
    pendingPreviews = new Set(needed.map((item) => item.id))
    const errors: string[] = []
    let nextIndex = 0
    let completed = 0
    previewProgress = needed.length ? { label: 'Preparing previews', completed, total: needed.length } : null
    async function worker() {
      while (generation === previewGeneration) {
        const item = needed[nextIndex++]
        if (!item) return
        try {
          const args = { path, relative: item.path, width: item.width, height: item.height }
          function readImage(url: string) {
            return new Promise<HTMLImageElement>((resolve, reject) => {
              const next = new Image()
              next.onload = () => resolve(next)
              next.onerror = () => reject(new Error('Preview image could not be displayed'))
              next.src = url
            })
          }
          let image: HTMLImageElement
          const url = await invoke<string>('image_preview', { ...args, regenerate: false })
          if (generation !== previewGeneration) return
          try {
            image = await readImage(url)
          } catch {
            if (generation !== previewGeneration) return
            const replacement = await invoke<string>('image_preview', { ...args, regenerate: true })
            image = await readImage(replacement)
          }
          if (generation !== previewGeneration) return
          previews[item.id] = image
          previews = previews
        } catch (error) {
          if (generation !== previewGeneration) return
          errors.push(`${item.name}: ${String(error)}`)
        }
        pendingPreviews.delete(item.id)
        pendingPreviews = pendingPreviews
        previewProgress = { label: 'Preparing previews', completed: ++completed, total: needed.length }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, needed.length) }, () => worker()))
    if (generation !== previewGeneration) return
    previewProgress = null
    if (errors.length) message = `Some photos could not be loaded:\n${errors.join('\n')}`
  }

  async function openDocument() {
    if (!await discardChanges()) return
    const path = await open({ title: 'Open project', multiple: false,
      filters: [{ name: 'PhotoJig project', extensions: ['photojig'] }] })
    if (!path) return
    const loaded = await invoke<Project>('open_project', { path })
    if (!loaded.layouts.length) throw new Error('Project contains no layouts.')
    clearSizeWarning()
    project = loaded
    projectPath = path
    selectedLayout = project.layouts[0]!.id
    selectedSlot = null
    openPanel = 'layout'
    swapFrom = null
    selectedAssets = project.assets.map((item) => item.id)
    savedJson = JSON.stringify(project)
    resetHistory()
    message = 'Project opened.'
    void loadPreviews(path, project.assets)
  }

  async function importPhotos() {
    if (!projectPath && !await saveCurrent()) return
    const sources = await open({ title: 'Import photos', multiple: true,
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'tif', 'tiff'] }] })
    if (sources?.length) await importSources(sources)
  }
  async function importSources(sources: string[], target?: ImportTarget) {
    if (!sources.length || (!projectPath && !await saveCurrent()) || !projectPath) return
    progress = { label: 'Importing photos', completed: 0, total: sources.length }
    await tick()
    const onProgress = new Channel<ImportProgress>()
    let importing = true
    onProgress.onmessage = ({ completed, total, name }) => {
      if (importing) progress = { label: `Importing: ${name}`, completed, total }
    }
    try {
      project = await invoke<Project>('import_images', { path: projectPath, project, sources, onProgress, target })
    } finally { importing = false }
    savedJson = JSON.stringify(project)
    selectedAssets = project.assets.map((item) => item.id)
    message = target ? 'Imported photo into the slot.' : `Imported ${sources.length} photo${sources.length === 1 ? '' : 's'}.`
    void loadPreviews(projectPath, project.assets, true)
  }

  async function exportImage(extension: 'png' | 'jpg') {
    if (!projectPath && !await saveCurrent()) return
    if (!projectPath) return
    const output = await save({ title: `Export ${extension.toUpperCase()}`, defaultPath: `${layout.name}.${extension}`,
      filters: [{ name: extension === 'png' ? 'PNG image' : 'JPEG image', extensions: [extension] }] })
    if (!output) return
    progress = { label: 'Preparing export…' }
    await tick()
    const onProgress = new Channel<ExportProgress>()
    let exporting = true
    onProgress.onmessage = (update) => {
      if (!exporting) return
      progress = update.phase === 'rendering'
        ? { label: 'Rendering export', completed: update.completed, total: update.total, detail: `${Math.floor(update.completed / 1000)} / ${update.total / 1000} slots` }
        : { label: 'Encoding and saving export…' }
    }
    try {
      await invoke('export_layout', { path: projectPath, project, layoutId: layout.id, output, dpi, onProgress })
    } finally { exporting = false }
    message = `Exported ${output}`
  }

  function changeLayout(id: string) {
    clearSizeWarning()
    selectedLayout = id
    deselect()
  }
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
    openPanel = 'layout'
  }
  function copyLayout() {
    const copy = duplicateLayout(layout, project.layouts)
    project.layouts.push(copy)
    project = project
    changeLayout(copy.id)
    openPanel = 'layout'
    message = 'Layout duplicated.'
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
  async function addSelectedPhotos() {
    const additions = project.assets.filter((item) => selectedAssets.includes(item.id) && !usedAssetIds.has(item.id))
    if (!additions.length) { message = 'Select photos not already used in this layout.'; return }
    if (layout.slots.length && !await ask('Adding photos will rearrange and resize the existing slots. Continue?', { title: 'Add to layout', kind: 'warning' })) return
    await tick()
    const result = addPhotosToLayout(layout, project.assets, additions, arrangement)
    if (typeof result === 'string') { message = result; return }
    layout.slots = result
    deselect()
    project = project
    message = `Added ${additions.length} photo${additions.length === 1 ? '' : 's'} to the layout.`
  }
  async function removeSelectedPhotos() {
    const removable = project.assets.filter((item) => selectedAssets.includes(item.id) && !projectUsedAssetIds.has(item.id))
    if (!removable.length) { message = 'Selected photos are used in a layout and cannot be removed.'; return }
    const skipped = selectedAssets.length - removable.length
    const detail = skipped ? ` ${skipped} selected photo${skipped === 1 ? ' is' : 's are'} used in a layout and will be kept.` : ''
    if (!await ask(`Remove ${removable.length} photo${removable.length === 1 ? '' : 's'} from this project? Files on disk will be kept.${detail}`, { title: 'Remove photos', kind: 'warning' })) return
    const removed = new Set(removable.map((item) => item.id))
    project.assets = project.assets.filter((item) => !removed.has(item.id))
    selectedAssets = selectedAssets.filter((id) => !removed.has(id))
    previews = Object.fromEntries(Object.entries(previews).filter(([id]) => !removed.has(id)))
    project = project
    if (projectPath) void loadPreviews(projectPath, project.assets, true)
    message = `Removed ${removable.length} photo${removable.length === 1 ? '' : 's'} from the project. Files were kept.`
  }
  function fileNameParts(name: string): [string, string] {
    const characters = Array.from(name)
    return characters.length > 20 ? [characters.slice(0, -12).join(''), characters.slice(-12).join('')] : [name, '']
  }
  function photoDragStart(event: PointerEvent, id: string) {
    if (busy || !event.isPrimary || event.button !== 0 || event.pointerType === 'touch'
      || (event.target instanceof Element && event.target.closest('input'))) return
    photoDrag = { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY, source: event.currentTarget as HTMLDivElement, active: false }
  }
  function photoDragCancel() {
    if (photoDrag?.source.hasPointerCapture(photoDrag.pointerId)) photoDrag.source.releasePointerCapture(photoDrag.pointerId)
    photoDrag = null
    dropTarget = null
  }
  function photoTarget(x: number, y: number) {
    return document.elementFromPoint(x, y) === canvas ? slotAt(x, y) : undefined
  }
  function photoDragMove(event: PointerEvent) {
    if (!photoDrag || photoDrag.pointerId !== event.pointerId) return
    if (busy || !(event.buttons & 1)) { photoDragCancel(); return }
    if (!photoDrag.active) {
      if (Math.hypot(event.clientX - photoDrag.x, event.clientY - photoDrag.y) < 5) return
      if (!photoDrag.source.isConnected) { photoDragCancel(); return }
      photoDrag.source.setPointerCapture(event.pointerId)
      photoDrag.active = true
    }
    event.preventDefault()
    dropTarget = photoTarget(event.clientX, event.clientY)?.id ?? null
  }
  function photoDragEnd(event: PointerEvent) {
    if (!photoDrag || photoDrag.pointerId !== event.pointerId) return
    const target = !busy && photoDrag.active ? photoTarget(event.clientX, event.clientY) : undefined
    const photo = project.assets.find((item) => item.id === photoDrag?.id)
    if (target && photo) {
      Object.assign(target, { assetId: photo.id, rotation: 0, zoom: 1, panX: 0, panY: 0 })
      project = project
      message = `Added ${photo.name} to the slot.`
    }
    photoDragCancel()
  }
  function preventWebviewDrop(event: DragEvent) {
    event.preventDefault()
    if (!isTauri() && event.dataTransfer?.files.length) message = 'File import requires the desktop app.'
  }
  function clearSizeWarning() {
    if (blockedSlotsTimer !== undefined) clearTimeout(blockedSlotsTimer)
    blockedSlotsTimer = undefined
    blockedSlots = new Set()
    sizeWarning = ''
  }
  function warnLockedSlots() {
    clearSizeWarning()
    blockedSlots = new Set(layout.slots.filter((item) => item.locked).map((item) => item.id))
    blockedSlotsVersion++
    const count = blockedSlots.size
    sizeWarning = `${count} locked slot${count === 1 ? '' : 's'} prevent${count === 1 ? 's' : ''} this change. Unlock ${count === 1 ? 'its' : 'their'} aspect ratio${count === 1 ? '' : 's'}.`
    message = sizeWarning
    blockedSlotsTimer = setTimeout(() => {
      blockedSlots = new Set()
      blockedSlotsTimer = undefined
    }, 3000)
  }
  function unlockAllSlots() {
    for (const item of layout.slots) item.locked = false
    clearSizeWarning()
    project = project
    message = 'Unlocked all slots in this layout.'
  }
  function setPreset(pieces: number) {
    if (pieces === customPuzzleSize) {
      clearSizeWarning()
      layout.pieces = customPuzzleSize
      project = project
      return
    }
    const preset = presets.find((item) => item.pieces === pieces)
    if (!preset) return
    const portrait = layout.widthCm < layout.heightCm
    const newWidth = portrait ? preset.heightCm : preset.widthCm
    const newHeight = portrait ? preset.widthCm : preset.heightCm
    if (layout.slots.some((item) => item.locked) && newWidth / newHeight !== layout.widthCm / layout.heightCm) {
      warnLockedSlots()
      return
    }
    if (sizeWarning) message = 'Puzzle size updated.'
    clearSizeWarning()
    layout.pieces = preset.pieces
    layout.widthCm = newWidth
    layout.heightCm = newHeight
    project = project
  }
  function changeCustomDimension(axis: 'widthCm' | 'heightCm', input: HTMLInputElement) {
    const error = setCustomDimension(layout, axis, input.valueAsNumber)
    if (error === 'invalid') {
      message = 'Enter a dimension between 1 and 200 cm.'
    } else if (error === 'locked') {
      warnLockedSlots()
    } else {
      clearSizeWarning()
      project = project
      message = 'Puzzle size updated.'
    }
    input.value = String(layout[axis])
  }
  function swapOrientation() {
    if (layout.widthCm !== layout.heightCm && layout.slots.some((item) => item.locked)) {
      warnLockedSlots()
      return
    }
    if (sizeWarning) message = 'Orientation updated.'
    clearSizeWarning()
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
    selectSlot(empty.id)
    swapFrom = null
    project = project
    message = `Created an empty slot ${direction}. Use an unused photo or drop one onto it.`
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
    selectSlot(target.id)
    swapFrom = null
    project = project
    message = 'Photos swapped.'
  }
  function deselect() {
    if (drag) finishDrag(true)
    if (swapFrom) { swapFrom = null; message = 'Swap cancelled.' }
    if (selectedSlot && openPanel === 'slot') openPanel = 'layout'
    selectedSlot = null
    ratio = 'free'
  }
  function selectSlot(id: string) {
    if (sizeWarning) message = blockedSlots.has(id)
      ? 'Unlock this slot’s aspect ratio in Slot properties.'
      : 'Select a highlighted slot to unlock its aspect ratio.'
    sizeWarning = ''
    selectedSlot = id
    ratio = 'free'
    openPanel = 'slot'
  }
  function togglePanel(panel: NonNullable<typeof openPanel>) {
    const next = openPanel === panel ? null : panel
    if (panel !== 'slot' || next === null) deselect()
    openPanel = next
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
    const textEditing = target instanceof Element && target.closest('input:not([type="range"]):not([type="checkbox"]):not([type="color"]), textarea, [contenteditable="true"]')
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !textEditing) {
      const key = event.key.toLowerCase()
      if (key === 'z' || (key === 'y' && !event.shiftKey)) {
        event.preventDefault()
        applyHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo')
        return
      }
    }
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
      if (hit) selectSlot(hit.id)
      else deselect()
      return
    }
    if (!slot) return
    if (!edge && event.altKey && resizeMode !== 'free') {
      message = 'Switch to Layer mode to move a slot.'
      return
    }
    const bounds = canvas.getBoundingClientRect()
    endWheelHistory()
    beginHistory()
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
    endHistory()
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId)
    if (deselectClick) deselect()
  }
  function gestureStart(event: Event) {
    event.preventDefault()
    endWheelHistory()
    gestureActive = true
    gestureHasScale = false
    pinch = null
    if (busy) return
    if (!slot) {
      pinch = { initialZoom: workspaceZoom, slotId: null }
    } else if (slot.assetId) {
      beginHistory()
      pinch = { initialZoom: slot.zoom, slotId: slot.id }
    }
  }
  function gestureChange(event: Event) {
    event.preventDefault()
    if (!pinch || !('scale' in event) || typeof event.scale !== 'number'
      || !Number.isFinite(event.scale) || event.scale <= 0) return
    if (!gestureHasScale && event.scale === 1) return
    gestureHasScale = true
    if (pinch.slotId === null) {
      if (!selectedSlot) setWorkspaceZoom(pinch.initialZoom * event.scale)
    } else if (slot?.id === pinch.slotId && slot.assetId) {
      const next = Math.max(1, Math.min(5, pinch.initialZoom * event.scale))
      if (next !== slot.zoom) { slot.zoom = next; project = project }
    }
  }
  function gestureEnd(event: Event) {
    event.preventDefault()
    if (pinch?.slotId) endHistory()
    gestureActive = false
    gestureHasScale = false
    pinch = null
  }
  function zoomAt(event: WheelEvent) {
    if (!event.ctrlKey) return
    event.preventDefault()
    if (busy || (gestureActive && gestureHasScale)) return
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvasWrap.clientHeight : 1)
    const scale = Math.exp(-delta * 0.0015)
    if (!slot) {
      setWorkspaceZoom(workspaceZoom * scale)
    } else if (slot.assetId) {
      if (!gestureActive && wheelHistoryTimer === undefined) beginHistory()
      slot.zoom = Math.max(1, Math.min(5, slot.zoom * scale))
      project = project
      if (!gestureActive) {
        if (wheelHistoryTimer !== undefined) clearTimeout(wheelHistoryTimer)
        wheelHistoryTimer = setTimeout(() => { wheelHistoryTimer = undefined; endHistory() }, 250)
      }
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
    selectSlot(layout.slots[(index + direction + layout.slots.length) % layout.slots.length]!.id)
  }
  function scheduleDraw(target: HTMLCanvasElement, current: Layout, assets: Asset[], images: Record<string, HTMLImageElement>, activeSlot: Slot | undefined) {
    if (drawFrame) cancelAnimationFrame(drawFrame)
    drawFrame = requestAnimationFrame(() => {
      drawFrame = 0
      draw(target, current, assets, images, activeSlot)
    })
  }
  function canvasSize(current: Layout) {
    return {
      width: current.widthCm >= current.heightCm ? canvasResolution : Math.round(canvasResolution * current.widthCm / current.heightCm),
      height: current.heightCm >= current.widthCm ? canvasResolution : Math.round(canvasResolution * current.heightCm / current.widthCm),
    }
  }
  function draw(target: HTMLCanvasElement, current: Layout, assets: Asset[], images: Record<string, HTMLImageElement>, _activeSlot: Slot | undefined) {
    const { width, height } = canvasSize(current)
    if (target.width !== width) target.width = width
    if (target.height !== height) target.height = height
    const ctx = target.getContext('2d')
    if (!ctx) return
    const assetsById = new Map(assets.map((item) => [item.id, item]))
    ctx.fillStyle = current.borderColor
    ctx.fillRect(0, 0, width, height)
    for (const item of current.slots) {
      const { x0, y0, x1, y1, left, top, right, bottom } = contentRect(current, item, width, height)
      ctx.fillStyle = current.borderColor
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0)
      const w = right - left, h = bottom - top
      const photo = item.assetId ? assetsById.get(item.assetId) : undefined
      const image = item.assetId ? images[item.assetId] : undefined
      if (!item.assetId && w > 0 && h > 0) {
        ctx.fillStyle = '#e2e3dc'
        ctx.fillRect(left, top, w, h)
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
  }
  function drawOverlay(target: HTMLCanvasElement, base: HTMLCanvasElement, current: Layout, selected: string | null, guides: typeof snapGuides, dropId: string | null) {
    const { width, height } = canvasSize(current)
    if (target.width !== width) target.width = width
    if (target.height !== height) target.height = height
    const ctx = target.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, width, height)
    const bounds = base.getBoundingClientRect()
    const fontSize = 12 * width / (bounds.width || width)
    ctx.fillStyle = '#75776b'
    ctx.font = `${fontSize}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const [index, item] of current.slots.entries()) {
      if (item.assetId) continue
      const { left, top, right, bottom } = contentRect(current, item, width, height)
      const w = right - left, h = bottom - top
      if (w >= fontSize * 5 && h >= fontSize * 2) {
        ctx.save()
        for (const later of current.slots.slice(index + 1)) {
          const x = Math.round(later.x * width), y = Math.round(later.y * height)
          const r = Math.round((later.x + later.w) * width), b = Math.round((later.y + later.h) * height)
          if (x >= right || r <= left || y >= bottom || b <= top) continue
          ctx.beginPath()
          ctx.rect(0, 0, width, height)
          ctx.rect(x, y, r - x, b - y)
          ctx.clip('evenodd')
        }
        ctx.fillText('Empty slot', left + w / 2, top + h / 2, w)
        ctx.restore()
      }
    }
    if (guides.length) {
      ctx.save()
      ctx.strokeStyle = '#ee6d35'
      ctx.lineWidth = 2 * overlayScale
      ctx.setLineDash([8 * overlayScale, 5 * overlayScale])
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
    const drop = current.slots.find((item) => item.id === dropId)
    if (drop) {
      ctx.save()
      ctx.fillStyle = '#ee6d3540'
      ctx.fillRect(drop.x * width, drop.y * height, drop.w * width, drop.h * height)
      ctx.strokeStyle = '#ee6d35'
      ctx.lineWidth = 3 * overlayScale
      ctx.strokeRect(drop.x * width, drop.y * height, drop.w * width, drop.h * height)
      ctx.restore()
    }
    const active = current.slots.find((item) => item.id === selected)
    if (active) {
      const x0 = active.x * width, y0 = active.y * height, x1 = (active.x + active.w) * width, y1 = (active.y + active.h) * height
      const handleW = 10 * width / (bounds.width || width), handleH = 10 * height / (bounds.height || height)
      ctx.strokeStyle = '#ee6d35'
      const strokeWidth = 3 * overlayScale
      ctx.lineWidth = strokeWidth
      ctx.strokeRect(x0 + strokeWidth / 2, y0 + strokeWidth / 2, Math.max(0, x1 - x0 - strokeWidth), Math.max(0, y1 - y0 - strokeWidth))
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
    const observer = new ResizeObserver(() => {
      if (overlay && canvas) drawOverlay(overlay, canvas, layout, selectedSlot, snapGuides, dropTarget)
    })
    const viewportObserver = new ResizeObserver(() => {
      viewportWidth = canvasWrap.clientWidth
      viewportHeight = canvasWrap.clientHeight
    })
    observer.observe(canvas)
    viewportObserver.observe(canvasWrap)
    const cleanup = () => {
      if (wheelHistoryTimer !== undefined) clearTimeout(wheelHistoryTimer)
      if (blockedSlotsTimer !== undefined) clearTimeout(blockedSlotsTimer)
      observer.disconnect()
      viewportObserver.disconnect()
      if (drawFrame) cancelAnimationFrame(drawFrame)
      canvasWrap.removeEventListener('gesturestart', gestureStart)
      canvasWrap.removeEventListener('gesturechange', gestureChange)
      canvasWrap.removeEventListener('gestureend', gestureEnd)
    }
    if (!isTauri()) {
      message = 'Run PhotoJig as a desktop app to use project and export features.'
      return cleanup
    }
    updateMounted = true
    void checkUpdates()
    let unlisten: (() => void) | undefined
    let unlistenDrop: (() => void) | undefined
    let disposed = false
    let logicalDropPositions: boolean | undefined
    let fileCount = 0
    void invoke<boolean>('drag_positions_are_logical').then((value) => { logicalDropPositions = value })
      .catch((error: unknown) => { if (!disposed) message = `Cannot determine file drop coordinates: ${String(error)}` })
    getCurrentWindow().onDragDropEvent(({ payload }) => {
      if (payload.type === 'leave') { fileCount = 0; dropTarget = null; return }
      if (payload.type === 'enter') fileCount = payload.paths.length
      if (logicalDropPositions === undefined) {
        dropTarget = null
        if (payload.type === 'drop') message = 'Cannot locate the file drop. Try again after the app finishes starting.'
        return
      }
      const scale = logicalDropPositions ? 1 : window.devicePixelRatio
      const target = photoTarget(payload.position.x / scale, payload.position.y / scale)
      if (payload.type !== 'drop') {
        dropTarget = !busy && fileCount === 1 ? target?.id ?? null : null
        return
      }
      fileCount = 0
      dropTarget = null
      if (busy) { message = 'Wait for the current operation to finish before importing photos.'; return }
      if (!payload.paths.length) { message = 'No files were available to import.'; return }
      if (target && payload.paths.length !== 1) {
        message = 'Drop one photo on a slot, or drop multiple photos outside the slots.'
        return
      }
      const destination = target ? { layoutId: layout.id, slotId: target.id } : undefined
      void run(() => importSources(payload.paths, destination))
    }).then((fn) => { if (disposed) fn(); else unlistenDrop = fn })
      .catch((error: unknown) => { if (!disposed) message = `Cannot enable file drops: ${String(error)}` })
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
    }).then((fn) => { if (disposed) fn(); else unlisten = fn }).catch((error: unknown) => { if (!disposed) message = `Cannot register close confirmation: ${String(error)}` })
    return () => { disposed = true; updateMounted = false; photoDragCancel(); cleanup(); unlistenDrop?.(); unlisten?.() }
  })
</script>

<svelte:head><title>PhotoJig</title></svelte:head>
<svelte:window on:keydown={workspaceKey} on:keyup={(event) => { if (event.code === 'Space') spaceDown = false }} on:blur={() => { spaceDown = false; photoDragCancel() }} on:pointerdown={workspacePointerDown} on:pointermove={photoDragMove} on:pointerup={photoDragEnd} on:pointercancel={(event) => { if (photoDrag?.pointerId === event.pointerId) photoDragCancel() }} on:dragover|preventDefault on:drop={preventWebviewDrop} />

<div class="app">
  <aside class="panel">
    <header class="brand"><div class="brand-mark"><Grid2X2 size={23} aria-hidden="true" /></div><div><h1>PhotoJig</h1><p>COLLAGE STUDIO</p></div>{#if isTauri()}<button class="check-updates" disabled={checkingUpdates} title="Check for updates" aria-label="Check for updates" on:click={() => checkUpdates(true)}><RefreshCw size={14} aria-hidden="true" /></button>{/if}</header>
    {#if updateNotice}
      <div class="update-notice" role="status">
        <div>
          <span>{updateNotice.text}</span>
          {#if updateNotice.kind === 'available'}<button class="update-link" on:click={openDownload}>Download</button>{/if}
          {#if updateOpenError}<div class="update-error">{updateOpenError}</div>{/if}
        </div>
        <button class="update-dismiss" aria-label="Dismiss update notice" on:click={() => { updateNotice = null; updateOpenError = '' }}><X size={14} aria-hidden="true" /></button>
      </div>
    {/if}
    <div class="progress-panel" role="status" aria-live="polite">
      {#if displayProgress}
        <div class="progress-heading">
          <span title={displayProgress.label}>{displayProgress.label}</span>
          {#if displayProgress.completed !== undefined}<span>{displayProgress.detail ?? `${displayProgress.completed} / ${displayProgress.total}`}</span>{/if}
        </div>
        {#if displayProgress.completed !== undefined}
          <progress value={displayProgress.completed} max={displayProgress.total} aria-label={displayProgress.label}></progress>
        {:else}
          <progress aria-label={displayProgress.label}></progress>
        {/if}
      {:else}
        <div class="status" title={message}>{message}</div>
      {/if}
    </div>
    <fieldset disabled={busy}>
    <section>
      <div class="project-header">
        <h2 class="panel-heading">Project</h2>
        <div class="project-name" title={projectPath ?? 'Unsaved project'}>
          <span>{projectPath?.split(/[\\/]/).pop() ?? 'Untitled project'}</span><span role="img" aria-label={dirty ? 'Unsaved changes' : 'No unsaved changes'}>{dirty ? '●' : '✓'}</span>
        </div>
      </div>
      <div class="button-row">
        <button disabled={busy} on:click={() => run(newDocument)}><FilePlus size={14} aria-hidden="true" />New</button>
        <button disabled={busy} on:click={() => run(openDocument)}><FolderOpen size={14} aria-hidden="true" />Open</button>
        <button disabled={busy} on:click={() => run(async () => { await saveCurrent() })}><Save size={14} aria-hidden="true" />Save</button>
        <button disabled={busy} on:click={() => run(async () => { await saveCurrent(true) })}><SaveAll size={14} aria-hidden="true" />Save as</button>
      </div>
    </section>

    <section>
      <h2 class="panel-heading"><button class="panel-toggle" aria-expanded={openPanel === 'layout'} aria-controls="layout-controls" on:click={() => togglePanel('layout')}>Layout settings<ChevronDown size={16} aria-hidden="true" /></button></h2>
      <div id="layout-controls" hidden={openPanel !== 'layout'}>
      <div class="layout-control-row">
        <label>Name <input value={layout.name} on:input={(event) => { layout.name = event.currentTarget.value; project = project }} on:focus={beginHistory} on:blur={endHistory} /></label>
        <button aria-label="Duplicate layout" title="Duplicate layout" on:click={copyLayout}><CopyPlus size={14} aria-hidden="true" /></button>
        <button disabled={busy} on:click={() => run(removeLayout)}><Trash2 size={14} aria-hidden="true" />Delete</button>
      </div>
      <div class="layout-control-row">
        <label>Puzzle size <span>{layout.widthCm} × {layout.heightCm} cm</span>
          <select value={layout.pieces} on:change={(event) => { setPreset(Number(event.currentTarget.value)); event.currentTarget.value = String(layout.pieces) }}>
            {#each presets as preset}<option value={preset.pieces}>{preset.pieces} pieces · {preset.widthCm} × {preset.heightCm} cm</option>{/each}
            <option value={customPuzzleSize}>Custom</option>
          </select>
        </label>
        <button aria-label="Swap orientation" title="Swap orientation" on:click={swapOrientation}><RotateCw size={14} aria-hidden="true" /></button>
        <button aria-label="Unlock all slots" title="Unlock all slots in this layout" disabled={!layout.slots.some((item) => item.locked)} on:click={unlockAllSlots}><LockOpen size={14} aria-hidden="true" /></button>
      </div>
      {#if layout.pieces === customPuzzleSize}
        <div class="two-col">
          <label>Width (cm)<input type="number" min="1" max="200" step="any" value={layout.widthCm} on:change={(event) => changeCustomDimension('widthCm', event.currentTarget)} /></label>
          <label>Height (cm)<input type="number" min="1" max="200" step="any" value={layout.heightCm} on:change={(event) => changeCustomDimension('heightCm', event.currentTarget)} /></label>
        </div>
      {/if}
      {#if sizeWarning}<p class="size-warning" role="alert">{sizeWarning}</p>{/if}
      <div class="two-col">
        <label>Border (mm)<input type="number" min="0" max="100" step="0.5" value={layout.borderMm} on:change={(event) => { layout.borderMm = Math.max(0, Math.min(100, Number(event.currentTarget.value))); event.currentTarget.value = String(layout.borderMm); project = project }} /></label>
        <label>Border color<input type="color" bind:value={layout.borderColor} on:focus={beginHistory} on:change={endHistory} on:blur={endHistory} /></label>
      </div>
      </div>
    </section>

    <section>
      <h2 class="panel-heading"><button class="panel-toggle" aria-expanded={openPanel === 'photos'} aria-controls="photo-controls" on:click={() => togglePanel('photos')}>Photos<ChevronDown size={16} aria-hidden="true" /></button></h2>
      <div id="photo-controls" hidden={openPanel !== 'photos'}>
      <div class="section-actions">
        <button class="small accent" disabled={busy} on:click={() => run(importPhotos)}><ImagePlus size={14} aria-hidden="true" />Import</button>
        {#if project.assets.length}
          <label class="photo-filter">Show
            <select bind:value={photoFilter}><option value="all">All</option><option value="unused">Unused</option></select>
          </label>
        {/if}
      </div>
      {#if project.assets.length}
        <div class="asset-actions" role="group" aria-label="Photo selection">
          <span class="asset-actions-label">Select</span>
          <button class="text-button" title="Select all project photos" on:click={() => selectedAssets = project.assets.map((item) => item.id)}><CheckCheck size={13} aria-hidden="true" />All</button>
          <button class="text-button" title="Select photos unused in this layout" on:click={() => selectedAssets = project.assets.filter((item) => !usedAssetIds.has(item.id)).map((item) => item.id)}><CircleDashed size={13} aria-hidden="true" />Unused</button>
          <button class="text-button" on:click={() => selectedAssets = []}><X size={13} aria-hidden="true" />Clear</button>
          <span class="asset-selection-count">{selectedAssets.length} selected</span>
        </div>
        {#if visibleAssets.length}
        <div class="asset-list" role="list" aria-label="Project photos">
          {#each visibleAssets as item (item.id)}
            {@const nameParts = fileNameParts(item.name)}
            <div class="asset-item" role="listitem" on:pointerdown={(event) => photoDragStart(event, item.id)} on:lostpointercapture={(event) => { if (photoDrag?.pointerId === event.pointerId) photoDragCancel() }}>
              <label title={item.name}>
                <input type="checkbox" aria-label={`Select ${item.name}`} checked={selectedAssets.includes(item.id)} on:change={(event) => toggleAsset(item.id, event.currentTarget.checked)} />
                <span class="asset-thumbnail">
                  {#if previews[item.id]}<img src={previews[item.id].src} alt="" draggable="false" />{:else if pendingPreviews.has(item.id)}<span class="loading" aria-label="Preparing preview">…</span>{:else}<span class="missing" aria-label="Preview unavailable"><ImageOff size={20} aria-hidden="true" /></span>{/if}
                  {#if usedAssetIds.has(item.id)}<span class="asset-used" role="img" aria-label="Used in current layout" title="Used in current layout"><CheckCircle2 size={16} aria-hidden="true" /></span>{/if}
                </span>
                <span class="asset-name" aria-hidden="true"><span>{nameParts[0]}</span><span>{nameParts[1]}</span></span>
              </label>
            </div>
          {/each}
        </div>
        {:else}<p class="hint">All photos are used in this layout.</p>{/if}
        <div class="button-row asset-buttons">
          <button disabled={busy || selectedRemovableCount === 0} on:click={() => run(removeSelectedPhotos)}><Trash2 size={14} aria-hidden="true" />Remove</button>
          <button class="primary" disabled={busy || selectedUnusedCount === 0} on:click={() => run(addSelectedPhotos)}><Plus size={14} aria-hidden="true" />Add to layout</button>
        </div>
      {:else}<p class="hint">Import photos to start creating a layout.</p>{/if}
      <label>Arrangement<select bind:value={arrangement}><option value="grid">Optimized grid</option><option value="mixed">Mixed tiles</option></select></label>
      <button class="full primary" disabled={busy || selectedAssets.length === 0} on:click={() => run(generate)}><LayoutGrid size={15} aria-hidden="true" />Generate layout</button>
      </div>
    </section>

    <section>
      <h2 class="panel-heading"><button class="panel-toggle" aria-expanded={openPanel === 'slot'} aria-controls="slot-controls" on:click={() => togglePanel('slot')}>Slot properties<ChevronDown size={16} aria-hidden="true" /></button></h2>
      <div id="slot-controls" hidden={openPanel !== 'slot'}>
      {#if slot}
       <div class="slot-content">
       <div class="slot-photo"><span>Photo</span><span title={asset?.name ?? ''}>{asset?.name ?? (slot.assetId ? 'Photo unavailable' : 'Empty slot')}</span></div>
       <div class="button-row">
          <button disabled={!previousUnused} on:click={() => previousUnused && usePhoto(previousUnused)}><ChevronLeft size={14} aria-hidden="true" />Previous unused</button>
          <button disabled={!nextUnused} on:click={() => nextUnused && usePhoto(nextUnused)}>Next unused<ChevronRight size={14} aria-hidden="true" /></button>
        </div>
        <div class="slot-sizing-row">
          <label>Resize mode<select bind:value={resizeMode}><option value="neighbors">Shove</option><option value="free">Layer</option></select></label>
          <div class="layout-control-row">
            <label>Aspect ratio<select value={ratio} on:change={(event) => { setRatio(event.currentTarget.value); event.currentTarget.value = ratio }}><option value="free">Current</option><option value="original" disabled={!asset}>Original</option><option value="1">1:1</option><option value="1.3333333333">4:3</option><option value="0.75">3:4</option><option value="1.5">3:2</option><option value="0.6666666667">2:3</option><option value="1.7777777778">16:9</option></select></label>
            <button class="aspect-lock" aria-label="Lock aspect ratio" aria-pressed={slot.locked} title={slot.locked ? 'Unlock aspect ratio' : 'Lock aspect ratio'} on:click={() => { slot!.locked = !slot!.locked; project = project }}>{#if slot.locked}<Lock size={14} aria-hidden="true" />{:else}<LockOpen size={14} aria-hidden="true" />{/if}</button>
          </div>
        </div>
        <div class="button-row"><button on:click={() => splitSelected('right')}><SplitSquareHorizontal size={14} aria-hidden="true" />Split right</button><button on:click={() => splitSelected('below')}><SplitSquareVertical size={14} aria-hidden="true" />Split below</button></div>
        <div class="button-row"><button on:click={() => moveSlot(-1)}><ArrowDown size={14} aria-hidden="true" />Send backward</button><button on:click={() => moveSlot(1)}><ArrowUp size={14} aria-hidden="true" />Bring forward</button></div>
        <div class="button-row"><button on:click={() => { swapFrom = swapFrom ? null : slot!.id; message = swapFrom ? 'Select another slot to swap photos. Press Escape to cancel.' : 'Swap cancelled.'; canvasWrap.focus() }}><ArrowLeftRight size={14} aria-hidden="true" />{swapFrom ? 'Cancel swap' : 'Swap photos'}</button><button on:click={() => run(deleteSelectedSlot)}><Trash2 size={14} aria-hidden="true" />Delete slot</button></div>
        {#if asset}
          <div class="two-col">
          <label>Zoom <span>{slot.zoom.toFixed(2)}×</span><input type="range" min="1" max="5" step="0.01" bind:value={slot.zoom} use:historyRange /></label>
          <label>Rotation <span>{slot.rotation}°</span><input type="range" min="-180" max="180" step="1" bind:value={slot.rotation} use:historyRange /></label>
          </div>
          <div class="two-col">
          <label>Horizontal crop<input type="range" min="-1" max="1" step="0.01" bind:value={slot.panX} use:historyRange /></label>
          <label>Vertical crop<input type="range" min="-1" max="1" step="0.01" bind:value={slot.panY} use:historyRange /></label>
          </div>
        {/if}
        <details>
          <summary>Dimensions</summary>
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
        </div>
      {:else}<p class="hint">Select a photo on the canvas to edit its slot and crop.</p>{/if}
      </div>
    </section>
    <section>
      <h2 class="panel-heading"><button class="panel-toggle" aria-expanded={openPanel === 'export'} aria-controls="export-controls" on:click={() => togglePanel('export')}>Export<ChevronDown size={16} aria-hidden="true" /></button></h2>
      <div id="export-controls" hidden={openPanel !== 'export'}>
      <div class="export-row">
        <label>DPI<input aria-label="Resolution (DPI)" type="number" min="1" max="600" step="1" value={dpi} on:change={(event) => { dpi = Math.max(1, Math.min(600, Math.round(Number(event.currentTarget.value)))); event.currentTarget.value = String(dpi) }} /></label>
        <button disabled={busy} on:click={() => run(() => exportImage('png'))}><Download size={14} aria-hidden="true" />Export PNG</button>
        <button disabled={busy} on:click={() => run(() => exportImage('jpg'))}><Download size={14} aria-hidden="true" />Export JPEG</button>
      </div>
      </div>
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
    <div class="workspace-header"><div><p class="eyebrow">YOUR CANVAS</p><h2>{layout.name}</h2></div><span>{layout.pieces === customPuzzleSize ? 'CUSTOM' : `${layout.pieces} PIECES`} <i>·</i> {layout.widthCm} × {layout.heightCm} CM</span></div>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex a11y_no_noninteractive_element_interactions -->
    <div class="canvas-wrap" bind:this={canvasWrap} role="application" tabindex="0" aria-label="Collage preview. Select a slot, drag to pan its photo, pinch to zoom, or Command-drag to rotate. Scroll to move the workspace. With no slot selected, pinch to zoom and Space-drag to pan the workspace. In Layer mode, Option-drag to move a slot. Hold Command while moving or resizing to disable snapping. Use arrow keys to select slots." on:keydown={canvasKey} on:wheel|nonpassive={zoomAt} on:pointerdown={workspacePanDown} on:pointermove={workspacePanMove} on:pointerup={workspacePanEnd} on:pointercancel={workspacePanEnd}>
      <div class="canvas-stage">
        {#if layout.slots.length === 0}<div class="empty"><div class="empty-icon"><ImageIcon size={40} aria-hidden="true" /></div><h3>A little space for big ideas.</h3><p>Import photos and generate a layout to get started.</p></div>{/if}
        <div class="canvas-frame">
        <canvas bind:this={canvas} class:blank={layout.slots.length === 0} aria-label="Collage"
          style:width={`${fitWidth * workspaceZoom}px`} style:height={`${fitHeight * workspaceZoom}px`}
          on:pointerdown={pointerDown} on:pointermove={pointerMove} on:pointerup={(event) => { if (drag?.pointerId === event.pointerId) { pendingMove = { x: event.clientX, y: event.clientY, disableSnap: event.metaKey || event.ctrlKey }; finishDrag() } }} on:pointercancel={(event) => { if (drag?.pointerId === event.pointerId) finishDrag(true) }}></canvas>
        <canvas bind:this={overlay} class="canvas-overlay" aria-hidden="true"></canvas>
        {#if blockedSlots.size}
          {#key blockedSlotsVersion}
            <svg class="blocked-overlay" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
              {#each layout.slots as item (item.id)}
                {#if blockedSlots.has(item.id) && item.locked}
                  <rect x={item.x} y={item.y} width={item.w} height={item.h} fill="none" stroke="#fff" stroke-width="6" vector-effect="non-scaling-stroke" />
                  <rect x={item.x} y={item.y} width={item.w} height={item.h} fill="none" stroke="#c62020" stroke-width="3" vector-effect="non-scaling-stroke" />
                {/if}
              {/each}
            </svg>
          {/key}
        {/if}
        </div>
      </div>
    </div>
    <div class="workspace-footer">
      <span>{layout.slots.length} SLOTS · {selectedSlot ? 'SLOT SELECTED' : 'CLICK A SLOT TO EDIT'}</span>
      <div class="workspace-zoom">
        <button aria-label="Undo" title="Undo (⌘Z / Ctrl+Z)" aria-keyshortcuts="Meta+Z Control+Z" disabled={busy || !canUndo} on:click={() => applyHistory('undo')}><Undo2 size={15} aria-hidden="true" /></button>
        <button aria-label="Redo" title="Redo (⌘⇧Z / Ctrl+Shift+Z or Ctrl+Y)" aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z Control+Y" disabled={busy || !canRedo} on:click={() => applyHistory('redo')}><Redo2 size={15} aria-hidden="true" /></button>
        <button aria-label="Zoom workspace out" on:click={() => setWorkspaceZoom(workspaceZoom / 1.25)}><ZoomOut size={15} aria-hidden="true" /></button>
        <input type="range" min="25" max="400" step="1" value={Math.round(workspaceZoom * 100)} aria-label="Workspace zoom" on:input={(event) => setWorkspaceZoom(Number(event.currentTarget.value) / 100)} />
        <button aria-label="Zoom workspace in" on:click={() => setWorkspaceZoom(workspaceZoom * 1.25)}><ZoomIn size={15} aria-hidden="true" /></button>
        <button aria-label="Fit workspace" title="Fit workspace" on:click={() => setWorkspaceZoom(1)}>{Math.round(workspaceZoom * 100)}%</button>
      </div>
    </div>
    </div>
  </main>
</div>
