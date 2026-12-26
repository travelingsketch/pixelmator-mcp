# Pixelmator Pro MCP Server Documentation

This document describes the standalone **pixelmator-mcp** server contract, tool catalog, safety guarantees, and verified Pixelmator Pro scripting behavior.

> **Scope Note:** `pixelmator-mcp` is a general-purpose MCP server for Pixelmator Pro. It contains no project-specific naming conventions, layer prefixes, or local workflow assumptions (such as zine imposition or OCR scripts). Any custom workflows live outside this server and simply call the generic MCP tools documented here.

---

## 1. Architecture & Runtime

- **Transport:** MCP over `stdio` (`@modelcontextprotocol/sdk`).
- **Bridge:** Invokes `osascript -l JavaScript -` (JXA), plus targeted AppleScript commands via `osascript -e` where Pixelmator Pro's JXA bridge lacks working setters/verbs (moving layers between containers and setting multi-layer `selected layers`).
- **App Resolution Order:**
  1. `PIXELMATOR_APP` environment variable (if set)
  2. `com.apple.pixelmator` (Pixelmator Pro Creator Studio)
  3. `com.pixelmatorteam.pixelmator-x` (Pixelmator Pro classic / App Store)
  4. `"Pixelmator Pro Creator Studio"`
  5. `"Pixelmator Pro"`
- **No Internal LLM Calls:** The server never invokes external model APIs or MCP sampling. Visual inspection uses `screenshot_layers`, which returns the rendered PNG directly as an MCP `image` content block alongside JSON metadata.
- **Version:** `serverInfo.name` and `serverInfo.version` are read directly from `package.json`.

---

## 2. Safety Rules & Input Contracts

1. **`.pxd`-only mutations:**
   - Every mutating tool (plus `save_document`) runs `assertPxdDocument(doc)` and rejects documents whose file path (or unsaved name) does not end in `.pxd`.
   - Read-only / non-mutating tools (`list_open_documents`, `get_document_structure`, `screenshot_layers`, `export_document`, `select_layers`, `adjust_color` with `action: "get"`) and `save_document_as` are allowed on non-`.pxd` documents.
2. **No `undo`/`redo` tools:**
   - History commands are intentionally omitted because a single MCP call can emit multiple Pixelmator undo entries. Users are expected to back up `.pxd` files or undo directly in Pixelmator Pro.
3. **Single-flight execution:**
   - Only one JXA call runs at a time; overlapping calls are immediately rejected with `"Another Pixelmator Pro tool call is already running..."`.
4. **Absolute paths & existence checks:**
   - `filePath` and `outputPath` must be absolute path fs starting with `/` (relative paths and `~` are rejected).
   - `add_image_layer` verifies the source file exists and is a regular file before invoking Pixelmator Pro.
   - `save_document_as` requires a `.pxd` extension and creates parent directories automatically.
5. **Ambiguous layer names & paths:**
   - **Read / selection tools** (`adjust_color` with `action: "get"`, `screenshot_layers`, `select_layers`): return a `warnings` array listing all matching `path (id)`.
   - **Mutating tools** (and parent group lookups): throw an error listing all matching `path (id)` entries.
6. **Color validation:**
   - Colors passed to `add_text_layer`, `update_text_layer`, and `add_shape_layer` are validated in Node: either 6-digit hex (`#RRGGBB` / `RRGGBB`) or exactly three RGB channels (`r,g,b`) in `0..255`. Out-of-range values (e.g., `300,0,0` or `-1,0,0`) are rejected.
7. **Position writes (single write + warning):**
   - `setLayerPosition` writes `layer.position = { x, y }` **once** (no retries), reads the resulting position back, and attaches `positionWarning` if the reported coordinates differ by more than 2 px.
8. **Returned layer paths:**
   - Mutating layer/content tools use `serializeLayerInDoc` to compute the full slash-separated `path` (e.g., `group/subgroup/layer`) after renames or creation inside groups.

---

## 3. Shared Target Parameters

- **Document targeting** (`documentId`, `documentName`, `documentIndex`): defaults to frontmost open document (`documentIndex: 0`).
- **Single layer targeting** (`layerId`, `layerPath`, `layerName`, `layerIndex`): slash-separated paths (e.g., `cover/title`) or unique IDs are recommended for nested/duplicate names.
- **Multi-layer targeting** (`layerIds`, `layerPaths`, `layerNames`): accepts arrays of IDs, paths, or names.
- **Parent group targeting** (`parentGroupId`, `parentGroupPath`): supported on `add_image_layer`, `add_text_layer`, and `add_shape_layer`; defaults to the document top level when omitted.

---

## 4. Tool Catalog (23 Tools)

### Document Inspection & Saving

