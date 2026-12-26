import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../../dist/server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../package.json"), "utf8"));

const EXPECTED_TOOLS = [
  "list_open_documents",
  "get_document_structure",
  "save_document",
  "save_document_as",
  "select_layers",
  "update_layer",
  "duplicate_layer",
  "delete_layer",
  "transform_layer",
  "group_layers",
  "ungroup_layer",
  "merge_layers",
  "add_image_layer",
  "add_text_layer",
  "update_text_layer",
  "add_shape_layer",
  "resize_canvas",
  "resize_image",
  "crop_document",
  "adjust_color",
  "apply_auto_enhancement",
  "export_document",
  "screenshot_layers"
];

async function withInMemoryClient(fn) {
  const server = createServer();
  const client = new Client({ name: "unit-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return await fn(client);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

test("server registers all 23 tools with complete annotations and package metadata", async () => {
  await withInMemoryClient(async (client) => {
    const info = client.getServerVersion();
    assert.equal(info?.name, pkg.name);
    assert.equal(info?.version, pkg.version);

    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), [...EXPECTED_TOOLS].sort());

    for (const tool of tools) {
      assert.ok(tool.annotations, `missing annotations on ${tool.name}`);
      assert.equal(typeof tool.annotations.readOnlyHint, "boolean");
      assert.equal(typeof tool.annotations.destructiveHint, "boolean");
      assert.equal(typeof tool.annotations.idempotentHint, "boolean");
      assert.equal(tool.annotations.openWorldHint, false);
    }

    const readOnly = tools.filter(t => t.annotations.readOnlyHint).map(t => t.name).sort();
    assert.deepEqual(readOnly, ["get_document_structure", "list_open_documents", "screenshot_layers"]);

    const destructive = tools.filter(t => t.annotations.destructiveHint).map(t => t.name).sort();
    assert.deepEqual(destructive, [
      "apply_auto_enhancement",
      "crop_document",
      "delete_layer",
      "merge_layers",
      "resize_image"
    ]);
  });
});

test("tool JSON schemas enforce enum and numeric constraints", async () => {
  await withInMemoryClient(async (client) => {
    const { tools } = await client.listTools();
    const byName = new Map(tools.map(t => [t.name, t]));

    const updateLayer = byName.get("update_layer");
    assert.equal(updateLayer.inputSchema.properties.blendMode.enum.length, 28);

    const exportDoc = byName.get("export_document");
    assert.equal(exportDoc.inputSchema.properties.compressionFactor.type, "integer");
    assert.equal(exportDoc.inputSchema.properties.compressionFactor.minimum, 1);
    assert.equal(exportDoc.inputSchema.properties.compressionFactor.maximum, 100);

    const addText = byName.get("add_text_layer");
    assert.equal(addText.inputSchema.properties.size.type, "integer");
    assert.ok(addText.inputSchema.properties.parentGroupId);
    assert.ok(addText.inputSchema.properties.parentGroupPath);

    const updateText = byName.get("update_text_layer");
    assert.equal(updateText.inputSchema.properties.size.type, "integer");
    assert.deepEqual(updateText.inputSchema.properties.horizontalAlignment.enum, [
      "left",
      "center",
      "right",
      "justify"
    ]);

    const resizeCanvas = byName.get("resize_canvas");
    assert.equal(resizeCanvas.inputSchema.properties.width.type, "integer");
    assert.equal(resizeCanvas.inputSchema.properties.height.type, "integer");
  });
});

test("pre-JXA validation rejects invalid paths, colors, and non-relative negative canvas sizes", async () => {
  await withInMemoryClient(async (client) => {
    const cases = [
      ["add_image_layer", { filePath: "relative/img.png" }, /relative paths/i],
      ["add_image_layer", { filePath: "~/img.png" }, /relative paths/i],
      ["add_image_layer", { filePath: "/tmp/nonexistent-pixelmator-mcp-test-xyz.png" }, /File not found/],
      ["export_document", { outputPath: "out.png", format: "PNG" }, /relative paths/i],
      ["screenshot_layers", { outputPath: "shot.png" }, /relative paths/i],
      ["save_document_as", { filePath: "copy.pxd" }, /relative paths/i],
      ["save_document_as", { filePath: "/tmp/not-a-pxd.png" }, /only saves native Pixelmator Pro/],
      ["add_shape_layer", { width: 10, height: 10, color: "300,0,0" }, /0\.\.255/],
      ["add_text_layer", { text: "hi", color: "-5,0,0" }, /0\.\.255/],
      ["update_text_layer", { layerName: "title", color: "10,20" }, /Invalid color/],
      ["resize_canvas", { width: -10, height: 100, relative: false }, /positive integers/]
    ];

    for (const [name, args, pattern] of cases) {
      const res = await client.callTool({ name, arguments: args });
      assert.equal(res.isError, true, `${name} should fail for ${JSON.stringify(args)}`);
      const text = res.content.find(c => c.type === "text")?.text || "";
      assert.match(text, pattern, `${name} error mismatch`);
    }

    // Also verify Zod rejects invalid enum / numeric inputs via MCP validation
    const badAlign = await client.callTool({
      name: "update_text_layer",
      arguments: { layerName: "title", horizontalAlignment: "justified" }
    });
    assert.equal(badAlign.isError, true);
    assert.match(badAlign.content.find(c => c.type === "text")?.text || "", /justified|justify/);

    const badComp = await client.callTool({
      name: "export_document",
      arguments: { outputPath: "/tmp/out.jpg", format: "JPEG", compressionFactor: 0 }
    });
    assert.equal(badComp.isError, true);
    assert.match(badComp.content.find(c => c.type === "text")?.text || "", /compressionFactor/);
  });
});
