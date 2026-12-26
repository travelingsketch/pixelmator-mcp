import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * Opt-in live Pixelmator Pro integration suite.
 *
 * Each tested feature creates one dedicated top-level group (`IT_01_*` .. `IT_06_*`)
 * inside the shared `.pxd` project so the user can open the project in Pixelmator Pro
 * afterward and visually inspect the results per feature. Prior `IT_*` groups are
 * cleaned up at the start of each run so re-runs stay idempotent.
 *
 * Environment variables:
 *   PIXELMATOR_INTEGRATION=1            Required to run (otherwise skipped).
 *   PIXELMATOR_IT_DOC=<nameOrId>        Already-open .pxd document (defaults to "sample.pxd" or "test.pxd").
 *   PIXELMATOR_IT_SAVE=0                Skip saving the shared .pxd document in after().
 *   PIXELMATOR_IT_TEST_SAVE_AS=1        Also test save_document_as into .integration-tmp/ (may hang/-101 under App Sandbox).
 *   PIXELMATOR_IT_ALLOW_DOC_MUTATIONS=1 Enable destructive doc-wide tests (merge, crop, resize_canvas).
 *   PIXELMATOR_IT_NON_PXD_DOC=<name>    Optional already-open non-.pxd / unsaved document for guard test.
 *
 * Exported files / screenshots are written to `<project>/.integration-tmp/<run>/` (gitignored)
 * and deleted when the test finishes.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "../..");
const integrationBaseDir = path.join(pkgRoot, ".integration-tmp");

const RUN_INTEGRATION = process.env.PIXELMATOR_INTEGRATION === "1";
const EXPLICIT_DOC_REF = process.env.PIXELMATOR_IT_DOC || "";
const SAVE_RESULTS = process.env.PIXELMATOR_IT_SAVE !== "0";
const TEST_SAVE_AS = process.env.PIXELMATOR_IT_TEST_SAVE_AS === "1";
const ALLOW_DOC_MUTATIONS = process.env.PIXELMATOR_IT_ALLOW_DOC_MUTATIONS === "1";
const NON_PXD_DOC_REF = process.env.PIXELMATOR_IT_NON_PXD_DOC || "";

const FEATURE_GROUPS = [
  "IT_01_Shapes_And_Position",
  "IT_02_Text_And_Typography",
  "IT_03_Duplicate_Transform_Select",
  "IT_04_Ambiguous_Names",
  "IT_05_Export_Image_And_RemoveBg",
  "IT_06_Doc_Mutations"
];

const skipReason = !RUN_INTEGRATION
  ? "set PIXELMATOR_INTEGRATION=1 to run live Pixelmator Pro integration tests"
  : process.platform !== "darwin"
    ? "requires macOS and Pixelmator Pro"
    : false;

function parseJsonResult(res, label) {
  assert.equal(res.isError ?? false, false, `${label} failed: ${res.content?.map(c => c.text).join(" ")}`);
  const textBlock = res.content.find(c => c.type === "text");
  assert.ok(textBlock, `${label} missing text block`);
  return JSON.parse(textBlock.text);
}

let transport;
let client;
let runDir;
let docId;
let docWidth = 400;
let docHeight = 300;
let preflightOk = false;

function cellOrigin(slotIndex) {
  const cols = 3;
  const col = slotIndex % cols;
  const row = Math.floor(slotIndex / cols);
  const cellW = Math.floor(docWidth / cols);
  const cellH = Math.floor(docHeight / 2);
  return {
    x: col * cellW + Math.max(8, Math.round(cellW * 0.08)),
    y: row * cellH + Math.max(8, Math.round(cellH * 0.08)),
    cellW,
    cellH
  };
}

