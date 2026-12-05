import type { IMcpErrorMeta } from "./mcp-error-meta.interface";

/**
 * Where an upstream MCP error came from.
 * - `tool-result`: a tool result with `isError: true`
 * - `mcp-error`: an `McpError` thrown by the official MCP SDK client
 * - `json-rpc`: a JSON-RPC error object or a JSON-RPC response containing one
 * - `error`: any other `Error`, e.g. a network failure or timeout
 * - `string`: a thrown string
 * - `unknown`: anything else
 */
export type UpstreamMcpErrorSource =
  | "error"
  | "json-rpc"
  | "mcp-error"
  | "string"
  | "tool-result"
  | "unknown";

/**
 * Everything known about an upstream MCP failure. Attached as `cause` to the
 * error returned by `fromMcpError`, so it can be logged without being sent to clients.
 * @interface
 */
export interface IUpstreamMcpError {
  /** JSON-RPC / MCP error code, if the upstream provided one. */
  code?: number;
  /** JSON-RPC `data`, if the upstream provided it. */
  data?: unknown;
  /** The upstream message with protocol prefixes removed; empty if none was available. */
  message: string;
  /** `_meta.error` diagnostics, when the upstream uses @wthek/mcp-error-formatter. */
  meta?: IMcpErrorMeta;
  /** The value that was passed to `fromMcpError`, unchanged. */
  original: unknown;
  /** Retry delay suggested by the upstream, if any. */
  retryAfter?: number | string;
  /** What kind of value the error came from. */
  source: UpstreamMcpErrorSource;
  /** The HTTP status the upstream failure corresponds to, before gateway mapping. */
  status: number;
}
