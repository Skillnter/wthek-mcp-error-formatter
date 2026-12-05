import { isKitError, KitGeneralError, KitHttpError } from "http-error-kit";
import { getStatusDescription } from "http-response-status-code";

import {
  DEFAULT_PASSTHROUGH_STATUSES,
  UPSTREAM_FALLBACK_STATUS,
  UPSTREAM_GENERIC_MESSAGES,
} from "../constants";
import type { IFromMcpErrorOptions, IUpstreamMcpError } from "../interfaces";
import { extractUpstreamError } from "../utils";

const UNAVAILABLE_STATUS = 503;
const TIMEOUT_STATUS = 504;
const RATE_LIMITED_STATUSES = [429, UNAVAILABLE_STATUS];
const TIMED_OUT_STATUSES = [408, TIMEOUT_STATUS];

/**
 * ES5-compatible membership check (the package targets ES5, which has no `Array.prototype.includes`).
 */
const isOneOf = (list: readonly number[], value: number): boolean =>
  list.indexOf(value) !== -1;

/**
 * Maps an upstream status to the status an API gateway should return:
 * user-fixable errors pass through, everything else is an upstream failure.
 */
const toGatewayStatus = (
  upstreamStatus: number,
  passthroughStatuses: readonly number[],
): number => {
  if (isOneOf(passthroughStatuses, upstreamStatus)) {
    return upstreamStatus;
  }
  if (isOneOf(RATE_LIMITED_STATUSES, upstreamStatus)) {
    return UNAVAILABLE_STATUS;
  }
  if (isOneOf(TIMED_OUT_STATUSES, upstreamStatus)) {
    return TIMEOUT_STATUS;
  }
  return UPSTREAM_FALLBACK_STATUS;
};

/**
 * Standard reason phrase for a status, or a generic message for non-standard codes.
 */
const reasonPhrase = (status: number): string => {
  try {
    return getStatusDescription(status);
  } catch {
    return "Upstream request failed";
  }
};

/**
 * Chooses the response message. A custom `message` wins; 4xx responses use the
 * upstream message; 5xx responses stay generic unless `exposeUpstreamMessage` is set.
 */
const resolveMessage = (
  status: number,
  upstream: IUpstreamMcpError,
  options: IFromMcpErrorOptions,
): string => {
  if (typeof options.message === "function") {
    return options.message(upstream);
  }
  if (typeof options.message === "string") {
    return options.message;
  }
  const isServerError = status >= 500;
  if (upstream.message && (!isServerError || options.exposeUpstreamMessage)) {
    return upstream.message;
  }
  return UPSTREAM_GENERIC_MESSAGES[status] ?? reasonPhrase(status);
};

/**
 * Converts an error from an MCP server or agent call into an `http-error-kit` error,
 * ready to throw from an API route so your @wthek middleware sends the HTTP response.
 *
 * Accepts a tool result with `isError: true`, an `McpError` from the MCP SDK client,
 * a JSON-RPC error (or response), any `Error` (e.g. a network failure or timeout),
 * a string, or any other value.
 *
 * In the default `gateway` mode, problems the end user can fix (by default 400, 404,
 * 409, 410 and 422) pass through; rate limits become 503 with `Retry-After`, timeouts
 * become 504, and everything else becomes 502. The full upstream error is attached as
 * a non-enumerable `cause` for logging and never appears in the response.
 *
 * An `http-error-kit` error (e.g. `NotFoundError`, or the result of an earlier
 * `fromMcpError` call) is returned unchanged, so it is safe to call in a `catch` block
 * that also catches errors you threw yourself.
 *
 * @param {unknown} input - The value caught from the MCP call.
 * @param {IFromMcpErrorOptions} [options] - Mode and message options.
 * @returns {KitHttpError | KitGeneralError} An HTTP error to throw.
 *
 * @example
 * ```typescript
 * import { fromMcpError } from "@wthek/mcp-error-formatter";
 *
 * app.get("/search", async (req, res) => {
 *   const result = await mcpClient.callTool({ name: "search", arguments: req.query });
 *   if (result.isError) {
 *     throw fromMcpError(result); // 400/404/422 pass through, upstream failures become 502/503/504
 *   }
 *   res.json(result.structuredContent);
 * });
 * ```
 */
export const fromMcpError = (
  input: unknown,
  options: IFromMcpErrorOptions = {},
): KitHttpError | KitGeneralError => {
  if (isKitError(input)) {
    return input;
  }

  const upstream = extractUpstreamError(input);
  const status =
    options.mode === "passthrough"
      ? upstream.status
      : toGatewayStatus(
          upstream.status,
          options.passthroughStatuses ?? DEFAULT_PASSTHROUGH_STATUSES,
        );

  const error = new KitHttpError(
    status,
    resolveMessage(status, upstream, options),
  );

  if (
    upstream.retryAfter !== undefined &&
    isOneOf(RATE_LIMITED_STATUSES, status)
  ) {
    error.setHeaders({ "Retry-After": String(upstream.retryAfter) });
  }

  Object.defineProperty(error, "cause", {
    configurable: true,
    enumerable: false,
    value: upstream,
    writable: true,
  });

  return error;
};
