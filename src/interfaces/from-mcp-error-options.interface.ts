import type { IUpstreamMcpError } from "./upstream-mcp-error.interface";

/**
 * How `fromMcpError` chooses the HTTP status.
 * - `gateway` (default): the API sits in front of the MCP server. Errors the end user
 *   can fix pass through; everything else becomes 502, 503 or 504.
 * - `passthrough`: keep the upstream status as-is.
 */
export type FromMcpErrorMode = "gateway" | "passthrough";

/**
 * Options for `fromMcpError`.
 * @interface
 */
export interface IFromMcpErrorOptions {
  /**
   * Show the upstream message for 5xx responses instead of a generic one.
   * Default `false`: upstream internals stay out of responses.
   */
  exposeUpstreamMessage?: boolean;
  /**
   * Replace the response message entirely, as a fixed string or built from the upstream error.
   * Takes priority over `exposeUpstreamMessage`.
   */
  message?: string | ((upstream: IUpstreamMcpError) => string);
  /** Default `"gateway"`. */
  mode?: FromMcpErrorMode;
  /**
   * In `gateway` mode, the upstream statuses passed through to the client unchanged.
   * Default `[400, 404, 409, 410, 422]`.
   */
  passthroughStatuses?: number[];
}
