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
    return {
      message: input.trim(),
      original: input,
      source: "string",
      status: UPSTREAM_FALLBACK_STATUS,
    };
  }

  if (input instanceof Error) {
    const code = (input as Error & { code?: unknown }).code;
    if (input.name === "McpError" && typeof code === "number") {
      const data = (input as Error & { data?: unknown }).data;
      return {
        code,
        data,
        message: input.message.replace(SDK_MESSAGE_PREFIX, "").trim(),
        original: input,
        source: "mcp-error",
        status: resolveStatus(undefined, code),
      };
    }
    return {
      message: input.message.trim(),
      original: input,
      source: "error",
      status: isTimeoutError(input) ? TIMEOUT_STATUS : UPSTREAM_FALLBACK_STATUS,
    };
  }

  const record = asRecord(input);
  if (!record) {
    return {
      message: "",
      original: input,
      source: "unknown",
      status: UPSTREAM_FALLBACK_STATUS,
    };
  }

  if (record.isError === true && Array.isArray(record.content)) {
    const meta = readMeta(record);
    const text = readToolResultText(record.content);
    const sdkCode = meta ? undefined : SDK_MESSAGE_PREFIX.exec(text)?.[1];
    const upstream: IUpstreamMcpError = {
      message: sdkCode ? text.replace(SDK_MESSAGE_PREFIX, "").trim() : text,
      original: input,
      source: "tool-result",
      status: resolveStatus(meta, meta?.code ?? (sdkCode ? Number(sdkCode) : undefined)),
    };
    if (sdkCode) {
      upstream.code = Number(sdkCode);
    }
    if (meta) {
      upstream.code = meta.code;
      upstream.meta = meta;
      if (meta.retryAfter !== undefined) {
        upstream.retryAfter = meta.retryAfter;
      }
    }
    return upstream;
  }

  const rpcError = asRecord(record.error) ?? record;
  if (typeof rpcError.code === "number" && typeof rpcError.message === "string") {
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
  }

  return {
    message: "",
    original: input,
    source: "unknown",
    status: UPSTREAM_FALLBACK_STATUS,
  };
};