| Tool | Annotations (`R` / `D` / `I`) | Notes |
| :--- | :---: | :--- |
| `list_open_documents` | `true` / `false` / `true` | Lists open docs with ID, name, `filePath`, `modified`, dimensions, resolution, `colorProfile`, `currentLayerName`, and `selectedLayerNames`. |
| `get_document_structure` | `true` / `false` / `true` | Returns document metadata and recursive layer tree (`maxDepth`, `includeHidden`, `includeProperties`). |
| `save_document` | `false` / `false` / `true` | Saves an existing `.pxd` document in place. Rejects unsaved or non-`.pxd` documents. |
| `save_document_as` | `false` / `false` / `false` | Saves to a new absolute `.pxd` path (creates parent directories). Uses Pixelmator Pro's `save as new document` command (marked `hidden="yes"` in the `sdef`). |

### Layer Management & Transforms

| Tool | Annotations (`R` / `D` / `I`) | Notes |
| :--- | :---: | :--- |
| `select_layers` | `false` / `false` / `true` | Selects one or more top-level or nested layers (supports multi-selection via AppleScript `set selected layers`). Warns on ambiguous names/paths. |
| `update_layer` | `false` / `false` / `true` | Updates `name`, `visible`, `opacity` (0–100), `locked`, `clippingMask`, `blendMode` (28-value `sdef` enum), `x`, `y`, `width`, `height`, `rotation`. Returns full `path` and optional `positionWarning`. |
| `duplicate_layer` | `false` / `false` / `false` | Duplicates a layer, locates the new layer via recursive ID diff, explicitly applies `newName` if given, and returns full `path`. |
| `delete_layer` | `false` / `true` / `false` | Deletes a layer from the document. |
| `transform_layer` | `false` / `false` / `false` | `rotate_left`, `rotate_right`, `rotate_180`, `flip_horizontal`, or `flip_vertical`. Returns full `path`. |
| `group_layers` | `false` / `false` / `false` | Groups multiple layers with optional `groupName`. Rejects ambiguous names/paths. |
| `ungroup_layer` | `false` / `false` / `false` | Ungroups a group layer. |
| `merge_layers` | `false` / `true` / `false` | `mode`: `"specified"` (2+ layers), `"visible"`, or `"all"`. Returns `mergedLayer` with full `path`. |

### Content Creation

| Tool | Annotations (`R` / `D` / `I`) | Notes |
| :--- | :---: | :--- |
| `add_image_layer` | `false` / `false` / `false` | Imports an existing absolute `filePath` into `parentGroupId`/`parentGroupPath` (or top level if omitted). Supports optional `name`, `x`, `y`, `width`, `height`. |
| `add_text_layer` | `false` / `false` / `false` | Creates a text layer in `parentGroupId`/`parentGroupPath` (or top level). `size` is a positive integer; `color` is validated. |
| `update_text_layer` | `false` / `false` / `true` | Updates `text`, `font`, `size` (positive integer), `color`, `bold`, `italic`, `horizontalAlignment` (`left` \| `center` \| `right` \| `justify`). |
| `add_shape_layer` | `false` / `false` / `false` | Creates `rectangle` or `rounded_rectangle` (`width`, `height`, optional `cornerRadius`, `color`, `name`, `x`, `y`) in `parentGroupId`/`parentGroupPath` (or top level). |

### Canvas, Adjustments & Quick Actions

| Tool | Annotations (`R` / `D` / `I`) | Notes |
| :--- | :---: | :--- |
| `resize_canvas` | `false` / `false` / `false` | Resizes canvas without scaling layers (`width`, `height`, `relative`, `anchorPosition`). Allows negative integer deltas when `relative: true`; requires positive integers when `relative: false`. |
| `resize_image` | `false` / `true` / `false` | Resamples the document (`width`, `height`, optional `resolution`, `algorithm`). |
| `crop_document` | `false` / `true` / `false` | Crops to `bounds: [x, y, width, height]` with optional `deleteCroppedPixels`. |
| `adjust_color` | `false` / `false` / `false` | `action`: `"get"` (read-only, warns on ambiguity), `"set"`, `"apply_preset"`, or `"reset"`. Mutating actions require `.pxd` and reject ambiguity. |
| `apply_auto_enhancement` | `false` / `true` / `false` | `enhance`, `auto_white_balance`, `auto_light`, `remove_background` (selects target layer first when specified), or `super_resolution` (document-level only). |

### Export & Visual Rendering

| Tool | Annotations (`R` / `D` / `I`) | Notes |
| :--- | :---: | :--- |
| `export_document` | `false` / `false` / `true` | Exports to `PNG`, `JPEG`, `WebP`, `TIFF`, `PDF`, `PSD`, `HEIC`, or `SVG` at an absolute `outputPath`. Optional `compressionFactor` is integer `1..100`. |
| `screenshot_layers` | `true` / `false` / `true` | Renders `scope: "composite"` or isolated `scope: "layers"` (with optional `includeBackground`, `hideLocked`, `maxDimension`, `outputPath`, `fullScaleOutput`). Temp PNGs are deleted automatically when `outputPath` is omitted. When `outputPath` is set, writes the downscaled PNG by default (`fullScaleOutput: false`); set `fullScaleOutput: true` to persist full resolution while returning a downscaled MCP `image` block. |

*(Annotation columns: `R` = `readOnlyHint`, `D` = `destructiveHint`, `I` = `idempotentHint`. All tools set `openWorldHint: false`.)*

