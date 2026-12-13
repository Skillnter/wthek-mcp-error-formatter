import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { NotFoundError } from "http-error-kit";
import { z } from "zod";
import {
  type IMcpContentItem,
  type IMcpToolResult,
  mcpErrorFormatter,
  toMcpToolResult,
} from "../src";

// ts-jest type-checks this file: it stops compiling if IMcpToolResult or
// IMcpContentItem stop being assignable to the SDK's types.
describe("@modelcontextprotocol/sdk compatibility", () => {
  it("IMcpToolResult is assignable to CallToolResult", () => {
    const tool: IMcpToolResult = toMcpToolResult(new NotFoundError("Gone"));
    const result: CallToolResult = tool;
    const payload: CallToolResult = mcpErrorFormatter(404, "Gone");
    expect(tool.content[0].text).toBe("[HTTP 404] Gone");
    expect(payload.isError).toBe(true);
    const items: CallToolResult["content"] = [
      { type: "text", text: "a" },
      { type: "image", data: "AA==", mimeType: "image/png" },
      { type: "resource", resource: { uri: "file:///a", text: "a" } },
      { type: "resource", resource: { uri: "file:///b", blob: "AA==" } },
    ] satisfies IMcpContentItem[];
    expect(result.isError).toBe(true);
    expect(items).toHaveLength(4);
  });

  it("registerTool handlers return toMcpToolResult without a cast", async () => {
    const server = new McpServer({ name: "test", version: "1.0.0" });
    server.registerTool(
      "get_user",
      { inputSchema: { id: z.string() } },
      async ({ id }): Promise<IMcpToolResult | CallToolResult> => {
        try {
          if (id !== "1") throw new NotFoundError(`User ${id} not found`);
          return { content: [{ type: "text", text: "ok" }] };
        } catch (error) {
          return toMcpToolResult(error);
        }
      },
    );
    const client = new Client({ name: "client", version: "1.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

    const result = await client.callTool({
      name: "get_user",
      arguments: { id: "2" },
    });

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: "text", text: "[HTTP 404] User 2 not found" },
    ]);
    expect(result._meta).toMatchObject({
      error: { category: "RESOURCE", retryable: false },
    });
    await client.close();
    await server.close();
  });
});