before(async () => {
  if (skipReason) return;

  await fs.mkdir(integrationBaseDir, { recursive: true });
  runDir = await fs.mkdtemp(path.join(integrationBaseDir, "run-"));

  transport = new StdioClientTransport({
    command: "node",
    args: [path.join(pkgRoot, "dist/index.js")],
    cwd: pkgRoot
  });
  client = new Client({ name: "integration-test", version: "1.0.0" });
  await client.connect(transport);

  const docs = parseJsonResult(await client.callTool({ name: "list_open_documents", arguments: {} }), "list_open_documents");
  const match = EXPLICIT_DOC_REF
    ? docs.documents.find(d => d.id === EXPLICIT_DOC_REF || d.name === EXPLICIT_DOC_REF)
    : docs.documents.find(d => d.name === "sample.pxd") || docs.documents.find(d => d.name === "test.pxd");
  const openNames = docs.documents.map(d => d.name).join(", ") || "(none)";
  assert.ok(
    match,
    EXPLICIT_DOC_REF
      ? `Target document '${EXPLICIT_DOC_REF}' is not open in Pixelmator Pro. Open documents: ${openNames}`
      : `Neither 'sample.pxd' nor 'test.pxd' is open in Pixelmator Pro. Open one or set PIXELMATOR_IT_DOC. Open documents: ${openNames}`
  );
  assert.ok(
    match.filePath && /\.pxd$/i.test(match.filePath),
    `Target document '${match.name}' must be a saved .pxd file (got ${match.filePath}).`
  );
  docId = match.id;
  docWidth = match.width || 400;
  docHeight = match.height || 300;

  // Remove any leftover IT_* groups from a previous run so results remain clean
  const tree = parseJsonResult(
    await client.callTool({ name: "get_document_structure", arguments: { documentId: docId, maxDepth: 0 } }),
    "get_document_structure cleanup"
  );
  for (const layer of tree.layers) {
    if (FEATURE_GROUPS.includes(layer.name) || layer.name.startsWith("IT_")) {
      await client.callTool({ name: "delete_layer", arguments: { documentId: docId, layerId: layer.id } }).catch(() => {});
    }
  }

  // Preflight export check into .integration-tmp to fail fast on sandbox/permission blocks
  const preflightPng = path.join(runDir, "preflight.png");
  const preflightRes = await client.callTool({
    name: "screenshot_layers",
    arguments: { documentId: docId, scope: "composite", maxDimension: 200, outputPath: preflightPng }
  });
  parseJsonResult(preflightRes, "preflight screenshot_layers");
  preflightOk = true;
});

after(async () => {
  if (skipReason) return;

  // Persist the IT_* visual result groups in the shared project unless opted out
  if (client && docId && preflightOk && SAVE_RESULTS) {
    await client.callTool({ name: "save_document", arguments: { documentId: docId } }).catch(() => {});
  }
  await client?.close().catch(() => {});
  await transport?.close().catch(() => {});
  if (runDir) {
    await fs.rm(runDir, { recursive: true, force: true }).catch(() => {});
  }
});

test("inspection and single-flight concurrency guard", { skip: skipReason }, async () => {
  assert.ok(preflightOk, "preflight failed");
  const tree = parseJsonResult(
    await client.callTool({ name: "get_document_structure", arguments: { documentId: docId } }),
    "get_document_structure"
  );
  assert.equal(tree.document.id, docId);
  assert.ok(tree.document.width > 0 && tree.document.height > 0);

  const [c1, c2] = await Promise.all([
    client.callTool({ name: "list_open_documents", arguments: {} }),
    client.callTool({ name: "get_document_structure", arguments: { documentId: docId } })
  ]);
  const oneRejected =
    (c1.isError && c1.content[0].text.includes("already running")) ||
    (c2.isError && c2.content[0].text.includes("already running"));
  assert.equal(oneRejected, true, "expected one concurrent tool call to be rejected");
});