---

## 5. Verified Pixelmator Pro Scripting Caveats

Tested directly against **Pixelmator Pro Creator Studio** (`com.apple.pixelmator`):

- **`layer.position()` returns `{ x, y }` (object), not `[x, y]`.** Writing `[x, y]` silently resets the layer to `{ x: 0, y: 0 }`, while writing `{ x, y }` moves it accurately. Sliced `imageLayer`s can still ignore or distort scripted position writes, so `pixelmator-mcp` writes once and reports `positionWarning` on mismatch.
- **`px.duplicate(layer, { withProperties: { name } })` returns `undefined` and ignores `withProperties.name`.** `duplicate_layer` uses recursive ID diffing and renames explicitly afterward.
- **`doc.selectedLayers = [layer]` fails with `-1700` (`Can't convert types`), and setting `layer.selected = true` replaces the previous selection rather than adding to it.** `select_layers` uses AppleScript `set selected layers to {...}` for working multi-selection across top-level and nested layers.
- **`doc.makeImage`, `doc.makeRectangle`, and `doc.makeRoundedRectangle` insert into the currently active group context.** `add_image_layer` and `add_shape_layer` move the created layer to either the requested group or the document top level.
- **`doc.merge`, `doc.mergeVisible`, and `doc.mergeAll` return valid live layer references.**
- **`doc.crop({ bounds: [x, y, width, height], deleteMode })` expects `[x, y, width, height]`.**
- **`horizontalAlignment` uses `"justify"`** (not `"justified"`).
- **`save as new document` is marked `hidden="yes"` in the `sdef`** and requires `as: "Pixelmator Pro"`.
- **Opening PNG/JPEG via Pixelmator's default import workflow** creates an unsaved document without a file path or `.pxd` extension (correctly rejected by mutating tools until saved via `save_document_as`).
- **macOS errors `-1743` / `-600`:** `-1743` means Automation permission is missing (**System Settings → Privacy & Security → Automation**). `-600` (`Application isn't running`) appears both when Pixelmator Pro is closed and when a restricted host blocks Apple Events.

---

## 6. Testing Strategy

### Layer 1: Unit Tests (`npm test`)
Runs offline via `node --test test/unit/*.test.mjs` after building `dist/`:
- `test/unit/schemas.test.mjs` — `parseColorToRgb16`, `assertAbsolutePath`, `assertExistingFile`.
- `test/unit/image.test.mjs` — `getImageDimensions` and `ensureMaxDimension` using generated PNGs and `sips`.
- `test/unit/tools.test.mjs` — `InMemoryTransport` + MCP `Client` verifying all 23 tools, annotations, JSON schemas, and pre-JXA validation errors.

### Layer 4: Live Integration Tests (`npm run test:integration`)
Opt-in suite (`test/integration/pixelmator.integration.test.mjs`) that drives a real `dist/index.js` process via `StdioClientTransport` against Pixelmator Pro:
- **Opt-in gated:** Skips cleanly unless `PIXELMATOR_INTEGRATION=1` is set on macOS.
- **No automated `/tmp` open/save/close loops:** Automated `px.open` / `doc.save` / `doc.close` cycles on `/tmp` copies trigger macOS App Sandbox errors (`-101`, `PTFoundation.PTError error 1`) and `NSDocument` instability. Instead, open a disposable `.pxd` copy (such as `test/fixtures/sample.pxd` or `test.pxd`) once in Pixelmator Pro and target it via `PIXELMATOR_IT_DOC=<nameOrId>` (auto-detects `sample.pxd` or `test.pxd` if omitted).
- **Dedicated gitignored workspace staging (`.integration-tmp/`):** Exported PNGs and screenshots write into `<project>/.integration-tmp/<run>/` (ignored by `.gitignore`) and are deleted in `after()`. `save_document_as` is opt-in via `PIXELMATOR_IT_TEST_SAVE_AS=1` because `saveAsNewDocument` can hang or return `-101` under macOS App Sandbox when targeting an un-authorized folder.
- **Visual per-feature result groups (`IT_01_*` .. `IT_06_*`):** Each feature test creates one dedicated top-level group (`IT_01_Shapes_And_Position`, `IT_02_Text_And_Typography`, `IT_03_Duplicate_Transform_Select`, `IT_04_Ambiguous_Names`, `IT_05_Export_Image_And_RemoveBg`, and opt-in `IT_06_Doc_Mutations`) arranged across the canvas with a text result label (`ResultLabel`). Previous `IT_*` groups are cleaned up in `before()`, and the new `IT_*` groups are kept and saved in `after()` (unless `PIXELMATOR_IT_SAVE=0`) so you can open the project in Pixelmator Pro afterward and inspect every feature visually.
- **Opt-in destructive & non-`.pxd` checks:** Document-wide destructive checks (`merge_layers`, `crop_document`, `resize_canvas`) only run when `PIXELMATOR_IT_ALLOW_DOC_MUTATIONS=1`, and the non-`.pxd` guard test runs when `PIXELMATOR_IT_NON_PXD_DOC=<nameOrId>` is provided.
