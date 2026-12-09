# PhotoJig

PhotoJig is a Tauri desktop app for creating photo collages for puzzle sizes.
It targets macOS and Windows.

## Run and build

Install Node.js 22.18 or newer, npm, Rust and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/)
for your platform, then run:

```sh
npm install
npm run dev
```

`npm run build` creates platform bundles. `npm run build:web`, `npm test`,
and `cargo test --manifest-path src-tauri/Cargo.toml` run the frontend checks,
layout tests and Rust tests. The browser-only Vite preview does not provide
native dialogs, project file access or export.

## Create a collage

1. Import photos. If the project has not been saved, choose a project location
   first. PNG, JPEG, WebP and TIFF images are supported.
2. Select photos, choose a puzzle size and grid or mixed tiles, and generate
   the layout. Piece counts identify the puzzle product, not the photo count.
3. Select a slot on the canvas. Drag its photo to pan, pinch to zoom, and
   Command-drag (Ctrl-drag on Windows) to rotate. Drag an edge handle to resize;
   edges snap to the canvas and other slots. Hold Command (Ctrl on Windows)
   while resizing to temporarily disable snapping. In free resize mode,
   Option-drag (Alt-drag on Windows) moves a slot with the same snapping;
   hold Command (Ctrl on Windows) as well to move without snapping.
   exact measurements are available under **Slot measurements**. Choose **Swap
   photos** and then another slot to exchange their photos and crop settings.
   The photo selector marks images already used in the active layout. Use
   **Previous unused** and **Next unused** to cycle through unused photos in
   project order; the search wraps around the list.
   The **Original** aspect ratio uses the selected photo's dimensions before
   any rotation or cropping; it is unavailable for empty slots.
   **Split right** and **Split below** divide the selected slot in half and
   select a new empty slot. The original keeps its photo and crop; splitting a
   locked slot updates its locked ratio. Empty slots are marked in the preview
   and use the border color in exports.
   **Delete slot** removes the selected slot without moving its neighbors;
   the gap uses the border color and its photo remains in the project.
   The arrow keys select slots; Enter completes a swap and Escape cancels it.
   Click the selected slot or workspace background, or press Escape, to
   deselect. Scroll with two fingers to move the workspace in either direction.
   With no slot selected, pinch to zoom the workspace and hold Space while
   dragging to pan. The bottom slider and Command/Ctrl +, − and 0 control
   workspace zoom and fit.
   Free resize permits gaps and overlaps; use the ordering buttons to arrange
   overlaps. Neighbor resize can adjust slots throughout the layout while
   preserving locked aspect ratios.
4. Add layouts using the tabs above the canvas, and name or delete the active
   layout in **Layout settings**. Use the tabs to switch layouts; the arrow,
   Home and End keys also navigate them. Save the project, then export the
   active layout as PNG or JPEG.

Border thickness is in millimetres and applies between photos and at the outer
edge. Empty areas use the border color. Export defaults to 300 DPI; JPEG
quality is fixed at 100. PNG and JPEG contain print-resolution metadata.
Export is limited to 150 megapixels and requires enough memory for an RGB
image of the requested size. A 98 × 75 cm export at 300 DPI is 11,575 × 8,858
pixels and needs roughly 307 MB for the output pixel buffer alone.

## Project files

A `.photojig` file is stored next to a `Media` folder. Images are copied into
that folder, named by content hash, and reused if their contents already
exist. Original photos are never modified. Keep the project file and `Media`
folder together when moving a project. Save As to another folder copies its
managed images without overwriting conflicting files.

Project and image writes are staged, but a crash between filesystem operations
can leave an unreferenced file in `Media`. Missing or changed-dimension images
are reported. Do not edit managed files in place; import a new image instead.

Import progress includes copying and preview generation. Previews are reduced
in resolution to limit memory use; exports use the original images. Any failed
previews are reported by name.

Neighbor resizing allows adjacent rows or columns to stagger independently,
while preserving locked aspect ratios. Gap-free layouts retain coverage;
existing gaps or overlaps from free resizing are allowed, and previously
separate slots do not overlap. Size requests are clamped when necessary.
Switch to free resize for unconstrained sizing. Changing a slot's aspect ratio adjusts its neighbors in
neighbor mode and may rearrange them if the current arrangement cannot fit the
requested ratio. If no valid arrangement is found, the change is rejected; use
free mode to allow gaps or overlaps. In free mode it resizes only that slot.
Unlock slots before changing canvas proportions. Layout generation uses
aspect-ratio heuristics and may crop photos to fill slots.
