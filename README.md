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

PhotoJig checks for updates at startup. Use **Check for updates** beside the
app name to check manually. Update notices link to the download page; updates
are not installed automatically.

## Publish a macOS release

Run on macOS:

```sh
npm run publish
```

The interactive prompt offers a patch increment, another stable
`major.minor.patch` version, or no change. It updates the app and lockfile
versions together before building. Without an interactive terminal, the
current version is used. If a later build or notarization fails, the selected
version remains in the project for the next attempt.

This builds the host architecture's DMG, verifies its Developer ID signature,
notarizes and staples it, and copies it to `../studiotech.uk/public/photojig/`.
Older DMGs for the same architecture are moved into that folder's `archive/`.
The website must then be rebuilt and deployed; the script does not deploy it.
Set `PHOTOJIG_WEBSITE_ROOT` if the website checkout is elsewhere.

The script uses the standard Tauri `APPLE_SIGNING_IDENTITY` and notarization
environment variables. If they are not set, it invokes
`~/.local/bin/tauri-notarize` to prompt for them. Apple may prompt for the
app-specific password a second time to notarize the DMG. Alternatively, set
`PHOTOJIG_NOTARY_PROFILE` to a configured `xcrun notarytool` keychain profile
for that second notarization step. Do not commit credentials.

## Create a collage

The sidebar groups are collapsible; opening one closes the others. Selecting a
slot opens its properties, and opening another group deselects the slot.

1. Open **Photos** and import photos, or drop image files onto the app window.
   If the project has not been saved, choose a project location first. PNG,
   JPEG, WebP and TIFF images are supported; a drop containing an unsupported
   file is rejected without importing any of its files.
   Drop a single image directly onto a slot to import it and replace the slot's
   photo, resetting its crop. Drop multiple images outside slots to import them;
   multiple files dropped onto a slot are rejected.
2. Select photos, choose a puzzle size and grid or mixed tiles, and generate
   the layout. Piece counts identify the puzzle product, not the photo count.
   Choose **Custom** to enter a width and height between 1 and 200 cm.
   Unlock any locked slots before changing the canvas aspect ratio.
   The photo grid marks photos used in the active layout. Use **Show** to
   display all photos or only those unused in that layout; filtering does not
   change the selection. Under **Select**, **All** selects every project photo,
   including hidden photos, and **Unused** selects those unused in the active
   layout. Drag a photo onto a slot to replace its contents and
   reset its crop, or use the slot's unused-photo buttons without dragging.
   **Add to layout** adds selected unused photos and rearranges existing slots;
   slot contents, crop settings and locked aspect ratios are retained. If the
   layout has locks, PhotoJig may use the other arrangement to keep slot sizes
   more balanced. If neither arrangement satisfies the locks, the layout is
   unchanged.
   **Remove** removes selected photos unused by any layout from the project
   after confirmation; managed files remain on disk. Save the project to
   persist the removal.
3. Select a slot on the canvas. Drag its photo to pan, pinch to zoom, and
   Command-drag (Ctrl-drag on Windows) to rotate. Drag an edge handle to resize;
   edges snap to the canvas and other slots. Hold Command (Ctrl on Windows)
   while resizing to temporarily disable snapping. In **Layer** mode,
   Option-drag (Alt-drag on Windows) moves a slot with the same snapping;
   hold Command (Ctrl on Windows) as well to move without snapping.
   Exact measurements are available under **Dimensions**. Choose **Swap
   photos** and then another slot to exchange their photos and crop settings.
   Use **Previous unused** and **Next unused** to cycle through unused photos in
   project order; the search wraps around the list.
   The **Original** aspect ratio uses the selected photo's dimensions before
   any rotation or cropping; it is unavailable for empty slots.
   Use the lock button beside **Aspect ratio** to lock or unlock the slot.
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
   The bottom **Undo** and **Redo** buttons reverse project edits; use
   Command/Ctrl+Z to undo, Command/Ctrl+Shift+Z to redo, or Ctrl+Y to redo.
   Text fields keep their normal editing shortcuts. A drag, slider adjustment,
   or pinch is one undo step. History holds up to 50 steps (fewer for large
   projects), is session-only and resets when a
   project is opened or created; changing workspace zoom is not an edit.
   Undoing an import or removal changes the project, not the managed files on
   disk. Save the project to persist the restored state. Save As to another
   folder clears history if it refers to photos not included in the saved
   project, because those files are not copied.
   **Layer** permits gaps and overlaps; use the ordering buttons to arrange
   overlaps. **Shove** can adjust slots throughout the layout while
   preserving locked aspect ratios.
4. Add layouts using the tabs above the canvas, and name, duplicate or delete
   the active layout in **Layout settings**. A duplicate retains its slots,
   photos and edits independently of the original. Use the tabs to switch layouts; the arrow,
   Home and End keys also navigate them. Save under **Project**, then open
   **Export** to export the active layout as PNG or JPEG.
   Changing canvas proportions requires unlocking all locked slots; if blocked,
   their borders are highlighted temporarily and a message explains why. Use
   **Unlock all slots** beside the puzzle size to unlock the active layout.

Border thickness is in millimetres and applies between photos and at the outer
edge. Empty areas use the border color. Export defaults to 300 DPI and is
limited to 600 DPI; JPEG
quality is fixed at 100. PNG and JPEG contain print-resolution metadata.
Export progress shows rendered slots; encoding and saving use an indeterminate
indicator because their remaining time is not known.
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

Previews are prepared in the background and cached in `Media/.photojig-previews`
at up to 512 pixels on their longest edge. Existing projects build this cache
as they are opened; subsequent opens reuse it. The collage canvas renders at up
to 2400 pixels on its longest edge. Save As copies available cached
previews, and missing or changed previews are regenerated. The cache can be
deleted and rebuilt; exports always use the original images. Any failed
previews are reported by name. Cached previews from older sizes are not reused
and can be removed by deleting the cache folder.

Shove resizing allows adjacent rows or columns to stagger independently,
while preserving locked aspect ratios. Gap-free layouts retain coverage;
existing gaps or overlaps from Layer mode are allowed, and previously
separate slots do not overlap. Size requests are clamped when necessary.
Switch to Layer mode for unconstrained sizing. Changing a slot's aspect ratio adjusts its neighbors in
Shove mode and may rearrange them if the current arrangement cannot fit the
requested ratio. If no valid arrangement is found, the change is rejected; use
Layer mode to allow gaps or overlaps. In Layer mode it resizes only that slot.
Unlock slots before changing canvas proportions. Layout generation uses
aspect-ratio heuristics and may crop photos to fill slots.
