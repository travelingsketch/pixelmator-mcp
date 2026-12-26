import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runJxa } from "../jxa/runner.js";
import { ensureMaxDimension } from "../utils/image.js";
import {
  assertAbsolutePath,
  documentTargetFields,
  multiLayerTargetFields,
  okJson,
  toolError
} from "./schemas.js";

interface RenderResult {
  documentName: string;
  documentWidth: number;
  documentHeight: number;
  scope: "composite" | "layers";
  renderedLayers: Array<{ id: string | null; name: string; path: string; bounds: unknown }>;
  warnings?: string[];
  pngPath: string;
}

async function renderLayersToPng(args: {
  documentId?: string;
  documentName?: string;
  documentIndex?: number;
  scope: "composite" | "layers";
  layerIds?: string[];
  layerPaths?: string[];
  layerNames?: string[];
  includeBackground?: boolean;
  hideLocked?: boolean;
  outputPath?: string;
  fullScaleOutput?: boolean;
  maxDimension?: number;
}): Promise<{
  render: RenderResult;
  finalPath: string | null;
  fullScaleOutput: boolean;
  imageWidth: number;
  imageHeight: number;
  scaled: boolean;
  base64Png: string;
}> {
  const isTemp = !args.outputPath;
  const keepFullScale = Boolean(args.outputPath && args.fullScaleOutput);
  if (args.outputPath) {
    assertAbsolutePath(args.outputPath, "outputPath");
  }
  const tmpFile =
    args.outputPath ||
    path.join(os.tmpdir(), `pixelmator-mcp-render-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`);

  await fs.mkdir(path.dirname(tmpFile), { recursive: true });

  let processedPath: string | null = null;
  let scaledTempPath: string | null = null;
  try {
    const render = await runJxa<RenderResult>(
      `
        const px = PixelmatorBridge.getApp();
        const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
        const scope = __ARGS__.scope || "composite";
        const outPath = __ARGS__.tmpFile;

        let renderedLayers = [];
        let warnings = [];

        if (scope === "layers") {
          const resolved = PixelmatorBridge.resolveMultipleLayers(doc, __ARGS__, { allowAmbiguous: true });
          const targets = resolved.layers;
          warnings = resolved.warnings;
          if (targets.length === 0) {
            throw new Error("When scope='layers', specify at least one target in layerIds, layerPaths, or layerNames.");
          }

          const snapshot = PixelmatorBridge.snapshotVisibilities(doc);
          try {
            const all = PixelmatorBridge.collectAllLayers(doc);
            const targetIdSet = new Set(targets.map(t => t.id));

            // Hide everything first
            for (const item of all) {
              try { item.layer.visible = false; } catch (e) {}
            }

            // Show target layers and their descendants (for groups), plus ancestors so groups render
            function showDescendants(container) {
              const kids = PixelmatorBridge.getChildLayers(container);
              if (!Array.isArray(kids)) return;
              for (const k of kids) {
                const locked = Boolean(PixelmatorBridge.safeCall(() => k.locked(), false));
                if (!(__ARGS__.hideLocked && locked)) {
                  try { k.visible = true; } catch (e) {}
                  showDescendants(k);
                }
              }
            }

            // Optionally keep any layer or group named "background" visible
            if (__ARGS__.includeBackground) {
              for (const item of all) {
                if (item.name === "background") {
                  const locked = Boolean(PixelmatorBridge.safeCall(() => item.layer.locked(), false));
                  if (!(__ARGS__.hideLocked && locked)) {
                    targetIdSet.add(item.id);
                    try { item.layer.visible = true; } catch (e) {}
                    if (item.isGroup) showDescendants(item.layer);
                  }
                }
              }
            }

            for (const t of targets) {
              try { t.layer.visible = true; } catch (e) {}
              if (t.isGroup) showDescendants(t.layer);
            }

            PixelmatorBridge.ensureAncestorsVisible(doc, targetIdSet);
            doc.export({ to: Path(outPath), as: "PNG" });

            renderedLayers = targets.map(t => ({
              id: t.id,
              name: t.name,
              path: t.path,
              bounds: PixelmatorBridge.safeCall(() => t.layer.bounds(), null)
            }));
          } finally {
            PixelmatorBridge.restoreVisibilities(snapshot);
          }
        } else {
          // Composite of current visible canvas
          const snapshot = __ARGS__.hideLocked ? PixelmatorBridge.snapshotVisibilities(doc) : null;
          try {
            if (__ARGS__.hideLocked) {
              for (const item of PixelmatorBridge.collectAllLayers(doc)) {
                const locked = Boolean(PixelmatorBridge.safeCall(() => item.layer.locked(), false));
                if (locked) {
                  try { item.layer.visible = false; } catch (e) {}
                }
              }
            }
            doc.export({ to: Path(outPath), as: "PNG" });
            renderedLayers = (doc.layers() || [])
              .filter(l => Boolean(PixelmatorBridge.safeCall(() => l.visible(), true)))
              .map(l => ({
                id: PixelmatorBridge.safeCall(() => l.id(), null),
                name: PixelmatorBridge.safeCall(() => l.name(), ""),
                path: PixelmatorBridge.safeCall(() => l.name(), ""),
                bounds: PixelmatorBridge.safeCall(() => l.bounds(), null)
              }));
          } finally {
            if (snapshot) PixelmatorBridge.restoreVisibilities(snapshot);
          }
        }

        const resultObj = {
          documentName: doc.name(),
          documentWidth: doc.width(),
          documentHeight: doc.height(),
          scope,
          renderedLayers,
          pngPath: outPath
        };
        if (warnings.length > 0) resultObj.warnings = warnings;
        return resultObj;
      `,
      { ...args, tmpFile },
      { timeoutMs: 120_000 }
    );

    const maxDim = args.maxDimension ?? 1600;
    let processed;
    if (keepFullScale) {
      scaledTempPath = path.join(
        os.tmpdir(),
        `pixelmator-mcp-scaled-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`
      );
      processed = await ensureMaxDimension(render.pngPath, maxDim, scaledTempPath);
    } else {
      processed = await ensureMaxDimension(render.pngPath, maxDim);
    }
    processedPath = processed.path;
    const buf = await fs.readFile(processed.path);

    return {
      render,
      finalPath: isTemp ? null : render.pngPath,
      fullScaleOutput: keepFullScale,
      imageWidth: processed.width,
      imageHeight: processed.height,
      scaled: processed.scaled,
      base64Png: buf.toString("base64")
    };
  } finally {
    if (scaledTempPath) {
      await fs.rm(scaledTempPath, { force: true }).catch(() => {});
    }
    if (isTemp) {
      await fs.rm(tmpFile, { force: true }).catch(() => {});
      if (processedPath && processedPath !== tmpFile && processedPath !== scaledTempPath) {
        await fs.rm(processedPath, { force: true }).catch(() => {});
      }
    }
  }
}