test("feature 1 (IT_01_Shapes_And_Position): shapes, positioning, updates, and top-level default", { skip: skipReason }, async () => {
  assert.ok(preflightOk, "preflight failed");
  const { x, y, cellW, cellH } = cellOrigin(0);
  const boxW = Math.max(40, Math.round(cellW * 0.5));
  const boxH = Math.max(30, Math.round(cellH * 0.45));

  const shape1 = parseJsonResult(
    await client.callTool({
      name: "add_shape_layer",
      arguments: {
        documentId: docId,
        shape: "rounded_rectangle",
        width: boxW,
        height: boxH,
        cornerRadius: 8,
        color: "#336699",
        name: "BoxOne",
        x,
        y: y + 22
      }
    }),
    "add_shape_layer"
  );
  assert.deepEqual(shape1.position, { x, y: y + 22 });
  assert.equal(shape1.positionWarning, undefined);

  const updated1 = parseJsonResult(
    await client.callTool({
      name: "update_layer",
      arguments: { documentId: docId, layerId: shape1.id, x: x + 16, opacity: 80, blendMode: "multiply" }
    }),
    "update_layer"
  );
  assert.deepEqual(updated1.position, { x: x + 16, y: y + 22 });
  assert.equal(updated1.opacity, 80);

  const grp = parseJsonResult(
    await client.callTool({
      name: "group_layers",
      arguments: { documentId: docId, layerIds: [shape1.id], groupName: "IT_01_Shapes_And_Position" }
    }),
    "group_layers IT_01"
  );
  assert.equal(grp.path, "IT_01_Shapes_And_Position");

  await client.callTool({
    name: "add_text_layer",
    arguments: {
      documentId: docId,
      parentGroupId: grp.id,
      text: "01 Shapes & Pos [PASS]",
      name: "ResultLabel",
      size: Math.max(12, Math.round(cellH * 0.12)),
      color: "#112233",
      x,
      y
    }
  });

  // Verify omitting parentGroup* defaults to top level even while nested layer is selected
  await client.callTool({
    name: "select_layers",
    arguments: { documentId: docId, layerPaths: ["IT_01_Shapes_And_Position/BoxOne"] }
  });
  const topProbe = parseJsonResult(
    await client.callTool({
      name: "add_shape_layer",
      arguments: { documentId: docId, width: 20, height: 20, name: "ItTopLevelProbe" }
    }),
    "add_shape_layer default top-level"
  );
  assert.equal(topProbe.path, "ItTopLevelProbe");
  await client.callTool({ name: "delete_layer", arguments: { documentId: docId, layerId: topProbe.id } });
});

test("feature 2 (IT_02_Text_And_Typography): text creation, color validation, and justify alignment", { skip: skipReason }, async () => {
  assert.ok(preflightOk, "preflight failed");
  const { x, y, cellH } = cellOrigin(1);

  const seed = parseJsonResult(
    await client.callTool({
      name: "add_text_layer",
      arguments: {
        documentId: docId,
        text: "02 Text & Style [PASS]",
        name: "ResultLabel",
        size: Math.max(12, Math.round(cellH * 0.12)),
        color: "#112233",
        x,
        y
      }
    }),
    "seed text label"
  );
  const grp = parseJsonResult(
    await client.callTool({
      name: "group_layers",
      arguments: { documentId: docId, layerIds: [seed.id], groupName: "IT_02_Text_And_Typography" }
    }),
    "group_layers IT_02"
  );

  const txt = parseJsonResult(
    await client.callTool({
      name: "add_text_layer",
      arguments: {
        documentId: docId,
        parentGroupId: grp.id,
        text: "Zine",
        name: "SampleCopy",
        size: Math.max(16, Math.round(cellH * 0.18)),
        color: "20,80,140",
        x,
        y: y + 24
      }
    }),
    "add_text_layer"
  );
  assert.equal(txt.path, "IT_02_Text_And_Typography/SampleCopy");

  const txtUpd = parseJsonResult(
    await client.callTool({
      name: "update_text_layer",
      arguments: {
        documentId: docId,
        layerPath: "IT_02_Text_And_Typography/SampleCopy",
        text: "Zine Updated",
        horizontalAlignment: "justify"
      }
    }),
    "update_text_layer"
  );
  assert.equal(txtUpd.layer.path, "IT_02_Text_And_Typography/SampleCopy");
});

