import {
  KitGeneralError,
  KitHttpError,
  KitHttpErrorConfig,
  NotFoundError,
} from "http-error-kit";
import {
  CATEGORY_TO_STATUS_MAP,
  DEFAULT_PASSTHROUGH_STATUSES,
  DEFAULT_RECOVERY_HINTS,
  extractUpstreamError,
  fromMcpError,
  IUpstreamMcpError,
  MCP_CODE_TO_STATUS_MAP,
  MCP_ERROR_CODES,
  resolveErrorMeta,
  toMcpToolResult,
  UPSTREAM_FALLBACK_STATUS,
  UPSTREAM_GENERIC_MESSAGES,
} from "../src";

/** Builds an SDK-style McpError without depending on the SDK. */
const mcpError = (code: number, message: string, data?: unknown): Error => {
  const error = new Error(`MCP error ${code}: ${message}`) as Error & {
    code: number;
    data?: unknown;
  };
  error.name = "McpError";
  error.code = code;
  error.data = data;
  return error;
};

const toolResult = (text: string, meta?: Record<string, unknown>) => ({
  ...(meta ? { _meta: { error: meta } } : {}),
  content: [{ text, type: "text" }],
  isError: true,
});

const statusOf = (error: KitHttpError | KitGeneralError): number | undefined =>
  (error as KitHttpError).statusCode;

describe("*** extractUpstreamError ***", () => {
  it("should read strings and unknown values", () => {
    expect(extractUpstreamError("  boom ")).toEqual({
      message: "boom",
      original: "  boom ",
      source: "string",
      status: 502,
    });
    for (const value of [undefined, null, 42, { foo: "bar" }]) {
      const upstream = extractUpstreamError(value);
      expect(upstream.source).toBe("unknown");
      expect(upstream.message).toBe("");
      expect(upstream.status).toBe(502);
    }
  });

  it("should strip the SDK prefix from McpError and keep code and data", () => {
    const upstream = extractUpstreamError(
      mcpError(MCP_ERROR_CODES.INVALID_PARAMS, "Invalid id", { field: "id" }),
    );
    expect(upstream).toEqual(
      expect.objectContaining({
        code: -32602,
        data: { field: "id" },
        message: "Invalid id",
        source: "mcp-error",
        status: 422,
      }),
    );
  });

  it("should treat an McpError with an unlisted code as an internal failure", () => {
    expect(extractUpstreamError(mcpError(-32050, "custom")).status).toBe(500);
  });

  it("should detect timeouts on plain errors", () => {
    const named = new Error("x");
    named.name = "TimeoutError";
    const aborted = new Error("x");
    aborted.name = "AbortError";
    const coded = Object.assign(new Error("x"), { code: "ETIMEDOUT" });
    const worded = new Error("Request timed out after 30s");

    for (const error of [named, aborted, coded, worded]) {
      expect(extractUpstreamError(error).status).toBe(504);
    }
    const network = extractUpstreamError(new Error("ECONNREFUSED"));
    expect(network).toEqual(
      expect.objectContaining({
        message: "ECONNREFUSED",
        source: "error",
        status: 502,
      }),
    );
  });

  it("should not treat an Error named McpError without a numeric code as McpError", () => {
    const error = new Error("odd");
    error.name = "McpError";
    expect(extractUpstreamError(error).source).toBe("error");
  });

  it("should read JSON-RPC error objects and responses", () => {
    expect(
      extractUpstreamError({
        code: MCP_ERROR_CODES.NOT_FOUND,
        message: " Missing ",
      }),
    ).toEqual({
      code: -32004,
      message: "Missing",
      original: { code: -32004, message: " Missing " },
      source: "json-rpc",
      status: 404,
    });

    const response = {
      error: {
        code: MCP_ERROR_CODES.TOO_MANY_REQUESTS,
        data: { limit: 5 },
        message: "Slow down",
      },
      id: 1,
      jsonrpc: "2.0",
    };
    expect(extractUpstreamError(response)).toEqual(
      expect.objectContaining({
        data: { limit: 5 },
        source: "json-rpc",
        status: 429,
      }),
    );
    expect(extractUpstreamError({ code: -32099, message: "x" }).status).toBe(
      500,
    );
  });

  it("should prefer the exact status in tool result metadata", () => {
    const upstream = extractUpstreamError(
      toolResult("[HTTP 409] Duplicate email", {
        category: "CONFLICT",
        code: MCP_ERROR_CODES.CONFLICT,
        retryAfter: 10,
        status: 409,
      }),
    );
    expect(upstream).toEqual(
      expect.objectContaining({
        code: -32009,
        message: "Duplicate email",
        retryAfter: 10,
        source: "tool-result",
        status: 409,
      }),
    );
    expect(upstream.meta?.category).toBe("CONFLICT");
  });

  it("should fall back to category, then code, when metadata has no valid status", () => {
    expect(
      extractUpstreamError(
        toolResult("x", { category: "RATE_LIMIT", code: -32029, status: 999 }),
      ).status,
    ).toBe(429);
    expect(
      extractUpstreamError(
        toolResult("x", { category: "SOMETHING_NEW", code: -32004 }),
      ).status,
    ).toBe(404);
  });

  it("should use the code of metadata without a category", () => {
    const upstream = extractUpstreamError(
      toolResult("Tool crashed", { code: -32603 }),
    );
    expect(upstream.meta).toBeUndefined();
    expect(upstream.code).toBe(-32603);
    expect(upstream.status).toBe(500);
  });

  it("should join text items, skip other content, and keep foreign text as-is", () => {
    const upstream = extractUpstreamError({
      content: [
        { text: "Line one", type: "text" },
        { data: "...", mimeType: "image/png", type: "image" },
        null,
        { text: "Line two", type: "text" },
      ],
      isError: true,
    });
    expect(upstream.message).toBe("Line one\nLine two");
    expect(upstream.status).toBe(502);
  });

  it("should strip this formatter's prefix and details block", () => {
    expect(
      extractUpstreamError(
        toolResult(
          '[HTTP 400] Invalid email\nDetails: {\n  "field": "email"\n}',
        ),
      ).message,
    ).toBe("Invalid email");
    expect(
      extractUpstreamError(toolResult("[HTTP 400] Invalid email")).message,
    ).toBe("Invalid email");
    expect(
      extractUpstreamError(toolResult("Plain\nDetails: kept")).message,
    ).toBe("Plain\nDetails: kept");
  });

  it("should read the SDK error code from tool result text", () => {
    const unknownTool = extractUpstreamError(
      toolResult("MCP error -32602: Tool search not found"),
    );
    expect(unknownTool).toEqual(
      expect.objectContaining({
        code: -32602,
        message: "Tool search not found",
        status: 422,
      }),
    );
    expect(
      extractUpstreamError(toolResult("MCP error -32603: boom")).status,
    ).toBe(500);
  });

  it("should not treat successful tool results as tool errors", () => {
    expect(extractUpstreamError({ content: [], isError: false }).source).toBe(
      "unknown",
    );
  });
});

