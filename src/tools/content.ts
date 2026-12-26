import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runJxa } from "../jxa/runner.js";
import {
  assertExistingFile,
  documentTargetFields,
  layerTargetFields,
  okJson,
  parentGroupTargetFields,
  parseColorToRgb16,
  toolError
} from "./schemas.js";

const colorSchema = z
  .string()
  .optional()
  .describe("RGB color as hex '#RRGGBB' or comma-separated 'r,g,b' with each channel in 0..255.");

export function registerContentTools(server: McpServer) {
  server.registerTool(
    "add_image_layer",
    {
      title: "Add Image Layer",
      description:
        "Import an image file from disk as a new image layer at the document top level or inside a target group layer.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...parentGroupTargetFields,
        filePath: z.string().describe("Absolute path to an existing image file to insert."),
        name: z.string().optional().describe("Optional name for the new image layer."),
        x: z.number().optional().describe("Optional X position in pixels."),
        y: z.number().optional().describe("Optional Y position in pixels."),
        width: z.number().positive().optional().describe("Optional target width in pixels."),
        height: z.number().positive().optional().describe("Optional target height in pixels.")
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
        await assertExistingFile(args.filePath, "filePath");
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          PixelmatorBridge.assertPxdDocument(doc);

          let targetGroup = null;
          if (__ARGS__.parentGroupId || __ARGS__.parentGroupPath) {
            const resolved = PixelmatorBridge.resolveLayer(doc, {
              layerId: __ARGS__.parentGroupId,
              layerPath: __ARGS__.parentGroupPath
            });
            if (!resolved.isGroup) {
              throw new Error("Target parent '" + resolved.path + "' is not a group layer.");
            }
            targetGroup = resolved;
          }

          const beforeIds = new Set(PixelmatorBridge.collectAllLayers(doc).map(item => item.id));
          doc.makeImage({ from: Path(__ARGS__.filePath) });
          let found = PixelmatorBridge.collectAllLayers(doc).find(item => !beforeIds.has(item.id));
          if (!found) {
            throw new Error("Image layer was created but could not be located in the document layer tree.");
          }
          found = PixelmatorBridge.moveLayerToContainer(doc, found, targetGroup);
          const created = found.layer;

          if (__ARGS__.name) created.name = __ARGS__.name;
          if (typeof __ARGS__.width === "number") created.width = __ARGS__.width;
          if (typeof __ARGS__.height === "number") created.height = __ARGS__.height;

          let posWarning = null;
          if (typeof __ARGS__.x === "number" || typeof __ARGS__.y === "number") {
            const cur = PixelmatorBridge.readPosXY(PixelmatorBridge.safeCall(() => created.position(), null));
            const posResult = PixelmatorBridge.setLayerPosition(
              created,
              typeof __ARGS__.x === "number" ? __ARGS__.x : (Number.isFinite(cur.x) ? cur.x : 0),
              typeof __ARGS__.y === "number" ? __ARGS__.y : (Number.isFinite(cur.y) ? cur.y : 0)
            );
            posWarning = posResult.warning;
          }
          const out = PixelmatorBridge.serializeLayerInDoc(doc, created, 0, true);
          if (posWarning) out.positionWarning = posWarning;
          return out;
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "add_text_layer",
    {
      title: "Add Text Layer",
      description:
        "Create a new text layer at the document top level or inside a target group layer, with optional font, size, color, and position.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...parentGroupTargetFields,
        text: z.string().describe("Text content for the new layer."),
        name: z.string().optional().describe("Layer name (defaults to first 32 chars of text)."),
        font: z.string().optional().describe("Font PostScript/family name, e.g. 'Helvetica'."),
        size: z.number().int().positive().optional().describe("Font size in points/pixels (integer)."),
        color: colorSchema,
        x: z.number().optional().describe("Optional X position in pixels."),
        y: z.number().optional().describe("Optional Y position in pixels.")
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
        const rgb16 = parseColorToRgb16(args.color);
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          PixelmatorBridge.assertPxdDocument(doc);

          let container = doc;
          if (__ARGS__.parentGroupId || __ARGS__.parentGroupPath) {
            const resolved = PixelmatorBridge.resolveLayer(doc, {
              layerId: __ARGS__.parentGroupId,
              layerPath: __ARGS__.parentGroupPath
            });
            if (!resolved.isGroup) {
              throw new Error("Target parent '" + resolved.path + "' is not a group layer.");
            }
            container = resolved.layer;
          }

          const beforeIds = new Set((PixelmatorBridge.getChildLayers(container) || []).map(l => l.id()));
          const layerName = __ARGS__.name || __ARGS__.text.slice(0, 32) || "Text";
          const spec = px.TextLayer({ name: layerName, textContent: __ARGS__.text });
          container.layers.unshift(spec);

          const created = (PixelmatorBridge.getChildLayers(container) || []).find(l => !beforeIds.has(l.id()));
          if (!created) {
            throw new Error("Failed to locate newly created text layer.");
          }

          if (__ARGS__.font) created.textContent.font = __ARGS__.font;
          if (typeof __ARGS__.size === "number") created.textContent.size = __ARGS__.size;
          if (Array.isArray(__ARGS__.rgb16)) created.textContent.color = __ARGS__.rgb16;

          let posWarning = null;
          if (typeof __ARGS__.x === "number" || typeof __ARGS__.y === "number") {
            const cur = PixelmatorBridge.readPosXY(PixelmatorBridge.safeCall(() => created.position(), null));
            const posResult = PixelmatorBridge.setLayerPosition(
              created,
              typeof __ARGS__.x === "number" ? __ARGS__.x : (Number.isFinite(cur.x) ? cur.x : 0),
              typeof __ARGS__.y === "number" ? __ARGS__.y : (Number.isFinite(cur.y) ? cur.y : 0)
            );
            posWarning = posResult.warning;
          }

          const out = PixelmatorBridge.serializeLayerInDoc(doc, created, 0, true);
          if (posWarning) out.positionWarning = posWarning;
          return out;
        `, { ...args, rgb16 });
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "update_text_layer",
    {
      title: "Update Text Layer",
      description: "Read or modify text content and rich text styling (font, size, color, bold, italic, alignment) on an existing text layer.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...layerTargetFields,
        text: z.string().optional().describe("Replacement text content."),
        font: z.string().optional().describe("Font name."),
        size: z.number().int().positive().optional().describe("Font size (integer)."),
        color: colorSchema,
        bold: z.boolean().optional().describe("Bold formatting."),
        italic: z.boolean().optional().describe("Italic formatting."),
        horizontalAlignment: z.enum(["left", "center", "right", "justify"]).optional().describe("Horizontal alignment.")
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
        const rgb16 = parseColorToRgb16(args.color);
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          PixelmatorBridge.assertPxdDocument(doc);
          const target = PixelmatorBridge.resolveLayer(doc, __ARGS__);
          const l = target.layer;

          if (typeof __ARGS__.text === "string") l.textContent = __ARGS__.text;
          if (typeof __ARGS__.font === "string") l.textContent.font = __ARGS__.font;
          if (typeof __ARGS__.size === "number") l.textContent.size = __ARGS__.size;
          if (Array.isArray(__ARGS__.rgb16)) l.textContent.color = __ARGS__.rgb16;
          if (typeof __ARGS__.bold === "boolean") l.textContent.bold = __ARGS__.bold;
          if (typeof __ARGS__.italic === "boolean") l.textContent.italic = __ARGS__.italic;
          if (typeof __ARGS__.horizontalAlignment === "string") {
            l.horizontalAlignment = __ARGS__.horizontalAlignment;
          }

          return {
            layer: PixelmatorBridge.serializeLayerInDoc(doc, l, 0, true),
            textDetails: {
              text: PixelmatorBridge.safeCall(() => l.textContent(), null),
              font: PixelmatorBridge.safeCall(() => l.textContent.font(), null),
              size: PixelmatorBridge.safeCall(() => l.textContent.size(), null),
              color: PixelmatorBridge.safeCall(() => l.textContent.color(), null),
              bold: PixelmatorBridge.safeCall(() => l.textContent.bold(), null),
              italic: PixelmatorBridge.safeCall(() => l.textContent.italic(), null)
            }
          };
        `, { ...args, rgb16 });
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "add_shape_layer",
    {
      title: "Add Shape Layer",
      description:
        "Create a rectangle or rounded rectangle shape layer at the document top level or inside a target group layer.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...parentGroupTargetFields,
        shape: z.enum(["rectangle", "rounded_rectangle"]).default("rectangle").describe("Shape type."),
        width: z.number().int().positive().describe("Width in pixels."),
        height: z.number().int().positive().describe("Height in pixels."),
        cornerRadius: z.number().min(0).optional().describe("Corner radius in pixels (for rounded_rectangle)."),
        color: colorSchema,
        name: z.string().optional().describe("Optional layer name."),
        x: z.number().optional().describe("Optional X position in pixels."),
        y: z.number().optional().describe("Optional Y position in pixels.")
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
        const rgb16 = parseColorToRgb16(args.color);
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          PixelmatorBridge.assertPxdDocument(doc);

          let targetGroup = null;
          if (__ARGS__.parentGroupId || __ARGS__.parentGroupPath) {
            const resolved = PixelmatorBridge.resolveLayer(doc, {
              layerId: __ARGS__.parentGroupId,
              layerPath: __ARGS__.parentGroupPath
            });
            if (!resolved.isGroup) {
              throw new Error("Target parent '" + resolved.path + "' is not a group layer.");
            }
            targetGroup = resolved;
          }

          const beforeIds = new Set(PixelmatorBridge.collectAllLayers(doc).map(item => item.id));

          if (__ARGS__.shape === "rounded_rectangle") {
            const opts = {
              width: Math.round(__ARGS__.width),
              height: Math.round(__ARGS__.height)
            };
            if (typeof __ARGS__.cornerRadius === "number") opts.cornerRadius = __ARGS__.cornerRadius;
            if (Array.isArray(__ARGS__.rgb16)) opts.color = __ARGS__.rgb16;
            doc.makeRoundedRectangle(opts);
          } else {
            const opts = {
              width: Math.round(__ARGS__.width),
              height: Math.round(__ARGS__.height)
            };
            if (Array.isArray(__ARGS__.rgb16)) opts.color = __ARGS__.rgb16;
            doc.makeRectangle(opts);
          }

          let found = PixelmatorBridge.collectAllLayers(doc).find(item => !beforeIds.has(item.id));
          if (!found) {
            throw new Error("Shape layer was created but could not be located in the document layer tree.");
          }
          found = PixelmatorBridge.moveLayerToContainer(doc, found, targetGroup);
          const created = found.layer;

          if (__ARGS__.name) created.name = __ARGS__.name;

          let posWarning = null;
          if (typeof __ARGS__.x === "number" || typeof __ARGS__.y === "number") {
            const cur = PixelmatorBridge.readPosXY(PixelmatorBridge.safeCall(() => created.position(), null));
            const posResult = PixelmatorBridge.setLayerPosition(
              created,
              typeof __ARGS__.x === "number" ? __ARGS__.x : (Number.isFinite(cur.x) ? cur.x : 0),
              typeof __ARGS__.y === "number" ? __ARGS__.y : (Number.isFinite(cur.y) ? cur.y : 0)
            );
            posWarning = posResult.warning;
          }
          const out = PixelmatorBridge.serializeLayerInDoc(doc, created, 0, true);
          if (posWarning) out.positionWarning = posWarning;
          return out;
        `, { ...args, rgb16 });
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );
}