test("feature 3 (IT_03_Duplicate_Transform_Select): duplicate ID diff, transform, and multi-select", { skip: skipReason }, async () => {
  assert.ok(preflightOk, "preflight failed");
  const { x, y, cellW, cellH } = cellOrigin(2);
  const boxW = Math.max(30, Math.round(cellW * 0.35));
  const boxH = Math.max(25, Math.round(cellH * 0.4));

  const src = parseJsonResult(
    await client.callTool({
      name: "add_shape_layer",
      arguments: { documentId: docId, width: boxW, height: boxH, color: "#994422", name: "SourceBox", x, y: y + 22 }
    }),
    "add SourceBox"
  );
  const grp = parseJsonResult(
    await client.callTool({
      name: "group_layers",
      arguments: { documentId: docId, layerIds: [src.id], groupName: "IT_03_Duplicate_Transform_Select" }
    }),
    "group_layers IT_03"
  );

  await client.callTool({
    name: "add_text_layer",
    arguments: {
      documentId: docId,
      parentGroupId: grp.id,
      text: "03 Dup & Flip [PASS]",
      name: "ResultLabel",
      size: Math.max(12, Math.round(cellH * 0.12)),
      color: "#112233",
      x,
      y
    }
  });

  const dup = parseJsonResult(
    await client.callTool({
      name: "duplicate_layer",
      arguments: { documentId: docId, layerPath: "IT_03_Duplicate_Transform_Select/SourceBox", newName: "FlippedDup" }
    }),
    "duplicate_layer"
  );
  assert.notEqual(dup.id, src.id);
  assert.equal(dup.path, "IT_03_Duplicate_Transform_Select/FlippedDup");

  await client.callTool({
    name: "update_layer",
    arguments: { documentId: docId, layerId: dup.id, x: x + boxW + 10 }
  });

  const xform = parseJsonResult(
    await client.callTool({
      name: "transform_layer",
      arguments: { documentId: docId, layerPath: "IT_03_Duplicate_Transform_Select/FlippedDup", operation: "flip_horizontal" }
    }),
    "transform_layer"
  );
  assert.equal(xform.layer.path, "IT_03_Duplicate_Transform_Select/FlippedDup");

  const selMulti = parseJsonResult(
    await client.callTool({
      name: "select_layers",
      arguments: {
        documentId: docId,
        layerPaths: ["IT_03_Duplicate_Transform_Select/SourceBox", "IT_03_Duplicate_Transform_Select/FlippedDup"]
      }
    }),
    "select_layers multi"
  );
  assert.equal(selMulti.selected.length, 2);

  const docsAfter = parseJsonResult(await client.callTool({ name: "list_open_documents", arguments: {} }), "list_open_documents");
  const targetDoc = docsAfter.documents.find(d => d.id === docId);
  assert.deepEqual([...targetDoc.selectedLayerNames].sort(), ["FlippedDup", "SourceBox"]);
});

test("feature 4 (IT_04_Ambiguous_Names): warn on read, reject on write", { skip: skipReason }, async () => {
  assert.ok(preflightOk, "preflight failed");
  const { x, y, cellH } = cellOrigin(3);

  const d1 = parseJsonResult(
    await client.callTool({
      name: "add_shape_layer",
      arguments: { documentId: docId, width: 24, height: 24, color: "#886622", name: "ItDupName", x, y: y + 22 }
    }),
    "add dup 1"
  );
  const d2 = parseJsonResult(
    await client.callTool({
      name: "add_shape_layer",
      arguments: { documentId: docId, width: 24, height: 24, color: "#AA8833", name: "ItDupName", x: x + 32, y: y + 22 }
    }),
    "add dup 2"
  );
  const grp = parseJsonResult(
    await client.callTool({
      name: "group_layers",
      arguments: { documentId: docId, layerIds: [d1.id, d2.id], groupName: "IT_04_Ambiguous_Names" }
    }),
    "group_layers IT_04"
  );

  await client.callTool({
    name: "add_text_layer",
    arguments: {
      documentId: docId,
      parentGroupId: grp.id,
      text: "04 Ambiguity [PASS]",
      name: "ResultLabel",
      size: Math.max(12, Math.round(cellH * 0.12)),
      color: "#112233",
      x,
      y
    }
  });

  const ambWrite = await client.callTool({
    name: "update_layer",
    arguments: { documentId: docId, layerName: "ItDupName", opacity: 50 }
  });
  assert.equal(ambWrite.isError, true);
  assert.match(ambWrite.content[0].text, /Ambiguous/);

  const ambRead = parseJsonResult(
    await client.callTool({ name: "adjust_color", arguments: { documentId: docId, layerName: "ItDupName", action: "get" } }),
    "adjust_color get ambiguous"
  );
  assert.ok(Array.isArray(ambRead.warnings) && ambRead.warnings.length > 0);
});

