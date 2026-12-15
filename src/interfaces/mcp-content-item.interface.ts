/**
 * A text item of an MCP tool result's `content` (the SDK's `TextContent`).
 * Every result this package builds holds one.
 * @interface
 */
export interface IMcpTextContent {
  text: string;
  type: "text";
}

/**
 * An image item of an MCP tool result's `content` (the SDK's `ImageContent`):
 * base64 `data` and its MIME type.
 * @interface
 */
export interface IMcpImageContent {
  data: string;
  mimeType: string;
  type: "image";
}

/**
 * A resource embedded in an MCP tool result's `content` (the SDK's
 * `EmbeddedResource`): its URI with text or base64 `blob` contents.
 * @interface
 */
export interface IMcpEmbeddedResource {
  resource:
    | { mimeType?: string; text: string; uri: string }
    | { blob: string; mimeType?: string; uri: string };
  type: "resource";
}

/**
 * A single item of an MCP tool result's `content`. A union on `type`, so a
 * result holding these items is assignable to the SDK's `CallToolResult`.
 */
export type IMcpContentItem =
  IMcpEmbeddedResource | IMcpImageContent | IMcpTextContent;
