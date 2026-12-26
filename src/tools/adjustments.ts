import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runJxa } from "../jxa/runner.js";
import { documentTargetFields, layerTargetFields, okJson, toolError } from "./schemas.js";

export function registerAdjustmentTools(server: McpServer) {
  server.registerTool(
    "resize_canvas",
    {
      title: "Resize Canvas",
      description: "Resize the document canvas without scaling layers, using an optional anchor position.",
      inputSchema: z.object({
        ...documentTargetFields,
        width: z.number().int().describe("New canvas width in pixels (positive when relative=false; may be negative delta when relative=true)."),
        height: z.number().int().describe("New canvas height in pixels (positive when relative=false; may be negative delta when relative=true)."),
        relative: z.boolean().optional().default(false).describe("Treat width/height as relative offsets."),
        anchorPosition: z
          .enum([
            "top left",
            "top center",
            "top right",
            "middle left",
            "middle center",
            "middle right",
            "bottom left",
            "bottom center",
            "bottom right"
          ])
          .optional()
          .default("middle center")
          .describe("Anchor point for canvas resizing.")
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
        if (!args.relative && (args.width <= 0 || args.height <= 0)) {
          throw new Error("width and height must be positive integers when relative is false.");
        }
        const result = await runJxa(`
          const px = PixelmatorBridge.getApp();
          const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
          PixelmatorBridge.assertPxdDocument(doc);
          doc.resizeCanvas({
            width: Math.round(__ARGS__.width),
            height: Math.round(__ARGS__.height),
            relative: Boolean(__ARGS__.relative),
            anchorPosition: __ARGS__.anchorPosition || "middle center"
          });
          return {
            documentName: doc.name(),
            width: doc.width(),
            height: doc.height()
          };
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "resize_image",
    {
      title: "Resize Image",
      description: "Resample/scale the entire document image to new pixel dimensions and optional DPI resolution.",
      inputSchema: z.object({
        ...documentTargetFields,
        width: z.number().int().positive().describe("Target width in pixels."),
        height: z.number().int().positive().describe("Target height in pixels."),
        resolution: z.number().positive().optional().describe("Optional resolution in PPI/DPI."),
        algorithm: z
          .enum(["bilinear", "lanczos", "nearest", "ml super resolution"])
          .optional()
          .describe("Resampling algorithm.")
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
          const opts = {
            width: Math.round(__ARGS__.width),
            height: Math.round(__ARGS__.height)
          };
          if (typeof __ARGS__.resolution === "number") opts.resolution = __ARGS__.resolution;
          if (typeof __ARGS__.algorithm === "string") opts.algorithm = __ARGS__.algorithm;
          doc.resizeImage(opts);
          return {
            documentName: doc.name(),
            width: doc.width(),
            height: doc.height(),
            resolution: PixelmatorBridge.safeCall(() => doc.resolution(), null)
          };
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "crop_document",
    {
      title: "Crop Document",
      description: "Crop an open Pixelmator Pro document to a bounding box [x, y, width, height].",
      inputSchema: z.object({
        ...documentTargetFields,
        x: z.number().describe("Left edge X in pixels."),
        y: z.number().describe("Top edge Y in pixels."),
        width: z.number().positive().describe("Crop width in pixels."),
        height: z.number().positive().describe("Crop height in pixels."),
        deleteCroppedPixels: z.boolean().optional().default(false).describe("Whether to permanently delete cropped areas outside bounds.")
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
          doc.crop({
            bounds: [__ARGS__.x, __ARGS__.y, __ARGS__.width, __ARGS__.height],
            deleteMode: Boolean(__ARGS__.deleteCroppedPixels)
          });
          return {
            documentName: doc.name(),
            width: doc.width(),
            height: doc.height()
          };
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "adjust_color",
    {
      title: "Read or Modify Layer Color Adjustments",
      description:
        "Inspect or modify non-destructive color adjustments on a layer (exposure, brightness, contrast, saturation, vibrance, temperature, tint, highlights, shadows, blackAndWhite, sepia, etc.), apply a preset, or reset.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...layerTargetFields,
        action: z.enum(["get", "set", "apply_preset", "reset"]).default("get").describe("Action to perform."),
        presetName: z.string().optional().describe("Preset name when action='apply_preset'."),
        adjustments: z
          .object({
            temperature: z.number().int().optional(),
            tint: z.number().int().optional(),
            hue: z.number().int().optional(),
            saturation: z.number().int().optional(),
            vibrance: z.number().int().optional(),
            exposure: z.number().int().optional(),
            highlights: z.number().int().optional(),
            shadows: z.number().int().optional(),
            brightness: z.number().int().optional(),
            contrast: z.number().int().optional(),
            blackPoint: z.number().int().optional(),
            texture: z.number().int().optional(),
            clarity: z.number().int().optional(),
            blackAndWhite: z.boolean().optional(),
            sepia: z.boolean().optional(),
            invert: z.boolean().optional(),
            fade: z.number().int().optional(),
            vignette: z.boolean().optional(),
            sharpen: z.number().int().optional()
          })
          .optional()
          .describe("Color adjustment values to set when action='set'.")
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
          const isRead = __ARGS__.action === "get";
          if (!isRead) {
            PixelmatorBridge.assertPxdDocument(doc);
          }
          const target = PixelmatorBridge.resolveLayer(doc, __ARGS__, { allowAmbiguous: isRead });
          const l = target.layer;
          const ca = l.colorAdjustments;

          if (__ARGS__.action === "reset") {
            ca.reset();
          } else if (__ARGS__.action === "apply_preset") {
            if (!__ARGS__.presetName) throw new Error("presetName is required when action='apply_preset'.");
            l.applyColorAdjustmentsPreset({ name: __ARGS__.presetName });
          } else if (__ARGS__.action === "set") {
            const adj = __ARGS__.adjustments || {};
            for (const [k, v] of Object.entries(adj)) {
              if (v !== undefined) ca[k] = v;
            }
          }

          const keys = [
            "temperature", "tint", "hue", "saturation", "vibrance",
            "exposure", "highlights", "shadows", "brightness", "contrast",
            "blackPoint", "texture", "clarity", "blackAndWhite", "sepia",
            "invert", "fade", "vignette", "sharpen"
          ];
          const snapshot = {};
          for (const k of keys) {
            snapshot[k] = PixelmatorBridge.safeCall(() => ca[k](), null);
          }

          const out = {
            layer: { id: target.id, name: target.name, path: target.path },
            action: __ARGS__.action,
            colorAdjustments: snapshot
          };
          if (target.warning) out.warnings = [target.warning];
          return out;
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "apply_auto_enhancement",
    {
      title: "Apply AI / Auto Enhancement",
      description:
        "Run Pixelmator Pro built-in automated actions on a document or specific layer: enhance, auto_white_balance, auto_light, remove_background, or super_resolution.",
      inputSchema: z.object({
        ...documentTargetFields,
        ...layerTargetFields,
        action: z
          .enum([
            "enhance",
            "auto_white_balance",
            "auto_light",
            "remove_background",
            "super_resolution"
          ])
          .describe("Automated enhancement action to apply.")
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
          const hasLayerRef = Boolean(__ARGS__.layerId || __ARGS__.layerPath || __ARGS__.layerName || typeof __ARGS__.layerIndex === "number");
          if (hasLayerRef && __ARGS__.action === "super_resolution") {
            throw new Error(
              "Action 'super_resolution' operates at the document level in Pixelmator Pro; omit layer targeting parameters."
            );
          }
          const targetEntry = hasLayerRef ? PixelmatorBridge.resolveLayer(doc, __ARGS__) : null;
          const targetObj = targetEntry ? targetEntry.layer : doc;

          switch (__ARGS__.action) {
            case "enhance":
              targetObj.enhance();
              break;
            case "auto_white_balance":
              targetObj.autoWhiteBalance();
              break;
            case "auto_light":
              targetObj.autoLight();
              break;
            case "remove_background":
              if (targetEntry) {
                try { doc.selectedLayers = []; } catch (e) {}
                targetEntry.layer.selected = true;
                PixelmatorBridge.safeCall(() => { doc.currentLayer = targetEntry.layer; }, null);
              }
              doc.removeBackground();
              break;
            case "super_resolution":
              doc.superResolution();
              break;
          }

          const out = {
            documentName: doc.name(),
            action: __ARGS__.action,
            appliedTo: targetEntry ? "layer" : "document"
          };
          if (targetEntry) {
            out.layer = { id: targetEntry.id, name: targetEntry.name, path: targetEntry.path };
          }
          return out;
        `, args);
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );
}