test("feature 5 (IT_05_Export_Image_And_RemoveBg): screenshot_layers, export, image placement, and remove_background", { skip: skipReason }, async () => {
  assert.ok(preflightOk, "preflight failed");
  const { x, y, cellW, cellH } = cellOrigin(4);

  const shotDefaultPath = path.join(runDir, "shot-scaled.png");
  const shotFullPath = path.join(runDir, "shot-full.png");
  const exportedPngPath = path.join(runDir, "exported.png");
  const saveAsPxdPath = path.join(runDir, "saved-copy.pxd");

  const shotTempRes = await client.callTool({
    name: "screenshot_layers",
    arguments: { documentId: docId, scope: "composite", maxDimension: 200 }
  });
  assert.ok(shotTempRes.content.some(c => c.type === "image" && c.mimeType === "image/png"));
  const shotTempMeta = parseJsonResult(shotTempRes, "screenshot_layers temp");
  assert.equal(shotTempMeta.pngPath, undefined);

  const shotDefaultMeta = parseJsonResult(
    await client.callTool({
      name: "screenshot_layers",
      arguments: { documentId: docId, scope: "composite", maxDimension: 200, outputPath: shotDefaultPath }
    }),
    "screenshot_layers default outputPath"
  );
  assert.equal(shotDefaultMeta.fullScaleOutput, false);
  assert.match(execFileSync("sips", ["-g", "pixelWidth", shotDefaultPath], { encoding: "utf8" }), /pixelWidth:\s*200/);

  const shotFullMeta = parseJsonResult(
    await client.callTool({
      name: "screenshot_layers",
      arguments: {
        documentId: docId,
        scope: "composite",
        maxDimension: 200,
        outputPath: shotFullPath,
        fullScaleOutput: true
      }
    }),
    "screenshot_layers fullScaleOutput"
  );
  assert.equal(shotFullMeta.fullScaleOutput, true);
  assert.equal(shotFullMeta.screenshotDimensions.width, 200);
  const fullDims = execFileSync("sips", ["-g", "pixelWidth", shotFullPath], { encoding: "utf8" });
  assert.match(fullDims, new RegExp(`pixelWidth:\\s*${shotFullMeta.documentDimensions.width}`));

  parseJsonResult(
    await client.callTool({
      name: "export_document",
      arguments: { documentId: docId, outputPath: exportedPngPath, format: "PNG" }
    }),
    "export_document"
  );

  const imgW = Math.max(40, Math.round(cellW * 0.55));
  const imgH = Math.max(30, Math.round(cellH * 0.45));
  const imgLayer = parseJsonResult(
    await client.callTool({
      name: "add_image_layer",
      arguments: { documentId: docId, filePath: exportedPngPath, name: "PlacedExport", x, y: y + 22, width: imgW, height: imgH }
    }),
    "add_image_layer"
  );

  const grp = parseJsonResult(
    await client.callTool({
      name: "group_layers",
      arguments: { documentId: docId, layerIds: [imgLayer.id], groupName: "IT_05_Export_Image_And_RemoveBg" }
    }),
    "group_layers IT_05"
  );

  await client.callTool({
    name: "add_text_layer",
    arguments: {
      documentId: docId,
      parentGroupId: grp.id,
      text: "05 Image & RmBg [PASS]",
      name: "ResultLabel",
      size: Math.max(12, Math.round(cellH * 0.12)),
      color: "#112233",
      x,
      y
    }
  });

  const rmBg = parseJsonResult(
    await client.callTool({
      name: "apply_auto_enhancement",
      arguments: { documentId: docId, layerId: imgLayer.id, action: "remove_background" }
    }),
    "apply_auto_enhancement remove_background"
  );
  assert.equal(rmBg.appliedTo, "layer");

  if (TEST_SAVE_AS) {
    // Attempt save_document_as into .integration-tmp (may fail with -101 or hang under macOS App Sandbox)
    const saveAsRes = await client.callTool({
      name: "save_document_as",
      arguments: { documentId: docId, filePath: saveAsPxdPath }
    });
    if (saveAsRes.isError) {
      assert.match(saveAsRes.content[0].text, /write access|-101|sandbox/i);
    } else {
      const savedAs = parseJsonResult(saveAsRes, "save_document_as");
      assert.equal(savedAs.saved, true);
    }
  }
});

