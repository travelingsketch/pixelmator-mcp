# pixelmator-mcp

Standalone Node.js (TypeScript) [Model Context Protocol](https://modelcontextprotocol.io/) server for inspecting, editing, and rendering open **Pixelmator Pro** (`com.apple.pixelmator` / `com.pixelmatorteam.pixelmator-x`) projects on macOS via `osascript` (JXA / AppleScript).

> **Dedicated MCP Documentation:** See [MCP.md](MCP.md) for the complete tool reference, parameter schemas, safety rules, annotations, and Pixelmator Pro scripting caveats. This server is designed as a general-purpose Pixelmator Pro MCP integration—separate from any local/personal scripts or project-specific naming conventions.

## Example Use Cases

Most of my own workflows with `pixelmator-mcp` focus on **processing and organizing layers to prepare projects for printing** (inspecting structure, adjusting layout geometry, and verifying renders with `screenshot_layers`):

1. **Resize a background and keep group text aligned:** Ask the agent to resize a background layer and proportionally resize/move all text layers in the same group so their relative positions are preserved.
2. **Center and split spreads for print:** Center all layers to the canvas and split them down the middle into separate left and right half layers.

## Warning: Take Small Steps & Back Up Frequently

> [!WARNING]
> **Review each small step and back up your `.pxd` projects often.** Pixelmator Pro's scripting engine has bugs—I have encountered, reproduced, and worked around at least one (see the verified scripting caveats in [MCP.md](MCP.md#5-verified-pixelmator-pro-scripting-caveats)). Because scripted edits mutate your live open document and macOS Autosave may write changes back to disk, keep edits in small, reviewable batches and maintain frequent backups so you never lose progress. If your agent has vision capability, it can call `screenshot_layers` after each step to help automate reviewing the rendered result.

## Requirements

- macOS with **Pixelmator Pro** (App Store classic `com.pixelmatorteam.pixelmator-x` or Apple Creator Studio `com.apple.pixelmator`)
- Node.js 24+

## Build & Test

```bash
npm install
npm run check
npm run build
npm test
```

For live macOS integration tests against an open `.pxd` document in Pixelmator Pro (writes temporary exports to gitignored `.integration-tmp/` and keeps per-feature `IT_*` result groups in the project so you can inspect them in Pixelmator Pro afterward):

```bash
PIXELMATOR_INTEGRATION=1 PIXELMATOR_IT_DOC=sample.pxd npm run test:integration
```

See [MCP.md](MCP.md#6-testing-strategy) for optional integration flags (`PIXELMATOR_IT_SAVE`, `PIXELMATOR_IT_ALLOW_DOC_MUTATIONS`, `PIXELMATOR_IT_NON_PXD_DOC`).

## MCP Client Configuration

Point your MCP client (stdio transport) to the compiled entrypoint:

```json
{
  "mcpServers": {
    "pixelmator": {
      "command": "node",
      "args": [
        "/path/to/pixelmator-mcp/dist/index.js"
      ]
    }
  }
}
```

Optionally set `"env": { "PIXELMATOR_APP": "Pixelmator Pro" }` to override automatic bundle ID / app name detection.

> **macOS Automation Permission:** The first time the server invokes `osascript` against Pixelmator Pro, macOS prompts for Automation permission under **System Settings → Privacy & Security → Automation**.

## Key Behavior & Safety Summary

- **`.pxd` only for edits:** Non-read-only tools (and `save_document`) reject non-`.pxd` or unsaved documents so layers are never accidentally flattened into PNG/JPEG. Use `save_document_as` to save a copy as `.pxd` first.
- **No internal LLM calls:** `screenshot_layers` returns the rendered PNG directly as an MCP `image` content block so your MCP client analyzes it directly.
- **Backups & Undo:** `undo`/`redo` are intentionally not exposed. Back up your `.pxd` file or undo changes directly in Pixelmator Pro.
- **Single-flight execution:** Concurrent tool calls are rejected while another Pixelmator Pro call is already running.
- **Strict inputs:** File paths must be absolute (and existing for `add_image_layer`), colors are validated in `0..255` (or `#RRGGBB`), and ambiguous layer names/paths warn on read tools and reject on mutating tools.

## Tool Overview (23 Tools)

- **Documents:** `list_open_documents`, `get_document_structure`, `save_document`, `save_document_as`
- **Layers & Transforms:** `select_layers`, `update_layer`, `duplicate_layer`, `delete_layer`, `transform_layer`, `group_layers`, `ungroup_layer`, `merge_layers`
- **Content Creation:** `add_image_layer`, `add_text_layer`, `update_text_layer`, `add_shape_layer`
- **Canvas & Adjustments:** `resize_canvas`, `resize_image`, `crop_document`, `adjust_color`, `apply_auto_enhancement`
- **Export & Screenshots:** `export_document`, `screenshot_layers`

For full details, parameters, and caveats, see [MCP.md](MCP.md).
