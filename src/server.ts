import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerDocumentTools } from "./tools/documents.js";
import { registerLayerTools } from "./tools/layers.js";
import { registerContentTools } from "./tools/content.js";
import { registerAdjustmentTools } from "./tools/adjustments.js";
import { registerRenderTools } from "./tools/render.js";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { name: string; version: string };

export function createServer(): McpServer {
  const server = new McpServer({
    name: pkg.name,
    version: pkg.version
  });

  registerDocumentTools(server);
  registerLayerTools(server);
  registerContentTools(server);
  registerAdjustmentTools(server);
  registerRenderTools(server);

  return server;
}
