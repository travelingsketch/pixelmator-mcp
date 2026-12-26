import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";

const execFileAsync = promisify(execFile);

export interface ImageDimensions {
  width: number;
  height: number;
}

export async function getImageDimensions(imagePath: string): Promise<ImageDimensions> {
  const { stdout } = await execFileAsync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", imagePath]);
  const wMatch = stdout.match(/pixelWidth:\s*(\d+)/);
  const hMatch = stdout.match(/pixelHeight:\s*(\d+)/);
  return {
    width: wMatch ? Number(wMatch[1]) : 0,
    height: hMatch ? Number(hMatch[1]) : 0
  };
}

/**
 * Downscales an image in-place or to a destination file so its longest side
 * does not exceed maxDimension, preserving aspect ratio via macOS `sips`.
 */
export async function ensureMaxDimension(
  srcPath: string,
  maxDimension: number,
  destPath?: string
): Promise<{ path: string; width: number; height: number; scaled: boolean }> {
  const dims = await getImageDimensions(srcPath);
  const longest = Math.max(dims.width, dims.height);

  if (!maxDimension || maxDimension <= 0 || longest <= maxDimension) {
    if (destPath && destPath !== srcPath) {
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.copyFile(srcPath, destPath);
      return { path: destPath, width: dims.width, height: dims.height, scaled: false };
    }
    return { path: srcPath, width: dims.width, height: dims.height, scaled: false };
  }

  const outPath = destPath || srcPath;
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await execFileAsync("sips", [
    "--resampleHeightWidthMax",
    String(Math.round(maxDimension)),
    srcPath,
    "--out",
    outPath
  ]);
  const newDims = await getImageDimensions(outPath);
  return {
    path: outPath,
    width: newDims.width,
    height: newDims.height,
    scaled: true
  };
}
