import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  assertAbsolutePath,
  assertExistingFile,
  parseColorToRgb16
} from "../../dist/tools/schemas.js";

test("parseColorToRgb16 parses hex colors and comma/space RGB triplets", () => {
  assert.equal(parseColorToRgb16(undefined), undefined);
  assert.deepEqual(parseColorToRgb16("#000000"), [0, 0, 0]);
  assert.deepEqual(parseColorToRgb16("#ffffff"), [65535, 65535, 65535]);
  assert.deepEqual(parseColorToRgb16("  #ff8000 "), [65535, 32896, 0]);
  assert.deepEqual(parseColorToRgb16("00ff00"), [0, 65535, 0]);
  assert.deepEqual(parseColorToRgb16("255, 0, 128"), [65535, 0, 32896]);
  assert.deepEqual(parseColorToRgb16("0 255 0"), [0, 65535, 0]);
});

test("parseColorToRgb16 rejects out-of-range and malformed colors", () => {
  for (const bad of ["300,0,0", "-1,0,0", "0,256,0", "10,20", "1,2,3,4", "#GGGGGG", "red", "NaN,0,0", ""]) {
    assert.throws(() => parseColorToRgb16(bad), /Invalid color/, `expected failure for '${bad}'`);
  }
});

test("assertAbsolutePath accepts absolute paths and rejects relative or tilde paths", () => {
  assert.equal(assertAbsolutePath("/tmp/example.png", "filePath"), "/tmp/example.png");
  for (const bad of ["", "relative/img.png", "./img.png", "../img.png", "~/Documents/test.pxd"]) {
    assert.throws(() => assertAbsolutePath(bad, "filePath"), /relative paths/i);
  }
});

test("assertExistingFile checks existence and regular-file status", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "px-mcp-schema-test-"));
  const file = path.join(dir, "sample.png");
  try {
    await fs.writeFile(file, "stub");
    assert.equal(await assertExistingFile(file, "filePath"), file);

    await assert.rejects(
      () => assertExistingFile(path.join(dir, "missing.png"), "filePath"),
      /File not found/
    );
    await assert.rejects(
      () => assertExistingFile(dir, "filePath"),
      /not a regular file/
    );
    await assert.rejects(
      () => assertExistingFile("relative.png", "filePath"),
      /relative paths/i
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
