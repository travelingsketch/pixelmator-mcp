import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { ensureMaxDimension, getImageDimensions } from "../../dist/utils/image.js";

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeSolidPng(width, height, rgba = [255, 0, 0, 255]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const p = rowStart + 1 + x * 4;
      raw[p] = rgba[0];
      raw[p + 1] = rgba[1];
      raw[p + 2] = rgba[2];
      raw[p + 3] = rgba[3];
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

test(
  "getImageDimensions and ensureMaxDimension handle no-op copy, separate dest downscale, and in-place downscale",
  { skip: process.platform !== "darwin" ? "requires macOS sips" : false },
  async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "px-mcp-img-test-"));
    const src = path.join(dir, "src.png");
    const copyDest = path.join(dir, "nested", "copy.png");
    const scaledDest = path.join(dir, "nested", "scaled.png");
    try {
      await fs.writeFile(src, makeSolidPng(400, 200));

      const initial = await getImageDimensions(src);
      assert.deepEqual(initial, { width: 400, height: 200 });

      const noScale = await ensureMaxDimension(src, 800, copyDest);
      assert.equal(noScale.scaled, false);
      assert.equal(noScale.path, copyDest);
      assert.deepEqual({ width: noScale.width, height: noScale.height }, { width: 400, height: 200 });

      const separateScaled = await ensureMaxDimension(src, 100, scaledDest);
      assert.equal(separateScaled.scaled, true);
      assert.equal(separateScaled.path, scaledDest);
      assert.deepEqual({ width: separateScaled.width, height: separateScaled.height }, { width: 100, height: 50 });

      // Source stays full-resolution when destPath is separate
      assert.deepEqual(await getImageDimensions(src), { width: 400, height: 200 });

      const inPlace = await ensureMaxDimension(src, 200);
      assert.equal(inPlace.scaled, true);
      assert.equal(inPlace.path, src);
      assert.deepEqual(await getImageDimensions(src), { width: 200, height: 100 });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
);
