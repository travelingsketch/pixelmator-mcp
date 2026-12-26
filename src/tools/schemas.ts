import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export const documentTargetFields = {
  documentId: z.string().optional().describe("Unique Pixelmator document ID (from list_open_documents)."),
  documentName: z.string().optional().describe("Exact open document name, e.g. 'MyProject.pxd'."),
  documentIndex: z.number().int().min(0).optional().describe("0-based open document index (0 = frontmost, default).")
};

export const layerTargetFields = {
  layerId: z.string().optional().describe("Unique layer ID (from get_document_structure)."),
  layerPath: z.string().optional().describe("Slash-separated layer path, e.g. 'cover/title'."),
  layerName: z.string().optional().describe("Exact layer name (must be unique if not qualified by path/ID)."),
  layerIndex: z.number().int().min(0).optional().describe("0-based top-level layer index.")
};

export const multiLayerTargetFields = {
  layerIds: z.array(z.string()).optional().describe("Array of layer IDs."),
  layerPaths: z.array(z.string()).optional().describe("Array of slash-separated layer paths."),
  layerNames: z.array(z.string()).optional().describe("Array of exact layer names.")
};

export const parentGroupTargetFields = {
  parentGroupPath: z.string().optional().describe("Optional slash-separated group path to create the layer inside (defaults to document top level)."),
  parentGroupId: z.string().optional().describe("Optional group layer ID to create the layer inside (defaults to document top level).")
};

export function assertAbsolutePath(filePath: string, fieldName: string): string {
  if (!filePath || !path.isAbsolute(filePath)) {
    throw new Error(
      `Invalid ${fieldName} '${filePath}': relative paths (including '~') are not allowed. Provide an absolute path starting with '/'.`
    );
  }
  return filePath;
}

export async function assertExistingFile(filePath: string, fieldName: string): Promise<string> {
  assertAbsolutePath(filePath, fieldName);
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      throw new Error(`Invalid ${fieldName} '${filePath}': path exists but is not a regular file.`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new Error(`File not found for ${fieldName}: '${filePath}'.`);
    }
    throw err;
  }
  return filePath;
}

/**
 * Validates a hex '#RRGGBB' (or 'RRGGBB') or comma/space-separated 'r,g,b'
 * color in 0..255 and converts it to 16-bit AppleScript RGB [0..65535].
 */
export function parseColorToRgb16(colorInput?: string): [number, number, number] | undefined {
  if (colorInput === undefined) return undefined;
  const trimmed = colorInput.trim();
  if (/^#?[0-9a-fA-F]{6}$/.test(trimmed)) {
    const hex = trimmed.replace(/^#/, "");
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return [
      Math.round((r / 255) * 65535),
      Math.round((g / 255) * 65535),
      Math.round((b / 255) * 65535)
    ];
  }
  const parts = trimmed.split(/[,\s]+/).filter(Boolean);
  if (parts.length !== 3) {
    throw new Error(
      `Invalid color '${colorInput}'. Expected '#RRGGBB' or three comma-separated integers 'r,g,b' in range 0..255.`
    );
  }
  const nums = parts.map(p => Number(p));
  if (nums.some(n => !Number.isFinite(n) || n < 0 || n > 255)) {
    throw new Error(
      `Invalid color '${colorInput}': each RGB channel must be a number in range 0..255.`
    );
  }
  return [
    Math.round((nums[0] / 255) * 65535),
    Math.round((nums[1] / 255) * 65535),
    Math.round((nums[2] / 255) * 65535)
  ];
}

export function okJson(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2)
      }
    ]
  };
}

export function toolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `Error: ${message}`
      }
    ]
  };
}
