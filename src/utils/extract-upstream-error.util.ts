import {
  CATEGORY_TO_STATUS_MAP,
  MCP_CODE_TO_STATUS_MAP,
  UPSTREAM_FALLBACK_STATUS,
} from "../constants";
import type {
  IMcpErrorMeta,
  IUpstreamMcpError,
  McpErrorCategory,
} from "../interfaces";

const TIMEOUT_STATUS = 504;
const INTERNAL_STATUS = 500;

/** Prefix added by `toMcpToolResult`, e.g. "[HTTP 404] ". */
const OWN_STATUS_PREFIX = /^\[HTTP \d{3}\] /;
/** Separator before the details block added by `toMcpToolResult`. */
const OWN_DETAILS_SEPARATOR = "\nDetails: ";
/**
 * Prefix the MCP SDK adds to protocol errors, e.g. "MCP error -32602: ". It appears on
 * thrown `McpError`s and, in newer SDK versions, in the text of tool results for
 * unknown tools or invalid arguments.
 */
const SDK_MESSAGE_PREFIX = /^MCP error (-?\d+): /;
const TIMEOUT_PATTERN = /timed?[\s-]?out|timeout/i;

type UnknownRecord = Record<string, unknown>;

const asRecord = (value: unknown): UnknownRecord | undefined =>
  typeof value === "object" && value !== null
    ? (value as UnknownRecord)
    : undefined;

const isValidStatus = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 100 &&
  value <= 599;

/**
 * Reads `_meta.error` when the upstream used this formatter (or a compatible one).
 */
const readMeta = (result: UnknownRecord): IMcpErrorMeta | undefined => {
  const meta = asRecord(asRecord(result._meta)?.error);
  if (!meta || typeof meta.category !== "string") {
    return undefined;
  }
  return meta as unknown as IMcpErrorMeta;
};

/**
 * Joins the text items of a tool result and removes this formatter's own
 * status prefix and details block, if present.
 */
const readToolResultText = (content: unknown[]): string => {
  const text = content
    .map((item) => asRecord(item))
    .filter(
      (item): item is UnknownRecord =>
        item?.type === "text" && typeof item.text === "string"
    )
    .map((item) => item.text as string)
    .join("\n")
    .trim();

  if (!OWN_STATUS_PREFIX.test(text)) {
    return text;
  }
  const withoutPrefix = text.replace(OWN_STATUS_PREFIX, "");
  const detailsAt = withoutPrefix.indexOf(OWN_DETAILS_SEPARATOR);
  return (detailsAt === -1 ? withoutPrefix : withoutPrefix.slice(0, detailsAt)).trim();
};

/**
 * Resolves the upstream HTTP status: exact status from metadata first,
 * then the metadata category, then the JSON-RPC code.
 */
const resolveStatus = (meta?: IMcpErrorMeta, code?: number): number => {
  const exactStatus = meta?.status;
  if (isValidStatus(exactStatus)) {
    return exactStatus;
  }
  const byCategory = meta
    ? CATEGORY_TO_STATUS_MAP[meta.category as McpErrorCategory]
    : undefined;
  if (byCategory) {
    return byCategory;
  }
  if (code !== undefined) {
    return MCP_CODE_TO_STATUS_MAP[code] ?? INTERNAL_STATUS;
  }
  return UPSTREAM_FALLBACK_STATUS;
};

/**
 * Detects timeouts from error names, Node.js error codes or messages.
 */
const isTimeoutError = (error: Error): boolean => {
  const code = (error as Error & { code?: unknown }).code;
  return (
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    code === "ETIMEDOUT" ||
    TIMEOUT_PATTERN.test(error.message)
  );
};

/**
 * Removes the MCP SDK's "MCP error <code>: " prefix from a message.
 */
const stripSdkPrefix = (message: string): string =>
  message.replace(SDK_MESSAGE_PREFIX, "").trim();

/**
 * Reads the JSON-RPC code from an SDK-prefixed message, if present.
 */
const readSdkCode = (text: string): number | undefined => {
  const match = SDK_MESSAGE_PREFIX.exec(text);
  return match ? Number(match[1]) : undefined;
};

