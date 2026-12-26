import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runJxa } from "../jxa/runner.js";
import {
  documentTargetFields,
  layerTargetFields,
  multiLayerTargetFields,
  okJson,
  toolError
} from "./schemas.js";

const BLEND_MODES = [
  "normal",
  "darken",
  "multiply",
  "color burn",
  "linear burn",
  "darker color",
  "lighten",
  "screen",
  "color dodge",
  "linear dodge",
  "lighter color",
  "overlay",
  "soft light",
  "hard light",
  "vivid light",
  "linear light",
  "pin light",
  "hard mix",
  "difference",
  "exclusion",
  "subtract",
  "divide",
  "hue blend mode",
  "saturation blend mode",
  "color blend mode",
  "luminosity",
  "pass through",
  "behind blend mode"
] as const;

export function registerLayerTools(server: McpServer) {
  server.registerTool(
    "select_layers",
    {
      title: "Select Layers",
      description: "Select one or more layers in an open Pixelmator Pro document by ID, path, or name.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...multiLayerTargetFields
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
          const { layers: targets, warnings } = PixelmatorBridge.resolveMultipleLayers(doc, __ARGS__, { allowAmbiguous: true });
          if (targets.length === 0) {
            throw new Error("Specify at least one layer in layerIds, layerPaths, or layerNames.");
          }
          PixelmatorBridge.selectLayersInDoc(doc, targets);
          const out = {
            documentName: doc.name(),
            selected: targets.map(t => ({ id: t.id, name: t.name, path: t.path }))
          };
          if (warnings.length > 0) out.warnings = warnings;
          return out;
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "update_layer",
    {
      title: "Update Layer Properties",
      description:
        "Modify properties of a layer: name, visibility, opacity (0-100), locked, clippingMask, blendMode, position (x/y), width, height, or rotation.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...layerTargetFields,
        name: z.string().optional().describe("New layer name."),
        visible: z.boolean().optional().describe("Layer visibility."),
        opacity: z.number().min(0).max(100).optional().describe("Opacity percentage (0-100)."),
        locked: z.boolean().optional().describe("Lock/unlock the layer."),
        clippingMask: z.boolean().optional().describe("Enable/disable clipping mask."),
        blendMode: z.enum(BLEND_MODES).optional().describe("Pixelmator blend mode name."),
        x: z.number().optional().describe("Target X position in pixels."),
        y: z.number().optional().describe("Target Y position in pixels."),
        width: z.number().positive().optional().describe("Target width in pixels."),
        height: z.number().positive().optional().describe("Target height in pixels."),
        rotation: z.number().optional().describe("Rotation angle in degrees.")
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
          PixelmatorBridge.assertPxdDocument(doc);
          const target = PixelmatorBridge.resolveLayer(doc, __ARGS__);
          const layer = target.layer;

          if (typeof __ARGS__.name === "string") layer.name = __ARGS__.name;
          if (typeof __ARGS__.visible === "boolean") layer.visible = __ARGS__.visible;
          if (typeof __ARGS__.opacity === "number") layer.opacity = Math.round(__ARGS__.opacity);
          if (typeof __ARGS__.locked === "boolean") layer.locked = __ARGS__.locked;
          if (typeof __ARGS__.clippingMask === "boolean") layer.clippingMask = __ARGS__.clippingMask;
          if (typeof __ARGS__.blendMode === "string") layer.blendMode = __ARGS__.blendMode;
          if (typeof __ARGS__.width === "number") layer.width = __ARGS__.width;
          if (typeof __ARGS__.height === "number") layer.height = __ARGS__.height;
          if (typeof __ARGS__.rotation === "number") layer.rotation = __ARGS__.rotation;

          let posWarning = null;
          if (typeof __ARGS__.x === "number" || typeof __ARGS__.y === "number") {
            const cur = PixelmatorBridge.readPosXY(PixelmatorBridge.safeCall(() => layer.position(), null));
            const curX = Number.isFinite(cur.x) ? cur.x : 0;
            const curY = Number.isFinite(cur.y) ? cur.y : 0;
            const nx = typeof __ARGS__.x === "number" ? __ARGS__.x : curX;
            const ny = typeof __ARGS__.y === "number" ? __ARGS__.y : curY;
            const posResult = PixelmatorBridge.setLayerPosition(layer, nx, ny);
            posWarning = posResult.warning;
          }

          const out = PixelmatorBridge.serializeLayerInDoc(doc, layer, 0, true);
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
    "duplicate_layer",
    {
      title: "Duplicate Layer",
      description: "Duplicate a layer and optionally rename the duplicated copy.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...layerTargetFields,
        newName: z.string().optional().describe("Optional name for the duplicated layer.")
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
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          PixelmatorBridge.assertPxdDocument(doc);
          const target = PixelmatorBridge.resolveLayer(doc, __ARGS__);
          const beforeIds = new Set(PixelmatorBridge.collectAllLayers(doc).map(item => item.id));
          px.duplicate(target.layer);
          const found = PixelmatorBridge.collectAllLayers(doc).find(item => !beforeIds.has(item.id));
          if (!found) {
            throw new Error("Duplicated layer could not be located in the document layer tree.");
          }
          if (__ARGS__.newName) {
            found.layer.name = __ARGS__.newName;
          }
          return PixelmatorBridge.serializeLayerInDoc(doc, found.layer, 0, true);
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "delete_layer",
    {
      title: "Delete Layer",
      description: "Delete a layer from an open Pixelmator Pro document.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...layerTargetFields
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async (args) => {
      try {
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          PixelmatorBridge.assertPxdDocument(doc);
          const target = PixelmatorBridge.resolveLayer(doc, __ARGS__);
          const deletedInfo = { id: target.id, name: target.name, path: target.path };
          px.delete(target.layer);
          return { deleted: deletedInfo };
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "transform_layer",
    {
      title: "Transform Layer (Rotate / Flip)",
      description: "Rotate (90 left, 90 right, 180) or flip (horizontal, vertical) a specific layer.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...layerTargetFields,
        operation: z.enum([
          "rotate_left",
          "rotate_right",
          "rotate_180",
          "flip_horizontal",
          "flip_vertical"
        ]).describe("Geometric transform to apply to the layer.")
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
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          PixelmatorBridge.assertPxdDocument(doc);
          const target = PixelmatorBridge.resolveLayer(doc, __ARGS__);
          const l = target.layer;
          switch (__ARGS__.operation) {
            case "rotate_left": l.rotateLeft(); break;
            case "rotate_right": l.rotateRight(); break;
            case "rotate_180": l.rotate180(); break;
            case "flip_horizontal": l.flipHorizontally(); break;
            case "flip_vertical": l.flipVertically(); break;
          }
          return {
            operation: __ARGS__.operation,
            layer: PixelmatorBridge.serializeLayerInDoc(doc, l, 0, true)
          };
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "group_layers",
    {
      title: "Group Layers",
      description: "Group multiple layers into a new group layer, optionally naming the group.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...multiLayerTargetFields,
        groupName: z.string().optional().describe("Name for the newly created group layer.")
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
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          PixelmatorBridge.assertPxdDocument(doc);
          const { layers: targets } = PixelmatorBridge.resolveMultipleLayers(doc, __ARGS__);
          if (targets.length === 0) {
            throw new Error("Specify at least one layer to group.");
          }
          const grp = doc.makeGroup({ from: targets.map(t => t.layer) });
          if (__ARGS__.groupName && grp) {
            grp.name = __ARGS__.groupName;
          }
          return grp
            ? PixelmatorBridge.serializeLayerInDoc(doc, grp, 1, false)
            : { groupedCount: targets.length, groupName: __ARGS__.groupName || null };
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "ungroup_layer",
    {
      title: "Ungroup Group Layer",
      description: "Ungroup an existing group layer so its child layers move up one level.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...layerTargetFields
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
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          PixelmatorBridge.assertPxdDocument(doc);
          const target = PixelmatorBridge.resolveLayer(doc, __ARGS__);
          if (!target.isGroup) {
            throw new Error("Layer '" + target.path + "' is not a group layer.");
          }
          target.layer.ungroup();
          return { ungrouped: { id: target.id, name: target.name, path: target.path } };
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "merge_layers",
    {
      title: "Merge Layers",
      description: "Merge specified layers, all visible layers, or all layers in the document into one.",
      inputSchema: z.object({
        ...documentTargetFields,
        mode: z.enum(["specified", "visible", "all"]).default("specified").describe("Which layers to merge."),
        ...multiLayerTargetFields
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async (args) => {
      try {
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          PixelmatorBridge.assertPxdDocument(doc);
          let merged = null;
          if (__ARGS__.mode === "all") {
            merged = doc.mergeAll();
          } else if (__ARGS__.mode === "visible") {
            merged = doc.mergeVisible();
          } else {
            const { layers: targets } = PixelmatorBridge.resolveMultipleLayers(doc, __ARGS__);
            if (targets.length < 2) {
              throw new Error("Specify at least 2 layers to merge when mode is 'specified'.");
            }
            merged = doc.merge({ layers: targets.map(t => t.layer) });
          }
          return {
            mode: __ARGS__.mode,
            mergedLayer: merged ? PixelmatorBridge.serializeLayerInDoc(doc, merged, 0, true) : null
          };
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );
}