export function registerRenderTools(server: McpServer) {
  server.registerTool(
    "export_document",
    {
      title: "Export Document",
      description:
        "Export an open Pixelmator Pro document to PNG, JPEG, WebP, TIFF, PDF, PSD, HEIC, or SVG at the given file path.",
      inputSchema: z.object({
        ...documentTargetFields,
        outputPath: z.string().describe("Absolute destination file path."),
        format: z
          .enum(["PNG", "JPEG", "WebP", "TIFF", "PDF", "PSD", "HEIC", "SVG"])
          .default("PNG")
          .describe("Export format."),
        compressionFactor: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Optional compression quality (integer 1-100) for lossy formats like JPEG/WebP.")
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
        assertAbsolutePath(args.outputPath, "outputPath");
        await fs.mkdir(path.dirname(args.outputPath), { recursive: true });
        const result = await runJxa(
          `
            const px = PixelmatorBridge.getApp();
            const doc = PixelmatorBridge.selectDocument(px, __ARGS__);
            const exportOpts = {
              to: Path(__ARGS__.outputPath),
              as: __ARGS__.format
            };
            if (typeof __ARGS__.compressionFactor === "number") {
              exportOpts.withProperties = { compressionFactor: Math.round(__ARGS__.compressionFactor) };
            }
            doc.export(exportOpts);
            return {
              exported: true,
              documentName: doc.name(),
              format: __ARGS__.format,
              outputPath: __ARGS__.outputPath
            };
          `,
          args,
          { timeoutMs: 120_000 }
        );
        return okJson(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    "screenshot_layers",
    {
      title: "Screenshot Rendered Layers",
      description:
        "Render either the current visible document composite or an isolated subset of layers/groups as a PNG image and return it directly as an MCP image content block (plus metadata) for client visual analysis. Safely snapshots and restores layer visibility afterward.",
      inputSchema: z.object({
        ...documentTargetFields,
        scope: z
          .enum(["composite", "layers"])
          .default("composite")
          .describe("'composite' captures all currently visible layers; 'layers' isolates only the specified layers/groups temporarily."),
        ...multiLayerTargetFields,
        includeBackground: z
          .boolean()
          .optional()
          .default(false)
          .describe("When scope='layers', also keep any layer or group named 'background' visible."),
        hideLocked: z
          .boolean()
          .optional()
          .default(false)
          .describe("Temporarily hide locked layers during the screenshot render."),
        maxDimension: z
          .number()
          .int()
          .min(128)
          .max(4096)
          .optional()
          .default(1600)
          .describe("Max width/height in pixels for the returned PNG (downscaled via sips if larger)."),
        outputPath: z
          .string()
          .optional()
          .describe("Optional absolute path to persist the rendered PNG on disk (downscaled by default unless fullScaleOutput is true)."),
        fullScaleOutput: z
          .boolean()
          .optional()
          .default(false)
          .describe("When outputPath is provided, keep outputPath at full document resolution while still downscaling the returned MCP image block to maxDimension.")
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
        const out = await renderLayersToPng(args);
        const metadata = {
          documentName: out.render.documentName,
          documentDimensions: {
            width: out.render.documentWidth,
            height: out.render.documentHeight
          },
          screenshotDimensions: {
            width: out.imageWidth,
            height: out.imageHeight,
            scaledDown: out.scaled
          },
          scope: out.render.scope,
          renderedLayers: out.render.renderedLayers,
          ...(out.finalPath ? { pngPath: out.finalPath, fullScaleOutput: out.fullScaleOutput } : {}),
          ...(out.render.warnings && out.render.warnings.length > 0 ? { warnings: out.render.warnings } : {})
        };
        return {
          content: [
            {
              type: "image" as const,
              data: out.base64Png,
              mimeType: "image/png"
            },
            {
              type: "text" as const,
              text: JSON.stringify(metadata, null, 2)
            }
          ]
        };
      } catch (err) {
        return toolError(err);
      }
    }
  );
}
