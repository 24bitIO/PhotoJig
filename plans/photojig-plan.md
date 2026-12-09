# PhotoJig development plan

Status: initial implementation completed; see the README for usage and current
resize limitations.

## Goal

Build a Rust/Tauri desktop app with a Svelte interface for creating photo
collages. A project can contain multiple layouts. Each layout has photo slots
with selectable aspect ratios and independently adjustable image crops, zoom
and rotation. All editing controls live in a panel on one side of the canvas.
Export layouts as PNG or JPEG with configurable borders.

## Layout presets

| Puzzle pieces | Width | Height |
| --- | ---: | ---: |
| 49 | 18 cm | 18 cm |
| 100 | 49 cm | 36 cm |
| 200 | 49 cm | 36 cm |
| 500 | 49 cm | 36 cm |
| 1000 | 70 cm | 50 cm |
| 2000 | 98 cm | 75 cm |

Keep the piece count as part of the preset identity: several presets share
dimensions. Piece counts identify puzzle products, not photo slot counts.
The dimensions are width x height in landscape, and can be swapped.

## Confirmed layout behavior

- Support both regular-grid and mixed-size rectangular arrangements.
- Generate layouts from the selected photos, using their aspect ratios to
  optimize the arrangement. The selected photos determine the initial slots,
  rather than the puzzle piece count.
- Allow slots to be resized, with a selectable and lockable aspect ratio.
- Offer two selectable resizing modes: adjust neighboring slots to keep the
  canvas filled, or resize freely with gaps and overlaps allowed.
- Allow users to bring overlapping slots forward or send them backward.
- Support arbitrary photo rotation. Photos must always cover their slots,
  including after rotation, zooming and panning.
- Allow portrait orientation by swapping preset width and height.
- Apply configurable borders between photos and around the outer edge, with a
  selectable border color.
- Default exports to 300 DPI, with an editable resolution.
- Export JPEG at fixed quality 100, without a quality control. Render empty
  slots and gaps in the selected border color.
- Target macOS and Windows initially.
- Preserve locked aspect ratios and limit a resize to the nearest valid size
  when neighboring slots cannot adjust further.
- Clamp pan and zoom to prevent exposed space; increase the minimum zoom when
  rotation requires it.
- Define and test the optimization objective and geometry constraints.

## Project and media

Clipper uses a project file beside a shared `Media` directory, requires a saved
project location before copying, stages media operations, avoids overwriting
conflicting filenames, and preserves original files. Its save implementation
validates versioned JSON and writes through a temporary file. It warns about
missing media; its documentation notes that media and project updates are not
crash-atomic as a single transaction.

Apply those principles to PhotoJig without importing Clipper's unrelated
playback, linked-media, or revision features:

- Save a versioned project document alongside `Media/`; keep managed media
  paths relative to the project folder so the folder can be moved.
- Copy imported source images into `Media/` when not already present. Define
  identity using actual file content, not filename alone: reuse matching files;
  never silently overwrite different files with the same name. Prompt for a
  resolution or otherwise use an agreed safe naming policy.
- Request a project save location before importing into an unsaved project.
  Leave original files untouched. Surface missing, unreadable and unsupported
  images and copy failures.
- Stage writes and publish safely; on failure, retain the previous project and
  report any cleanup or recovery problem. Do not promise crash-atomicity across
  both files and document.
- Define Save As behavior explicitly: same folder reuses `Media/`; another folder
  copies required managed files and leaves the original project intact. Do not
  overwrite unrelated destination files.
- Store assets once and let multiple layouts reference them. Store layout
  geometry, image assignment and transforms independently per layout.

## Proposed implementation phases

1. **First end-to-end slice:** scaffold Tauri, Rust, Svelte and TypeScript;
   create a project, import selected photos into its `Media` folder, generate
   a basic grid layout, save/reopen it, and export PNG or JPEG. Include a
   canvas and side panel, safe file handling, and focused workflow tests.
   Expand this initial slice in subsequent phases rather than treating it as
   the complete editor.
2. **Persistence and imports:** complete versioned project validation, media
   copying and reuse, conflict handling and Save As. Test failure paths and
   relocation of the project folder.
3. **Layouts and editor:** implement all presets and multiple named layouts;
   generate grid and mixed-tile arrangements from selected photo aspect ratios.
   Allow slot resizing and selectable, lockable slot ratios according to the
   agreed geometry rules. Show a canvas and one side panel for project, layout,
   slot, image and border controls. Select slots and assign images; save and
   restore all edits.
4. **Image transforms:** add aspect ratio selection, cropping/pan, zoom and
   rotation with a clearly defined transform order and coordinate system.
   Respect image orientation metadata and ensure preview and export agree.
5. **Export:** complete rendering at physical dimensions and selected DPI to
   PNG or JPEG, with borders and the border color as the background. Use fixed
   JPEG quality 100 and define rounding and resolution metadata. Run rendering off
   the UI thread, report errors and progress, and guard against excessive
   allocations; the 98 x 75 cm preset at 300 DPI is approximately
   11,575 x 8,858 pixels before rounding.
6. **Polish and validation:** add accessible labels and keyboard operation,
   unsaved-change and destructive-action confirmation, and end-to-end checks
   for new/open/save/reopen, edit and export. Document setup and usage.

## Acceptance checks

- Every preset has its specified piece label and dimensions; multiple layouts
  can be edited independently and survive save/reopen.
- Generated slots follow the agreed count, geometry and ratio rules. Crop,
  position, zoom, rotation and borders are persisted and match the export.
- Images are copied or safely reused in the project's `Media` folder; original
  files and unrelated destination files are not changed. A moved project folder
  opens with its images, and failures are visible.
- PNG and JPEG outputs have the expected pixel dimensions for the chosen
  physical size and DPI; print resolution metadata and background behavior
  match the agreed export rules.
- The largest preset exports successfully within documented resource limits;
  failure from insufficient resources is reported without a corrupt final file.
- Tests cover project validation and media conflicts, layout geometry,
  transform/render consistency, export dimensions and save/reopen; manually
  exercise the complete workflow on the agreed target platform(s).

## References inspected

- `../clipper/README.md`: project folder, import, conflict and Save As behavior.
- `../clipper/src-tauri/src/project.rs`: versioned project reads and staged saves.
- `../clipper/src-tauri/src/media.rs`: media root, directory safety and staged
  operations.
