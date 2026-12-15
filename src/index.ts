/* Constants */
export {
  CATEGORY_TO_STATUS_MAP,
  ClassLimits,
  DEFAULT_PASSTHROUGH_STATUSES,
  DEFAULT_RECOVERY_HINTS,
  MCP_CODE_TO_STATUS_MAP,
  MCP_ERROR_CODES,
  RETRYABLE_STATUS_CODES,
  STATUS_TO_CATEGORY_MAP,
  UPSTREAM_FALLBACK_STATUS,
  UPSTREAM_GENERIC_MESSAGES,
} from "./constants";

/* Interfaces */
export type {
  FromMcpErrorMode,
  IFromMcpErrorOptions,
  IMcpContentItem,
  IMcpEmbeddedResource,
  IMcpImageContent,
  IMcpTextContent,
  IMcpErrorMeta,
  IMcpErrorPayload,
  IMcpProtocolError,
  IMcpResultMeta,
  IMcpToolResult,
  IMcpToolResultOptions,
  IUpstreamMcpError,
  McpErrorCategory,
  UpstreamMcpErrorSource,
} from "./interfaces";

/* Utilities */
export { extractUpstreamError, resolveErrorMeta } from "./utils";

/* Library */
export {
  fromMcpError,
  KitMcpErrorFormatter,
  mapStatusToMcpCode,
  mcpErrorFormatter,
  toMcpProtocolError,
  toMcpToolResult,
} from "./lib";
