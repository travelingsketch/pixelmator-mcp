import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runJxa } from "../jxa/runner.js";
import { assertAbsolutePath, documentTargetFields, okJson, toolError } from "./schemas.js";

export function registerDocumentTools(server: McpServer) {
  server.registerTool(
    "list_open_documents",
    {
      title: "List Open Pixelmator Documents",
      description:
        "List all currently open documents in Pixelmator Pro with their ID, name, file path, pixel dimensions, resolution, color profile, and selected layer names.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async () => {
      try {
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const docs = px.documents();
          return docs.map((d, index) => {
            const selected = PixelmatorBridge.safeCall(() => d.selectedLayers(), []) || [];
            const currentLayer = PixelmatorBridge.safeCall(() => d.currentLayer(), null);
            return {
              index,
              id: PixelmatorBridge.safeCall(() => d.id(), null),
              name: PixelmatorBridge.safeCall(() => d.name(), ""),
              filePath: PixelmatorBridge.getDocFilePath(d),
              modified: Boolean(PixelmatorBridge.safeCall(() => d.modified(), false)),
              width: PixelmatorBridge.safeCall(() => d.width(), null),
              height: PixelmatorBridge.safeCall(() => d.height(), null),
              resolution: PixelmatorBridge.safeCall(() => d.resolution(), null),
              bitsPerChannel: PixelmatorBridge.safeCall(() => d.bitsPerChannel(), null),
              colorProfile: PixelmatorBridge.safeCall(() => d.colorProfile(), null),
              topLevelLayerCount: (PixelmatorBridge.safeCall(() => d.layers(), []) || []).length,
              currentLayerName: currentLayer ? PixelmatorBridge.safeCall(() => currentLayer.name(), null) : null,
              selectedLayerNames: selected.map(l => PixelmatorBridge.safeCall(() => l.name(), ""))
            };
          });
        `);
        return okJson({ documents: result });
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "get_document_structure",
    {
      title: "Get Document Layer Structure",
      description:
        "Inspect the full hierarchical layer tree (including nested group layers, text content, bounds, visibility, opacity, and lock status) of an open Pixelmator Pro document.",
      inputSchema: z.object({
        ...documentTargetFields,
        maxDepth: z.number().int().min(0).optional().describe("Maximum group nesting depth to traverse (omit for full tree)."),
        includeHidden: z.boolean().optional().default(true).describe("Include hidden layers in the returned tree."),
        includeProperties: z.boolean().optional().default(true).describe("Include extra properties like blendMode, clippingMask, and text layer content/font.")
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async (args) => {
      try {
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          const maxDepth = typeof __ARGS__.maxDepth === "number" ? __ARGS__.maxDepth : null;
          const includeHidden = __ARGS__.includeHidden !== false;
          const includeProperties = __ARGS__.includeProperties !== false;

          function filterHidden(nodes) {
            if (includeHidden) return nodes;
            return nodes
              .filter(n => n.visible)
              .map(n => n.children ? { ...n, children: filterHidden(n.children) } : n);
          }

          const topLayers = doc.layers() || [];
          const tree = topLayers.map(l =>
            PixelmatorBridge.serializeLayer(l, "", 0, maxDepth, includeProperties)
          );

          return {
            document: {
              id: PixelmatorBridge.safeCall(() => doc.id(), null),
              name: doc.name(),
              filePath: PixelmatorBridge.getDocFilePath(doc),
              width: doc.width(),
              height: doc.height(),
              resolution: PixelmatorBridge.safeCall(() => doc.resolution(), null),
              colorProfile: PixelmatorBridge.safeCall(() => doc.colorProfile(), null)
            },
            layers: filterHidden(tree)
          };
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "save_document",
    {
      title: "Save Pixelmator Document",
      description: "Save an open Pixelmator Pro .pxd document in place (rejects non-.pxd files; use save_document_as to convert).",
      inputSchema: z.object({
        ...documentTargetFields
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async (args) => {
      try {
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          const filePath = PixelmatorBridge.assertPxdDocument(doc);
          if (!filePath) {
            throw new Error("Document '" + doc.name() + "' has never been saved. Use save_document_as with a filePath.");
          }
          doc.save();
          return { saved: true, documentName: doc.name(), filePath };
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "save_document_as",
    {
      title: "Save Document As New File",
      description:
        "Save an open Pixelmator Pro document to a new .pxd file path. Note: uses Pixelmator Pro's 'save as new document' scripting command (marked hidden in the sdef).",
      inputSchema: z.object({
        ...documentTargetFields,
        filePath: z.string().describe("Destination absolute path ending in .pxd for the new document.")
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async (args) => {
      try {
        assertAbsolutePath(args.filePath, "filePath");
        if (!/\.pxd$/i.test(args.filePath)) {
          throw new Error(
            `Invalid filePath '${args.filePath}': save_document_as only saves native Pixelmator Pro (.pxd) files. Use export_document for other formats.`
          );
        }
        await fs.mkdir(path.dirname(args.filePath), { recursive: true });
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          const dest = __ARGS__.filePath;
          // 'save as new document' is marked hidden="yes" in Pixelmator Pro's sdef.
          doc.saveAsNewDocument({ in: Path(dest), as: "Pixelmator Pro" });
          return { saved: true, documentName: doc.name(), filePath: dest };
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );
}
