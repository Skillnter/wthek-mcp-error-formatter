import type { McpErrorCategory } from "../interfaces/mcp-error-meta.interface";
import { MCP_ERROR_CODES } from "./mcp-error-codes.constant";

/**
 * HTTP status for each error category, used when an upstream sends `_meta.error`
 * without an exact `status`.
 * @constant
 */
export const CATEGORY_TO_STATUS_MAP: Record<McpErrorCategory, number> = {
  AUTHENTICATION: 401,
  AUTHORIZATION: 403,
  CONFLICT: 409,
  GENERIC: 500,
  INTERNAL: 500,
  RATE_LIMIT: 429,
  RESOURCE: 404,
  TIMEOUT: 504,
  UNAVAILABLE: 503,
  VALIDATION: 400,
};

/**
 * HTTP status for each MCP / JSON-RPC error code, used when nothing more specific is known.
 * Unlisted codes are treated as 500.
 * @constant
 */
export const MCP_CODE_TO_STATUS_MAP: Record<number, number> = {
  [MCP_ERROR_CODES.PARSE_ERROR]: 500,
  [MCP_ERROR_CODES.INVALID_REQUEST]: 400,
  [MCP_ERROR_CODES.METHOD_NOT_FOUND]: 501,
  [MCP_ERROR_CODES.INVALID_PARAMS]: 422,
  [MCP_ERROR_CODES.INTERNAL_ERROR]: 500,
  [MCP_ERROR_CODES.GENERIC_ERROR]: 500,
  [MCP_ERROR_CODES.UNAUTHORIZED]: 401,
  [MCP_ERROR_CODES.FORBIDDEN]: 403,
  [MCP_ERROR_CODES.NOT_FOUND]: 404,
  [MCP_ERROR_CODES.TIMEOUT]: 504,
  [MCP_ERROR_CODES.CONFLICT]: 409,
  [MCP_ERROR_CODES.TOO_MANY_REQUESTS]: 429,
};

/**
 * Upstream statuses that `fromMcpError` passes through in `gateway` mode by default:
 * problems the end user can fix (bad input, missing or conflicting resource).
 * @constant
 */
export const DEFAULT_PASSTHROUGH_STATUSES: readonly number[] = [
  400, 404, 409, 410, 422,
];

/**
 * Status used when an upstream failure cannot be classified more precisely.
 * @constant
 */
export const UPSTREAM_FALLBACK_STATUS = 502;

/**
 * Generic response messages for upstream failures, used unless the developer opts in
 * to exposing the upstream message.
 * @constant
 */
export const UPSTREAM_GENERIC_MESSAGES: Record<number, string> = {
  502: "Upstream service failed",
  503: "Upstream service is temporarily unavailable",
  504: "Upstream service timed out",
};