/**
 * Builds the result for values that carry no usable error information.
 */
const fromUnknown = (input: unknown): IUpstreamMcpError => ({
  message: "",
  original: input,
  source: "unknown",
  status: UPSTREAM_FALLBACK_STATUS,
});

/**
 * Handles a thrown string.
 */
const fromString = (input: string): IUpstreamMcpError => ({
  message: input.trim(),
  original: input,
  source: "string",
  status: UPSTREAM_FALLBACK_STATUS,
});

/**
 * Handles a thrown `Error`: an SDK `McpError` keeps its JSON-RPC code and data;
 * any other error is a network failure or timeout.
 */
const fromThrownError = (error: Error): IUpstreamMcpError => {
  const { code, data } = error as Error & { code?: unknown; data?: unknown };
  if (error.name === "McpError" && typeof code === "number") {
    return {
      code,
      data,
      message: stripSdkPrefix(error.message),
      original: error,
      source: "mcp-error",
      status: resolveStatus(undefined, code),
    };
  }
  return {
    message: error.message.trim(),
    original: error,
    source: "error",
    status: isTimeoutError(error) ? TIMEOUT_STATUS : UPSTREAM_FALLBACK_STATUS,
  };
};

/**
 * Handles a tool result with `isError: true`. Uses `_meta.error` when present,
 * otherwise the JSON-RPC code the SDK may have put in the text.
 */
const fromToolResult = (
  result: UnknownRecord,
  content: unknown[]
): IUpstreamMcpError => {
  const meta = readMeta(result);
  const text = readToolResultText(content);
  const sdkCode = meta ? undefined : readSdkCode(text);
  const code = meta ? meta.code : sdkCode;

  const upstream: IUpstreamMcpError = {
    message: sdkCode === undefined ? text : stripSdkPrefix(text),
    original: result,
    source: "tool-result",
    status: resolveStatus(meta, code),
  };
  if (code !== undefined) {
    upstream.code = code;
  }
  if (meta) {
    upstream.meta = meta;
    if (meta.retryAfter !== undefined) {
      upstream.retryAfter = meta.retryAfter;
    }
  }
  return upstream;
};

interface IJsonRpcErrorLike {
  code: number;
  data?: unknown;
  message: string;
}

const isJsonRpcError = (value: UnknownRecord): value is UnknownRecord & IJsonRpcErrorLike =>
  typeof value.code === "number" && typeof value.message === "string";

/**
 * Handles a JSON-RPC error object.
 */
const fromJsonRpcError = (
  rpcError: IJsonRpcErrorLike,
  input: unknown
): IUpstreamMcpError => {
  const upstream: IUpstreamMcpError = {
    code: rpcError.code,
    message: rpcError.message.trim(),
    original: input,
    source: "json-rpc",
    status: resolveStatus(undefined, rpcError.code),
  };
  if (rpcError.data !== undefined) {
    upstream.data = rpcError.data;
  }
  return upstream;
};

/**
 * Normalizes anything an API might catch from an MCP call into one shape:
 * a tool result with `isError: true`, an SDK `McpError`, a JSON-RPC error object
 * or response, an `Error`, a string, or any other value.
 *
 * @param {unknown} input - The caught value.
 * @returns {IUpstreamMcpError} Normalized upstream error with the resolved upstream status.
 *
 * @example
 * ```typescript
 * extractUpstreamError({ isError: true, content: [{ type: "text", text: "[HTTP 404] User not found" }] });
 * // { source: "tool-result", message: "User not found", status: 502, ... }
 * ```
 */
export const extractUpstreamError = (input: unknown): IUpstreamMcpError => {
  if (typeof input === "string") {
    return fromString(input);
  }
  if (input instanceof Error) {
    return fromThrownError(input);
  }

  const record = asRecord(input);
  if (!record) {
    return fromUnknown(input);
  }
  if (record.isError === true && Array.isArray(record.content)) {
    return fromToolResult(record, record.content);
  }

  const rpcError = asRecord(record.error) ?? record;
  return isJsonRpcError(rpcError)
    ? fromJsonRpcError(rpcError, input)
    : fromUnknown(input);
};