describe("*** fromMcpError ***", () => {
  it("should return a KitHttpError", () => {
    expect(fromMcpError("x")).toBeInstanceOf(KitHttpError);
  });

  describe("gateway mode (default)", () => {
    it("should pass user-fixable errors through with the upstream message", () => {
      const notFound = fromMcpError(
        toolResult("[HTTP 404] User 7 not found", {
          category: "RESOURCE",
          code: -32004,
          status: 404,
        }),
      );
      expect(statusOf(notFound)).toBe(404);
      expect(notFound.message).toBe("User 7 not found");

      const invalid = fromMcpError(
        mcpError(MCP_ERROR_CODES.INVALID_PARAMS, "id must be a number"),
      );
      expect(statusOf(invalid)).toBe(422);
      expect(invalid.message).toBe("id must be a number");
    });

    it("should use the reason phrase when a passed-through error has no message", () => {
      const error = fromMcpError({
        code: MCP_ERROR_CODES.INVALID_REQUEST,
        message: "",
      });
      expect(statusOf(error)).toBe(400);
      expect(error.message).toBe("Bad Request");
    });

    it("should turn upstream auth and server failures into a generic 502", () => {
      for (const input of [
        mcpError(MCP_ERROR_CODES.UNAUTHORIZED, "API key expired"),
        mcpError(
          MCP_ERROR_CODES.INTERNAL_ERROR,
          "NullPointerException at db.ts:42",
        ),
        mcpError(MCP_ERROR_CODES.METHOD_NOT_FOUND, "Unknown tool"),
        new Error("ECONNREFUSED 10.0.0.3:8080"),
      ]) {
        const error = fromMcpError(input);
        expect(statusOf(error)).toBe(502);
        expect(error.message).toBe("Upstream service failed");
      }
    });

    it("should turn rate limits into 503 with Retry-After", () => {
      const error = fromMcpError(
        toolResult("[HTTP 429] Too many requests", {
          category: "RATE_LIMIT",
          code: -32029,
          retryAfter: 30,
          status: 429,
        }),
      );
      expect(statusOf(error)).toBe(503);
      expect(error.message).toBe("Upstream service is temporarily unavailable");
      expect(error.headers).toEqual({ "Retry-After": "30" });

      expect(
        statusOf(
          fromMcpError(
            toolResult("busy", {
              category: "TIMEOUT",
              code: -32008,
              status: 503,
            }),
          ),
        ),
      ).toBe(503);
    });

    it("should turn timeouts into 504 without Retry-After", () => {
      const error = fromMcpError(
        toolResult("slow", {
          category: "TIMEOUT",
          code: -32008,
          retryAfter: 5,
          status: 504,
        }),
      );
      expect(statusOf(error)).toBe(504);
      expect(error.message).toBe("Upstream service timed out");
      expect(error.headers).toBeUndefined();

      expect(
        statusOf(
          fromMcpError(
            toolResult("x", { category: "TIMEOUT", code: -32008, status: 408 }),
          ),
        ),
      ).toBe(504);
    });

    it("should honour custom passthrough statuses", () => {
      const error = fromMcpError(
        mcpError(MCP_ERROR_CODES.UNAUTHORIZED, "Sign in again"),
        {
          passthroughStatuses: [401],
        },
      );
      expect(statusOf(error)).toBe(401);
      expect(error.message).toBe("Sign in again");

      expect(
        statusOf(
          fromMcpError(mcpError(MCP_ERROR_CODES.NOT_FOUND, "x"), {
            passthroughStatuses: [],
          }),
        ),
      ).toBe(502);
    });
  });

  describe("passthrough mode", () => {
    it("should keep the upstream status", () => {
      const error = fromMcpError(
        mcpError(MCP_ERROR_CODES.UNAUTHORIZED, "Token expired"),
        {
          mode: "passthrough",
        },
      );
      expect(statusOf(error)).toBe(401);
      expect(error.message).toBe("Token expired");
    });

    it("should use reason phrases for 5xx without a generic message", () => {
      const error = fromMcpError(
        mcpError(MCP_ERROR_CODES.METHOD_NOT_FOUND, "x"),
        { mode: "passthrough" },
      );
      expect(statusOf(error)).toBe(501);
      expect(error.message).toBe("Not Implemented");
    });

    it("should fall back to a generic message for non-standard statuses", () => {
      const error = fromMcpError(
        toolResult("", { category: "GENERIC", code: -32000, status: 299 }),
        {
          mode: "passthrough",
        },
      );
      expect(statusOf(error)).toBe(299);
      expect(error.message).toBe("Upstream request failed");
    });

    it("should keep Retry-After on rate limits", () => {
      const error = fromMcpError(
        toolResult("slow down", {
          category: "RATE_LIMIT",
          code: -32029,
          retryAfter: "60",
          status: 429,
        }),
        { mode: "passthrough" },
      );
      expect(statusOf(error)).toBe(429);
      expect(error.headers).toEqual({ "Retry-After": "60" });
    });
  });

  describe("messages", () => {
    const crash = mcpError(
      MCP_ERROR_CODES.INTERNAL_ERROR,
      "Search index unavailable",
    );

    it("should expose the upstream 5xx message only when asked", () => {
      expect(fromMcpError(crash).message).toBe("Upstream service failed");
      expect(fromMcpError(crash, { exposeUpstreamMessage: true }).message).toBe(
        "Search index unavailable",
      );
      expect(
        fromMcpError(
          { code: -32603, message: "" },
          { exposeUpstreamMessage: true },
        ).message,
      ).toBe("Upstream service failed");
    });

    it("should use a fixed custom message", () => {
      expect(fromMcpError(crash, { message: "Search is down" }).message).toBe(
        "Search is down",
      );
    });

    it("should build a custom message from the upstream error", () => {
      let received: IUpstreamMcpError | undefined;
      const error = fromMcpError(crash, {
        message: (upstream) => {
          received = upstream;
          return `Search failed (${upstream.code})`;
        },
      });
      expect(error.message).toBe("Search failed (-32603)");
      expect(received?.message).toBe("Search index unavailable");
    });
  });

  describe("already converted errors", () => {
    it("should return a KitHttpError unchanged when converted twice", () => {
      const once = fromMcpError(
        toolResult("[HTTP 404] User 7 not found", {
          category: "RESOURCE",
          code: -32004,
          status: 404,
        }),
      );
      expect(fromMcpError(once)).toBe(once);
      expect(statusOf(fromMcpError(once))).toBe(404);
    });

    it("should keep the status when the result is thrown and caught in the same try block", () => {
      const result = toMcpToolResult(new NotFoundError("User 7 not found"));
      let converted: KitHttpError | KitGeneralError | undefined;
      try {
        throw fromMcpError(result);
      } catch (err) {
        converted = fromMcpError(err);
      }
      expect((converted as KitHttpError).statusCode).toBe(404);
      expect(converted?.message).toBe("User 7 not found");
    });

    it("should pass the application's own http-error-kit errors through", () => {
      const own = new NotFoundError("Order not found");
      expect(fromMcpError(own)).toBe(own);
    });
  });

  describe("cause", () => {
    it("should attach the upstream error for logging without exposing it", () => {
      const input = mcpError(
        MCP_ERROR_CODES.INTERNAL_ERROR,
        "secret stack trace",
      );
      const error = fromMcpError(input);
      const cause = (error as KitHttpError & { cause: IUpstreamMcpError })
        .cause;

      expect(cause.message).toBe("secret stack trace");
      expect(cause.original).toBe(input);
      expect(Object.keys(error)).not.toContain("cause");
      expect(JSON.stringify(error)).not.toContain("secret stack trace");
    });
  });

  describe("round trip with toMcpToolResult", () => {
    it("should restore the exact status and message", () => {
      const upstream = toMcpToolResult(
        new NotFoundError("User 7 not found", { id: 7 }),
      );
      expect(upstream._meta?.error.status).toBe(404);

      const error = fromMcpError(upstream);
      expect(statusOf(error)).toBe(404);
      expect(error.message).toBe("User 7 not found");
    });

    it("should keep Retry-After from a rate-limited upstream", () => {
      const limited = new KitHttpError(429, "Slow down").setHeaders({
        "Retry-After": "15",
      });
      const error = fromMcpError(toMcpToolResult(limited));
      expect(statusOf(error)).toBe(503);
      expect(error.headers).toEqual({ "Retry-After": "15" });
    });
  });
});