test(
  "feature 6 (IT_06_Doc_Mutations): merge_layers, crop_document, and resize_canvas (opt-in)",
  { skip: skipReason || (!ALLOW_DOC_MUTATIONS ? "set PIXELMATOR_IT_ALLOW_DOC_MUTATIONS=1 to test document-wide mutations" : false) },
  async () => {
    assert.ok(preflightOk, "preflight failed");
    const { x, y, cellH } = cellOrigin(5);

    const a = parseJsonResult(
      await client.callTool({ name: "add_shape_layer", arguments: { documentId: docId, width: 30, height: 30, name: "MergeA", x, y: y + 22 } }),
      "merge seed A"
    );
    const b = parseJsonResult(
      await client.callTool({ name: "add_shape_layer", arguments: { documentId: docId, width: 30, height: 30, name: "MergeB", x: x + 15, y: y + 28 } }),
      "merge seed B"
    );
    const merged = parseJsonResult(
      await client.callTool({ name: "merge_layers", arguments: { documentId: docId, mode: "specified", layerIds: [a.id, b.id] } }),
      "merge_layers"
    );
    assert.ok(merged.mergedLayer?.id);

    const grp = parseJsonResult(
      await client.callTool({
        name: "group_layers",
        arguments: { documentId: docId, layerIds: [merged.mergedLayer.id], groupName: "IT_06_Doc_Mutations" }
      }),
      "group_layers IT_06"
    );

    await client.callTool({
      name: "add_text_layer",
      arguments: {
        documentId: docId,
        parentGroupId: grp.id,
        text: "06 Merge & Crop [PASS]",
        name: "ResultLabel",
        size: Math.max(12, Math.round(cellH * 0.12)),
        color: "#112233",
        x,
        y
      }
    });

    const cropped = parseJsonResult(
      await client.callTool({ name: "crop_document", arguments: { documentId: docId, x: 0, y: 0, width: 300, height: 200 } }),
      "crop_document"
    );
    assert.equal(cropped.width, 300);

    const resized = parseJsonResult(
      await client.callTool({
        name: "resize_canvas",
        arguments: { documentId: docId, width: -20, height: 20, relative: true, anchorPosition: "middle center" }
      }),
      "resize_canvas relative"
    );
    assert.equal(resized.width, 280);
  }
);

test(
  "non-.pxd guard allows reads and rejects mutations",
  { skip: skipReason || (!NON_PXD_DOC_REF ? "set PIXELMATOR_IT_NON_PXD_DOC=<open-non-pxd-name> to run non-.pxd guard test" : false) },
  async () => {
    const docs = parseJsonResult(await client.callTool({ name: "list_open_documents", arguments: {} }), "list_open_documents");
    const nonPxd = docs.documents.find(d => d.id === NON_PXD_DOC_REF || d.name === NON_PXD_DOC_REF);
    assert.ok(nonPxd, `Non-.pxd document '${NON_PXD_DOC_REF}' not open.`);

    const ro = await client.callTool({ name: "get_document_structure", arguments: { documentId: nonPxd.id } });
    assert.equal(ro.isError ?? false, false);

    const rw = await client.callTool({
      name: "update_layer",
      arguments: { documentId: nonPxd.id, layerIndex: 0, opacity: 50 }
    });
    assert.equal(rw.isError, true);
    assert.match(rw.content[0].text, /non-\.pxd/);
  }
);