describe("*** fromMcpError with an application formatter ***", () => {
  afterEach(() => {
    KitHttpErrorConfig.resetFormatter();
  });

  it("should apply the configured http-error-kit formatter and keep headers and cause", () => {
    KitHttpErrorConfig.configureFormatter((statusCode, message) => ({
      error: { message },
      status: statusCode,
    }));
    const limited = new KitHttpError(429, "Slow down").setHeaders({
      "Retry-After": "15",
    });
    const error = fromMcpError(toMcpToolResult(limited));

    expect(error).toEqual(
      expect.objectContaining({
        error: { message: "Upstream service is temporarily unavailable" },
        status: 503,
      }),
    );
    expect(error.getInputs().statusCode).toBe(503);
    expect(error.headers).toEqual({ "Retry-After": "15" });
    expect(
      (error as KitHttpError & { cause: IUpstreamMcpError }).cause.message,
    ).toBe("Slow down");
    expect(Object.keys(error)).not.toContain("cause");
  });
});

describe("*** resolveErrorMeta status ***", () => {
  it("should record the HTTP status", () => {
    expect(resolveErrorMeta(404, MCP_ERROR_CODES.NOT_FOUND).status).toBe(404);
  });
});

describe("*** MCP to HTTP mapping constants ***", () => {
  it("should map every MCP error code to an HTTP status", () => {
    for (const code of Object.values(MCP_ERROR_CODES)) {
      expect(MCP_CODE_TO_STATUS_MAP[code]).toBeGreaterThanOrEqual(400);
    }
  });

  it("should map every error category to an HTTP status", () => {
    expect(Object.keys(CATEGORY_TO_STATUS_MAP).sort()).toEqual(
      Object.keys(DEFAULT_RECOVERY_HINTS).sort(),
    );
  });

  it("should only pass through client errors by default", () => {
    for (const status of DEFAULT_PASSTHROUGH_STATUSES) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(500);
    }
  });

  it("should have a generic message for every gateway failure status", () => {
    expect(UPSTREAM_FALLBACK_STATUS).toBe(502);
    expect(Object.keys(UPSTREAM_GENERIC_MESSAGES).map(Number)).toEqual([
      502, 503, 504,
    ]);
  });
});
