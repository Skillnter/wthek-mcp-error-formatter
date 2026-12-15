import {
  KitHttpError,
  KitHttpErrorConfig,
  NotFoundError,
  UnauthorizedError,
} from "http-error-kit";
import {
  CATEGORY_TO_STATUS_MAP,
  DEFAULT_RECOVERY_HINTS,
  MCP_ERROR_CODES,
  extractUpstreamError,
  fromMcpError,
  mcpErrorFormatter,
  toMcpProtocolError,
  toMcpToolResult,
} from "../src";
import { statusPhrase } from "../src/utils";

const statusError = (status: number, message: string, expose?: boolean) =>
  Object.assign(new Error(message), { status, expose });

afterEach(() => {
  KitHttpErrorConfig.resetFormatter();
});

describe("masking unknown errors (#12)", () => {
  it.each([
    ["an Error", new Error("db password=hunter2")],
    ["a string", "db password=hunter2"],
    ["undefined", undefined],
    ["null", null],
    ["an object", { secret: "hunter2" }],
  ])("hides %s from the agent", (_name, value) => {
    const text = toMcpToolResult(value).content[0].text as string;
    expect(text).toBe("[HTTP 500] Internal Server Error");
    expect(toMcpProtocolError(value)).toEqual({
      code: MCP_ERROR_CODES.INTERNAL_ERROR,
      message: "Internal Server Error",
    });
  });

  it("keeps the status and exposed message of a 4xx error", () => {
    const result = toMcpToolResult(statusError(403, "No access", true));
    expect(result.content[0].text).toBe("[HTTP 403] No access");
    expect(result._meta?.error).toMatchObject({
      category: "AUTHORIZATION",
      status: 403,
    });
  });

  it("uses the status phrase for a 4xx error that isn't exposed", () => {
    expect(toMcpToolResult(statusError(404, "SECRET")).content[0].text).toBe(
      "[HTTP 404] Not Found",
    );
  });

  it("uses the status phrase for an exposed 4xx error with no message", () => {
    expect(toMcpToolResult(statusError(409, "", true)).content[0].text).toBe(
      "[HTTP 409] Conflict",
    );
  });

  it("masks a 5xx error even when it is marked expose", () => {
    expect(
      toMcpToolResult(statusError(503, "SECRET", true)).content[0].text,
    ).toBe("[HTTP 500] Internal Server Error");
  });

  it("keeps a kit error's own 5xx message", () => {
    expect(
      toMcpToolResult(new KitHttpError(503, "Search index rebuilding"))
        .content[0].text,
    ).toBe("[HTTP 503] Search index rebuilding");
  });

  it("reads a kit error's headers, such as Retry-After", () => {
    const error = new UnauthorizedError("Token expired").setHeader(
      "Retry-After",
      "30",
    );
    expect(toMcpToolResult(error)._meta?.error.retryAfter).toBe(30);
  });

  it("uses the status phrase for a kit error with an empty message", () => {
    expect(toMcpToolResult(new KitHttpError(500, "")).content[0].text).toBe(
      "[HTTP 500] Internal Server Error",
    );
  });

  it("works with Problem Details on", () => {
    KitHttpErrorConfig.useProblemDetails();
    expect(toMcpToolResult(new NotFoundError("Gone")).content[0].text).toBe(
      "[HTTP 404] Gone",
    );
  });
});

describe("mcpErrorFormatter", () => {
  it("never writes 'undefined' for a missing message", () => {
    const payload = mcpErrorFormatter(500, undefined as unknown as string);
    expect(payload.message).toBe("Internal Server Error");
    expect(payload.content[0].text).toBe("[HTTP 500] Internal Server Error");
  });

  it("is used by KitHttpError without a message", () => {
    const payload = new KitHttpError(500, "")
      .setFormatter(mcpErrorFormatter)
      .toJSON() as { content: { text: string }[] };
    expect(payload.content[0].text).not.toContain("undefined");
  });
});

describe("statusPhrase", () => {
  it("falls back for a code without a phrase", () => {
    expect(statusPhrase(599)).toBe("Error");
  });
});

describe("503 Service Unavailable", () => {
  it("is categorised UNAVAILABLE, retryable, with its own hint", () => {
    const meta = toMcpToolResult(new KitHttpError(503, "Down"))._meta?.error;
    expect(meta).toMatchObject({
      category: "UNAVAILABLE",
      code: MCP_ERROR_CODES.INTERNAL_ERROR,
      recoveryHint: DEFAULT_RECOVERY_HINTS.UNAVAILABLE,
      retryable: true,
      status: 503,
    });
    expect(CATEGORY_TO_STATUS_MAP.UNAVAILABLE).toBe(503);
  });

  it("maps back to 503 from a category-only result", () => {
    expect(
      extractUpstreamError({
        content: [{ text: "x", type: "text" }],
        isError: true,
        _meta: { error: { category: "UNAVAILABLE" } },
      }).status,
    ).toBe(503);
  });
});

describe("400 Bad Request", () => {
  it("maps to JSON-RPC -32602 Invalid params", () => {
    expect(toMcpProtocolError(new KitHttpError(400, "Bad")).code).toBe(-32602);
  });
});

describe("fromMcpError honours an explicit status", () => {
  const passthrough = { mode: "passthrough" as const };

  it.each([
    [
      "_meta.error.status without a category",
      {
        content: [{ text: "gone", type: "text" }],
        isError: true,
        _meta: { error: { status: 404 } },
      },
    ],
    [
      "the [HTTP status] prefix without _meta",
      { content: [{ text: "[HTTP 404] gone", type: "text" }], isError: true },
    ],
    ["{ status, message }", { status: 404, message: "gone" }],
    ["{ statusCode, message }", { statusCode: 404, message: "gone" }],
    [
      "JSON-RPC data.status",
      { error: { code: -32000, message: "gone", data: { status: 404 } } },
    ],
    [
      "a JSON-RPC envelope's status",
      { status: 404, error: { code: -32000, message: "gone" } },
    ],
    ["a thrown Error's status", statusError(404, "gone")],
    [
      "a thrown Error's statusCode",
      Object.assign(new Error("gone"), { statusCode: 404 }),
    ],
    [
      "an McpError's data.status",
      Object.assign(new Error("MCP error -32000: gone"), {
        name: "McpError",
        code: -32000,
        data: { status: 404 },
      }),
    ],
  ])("from %s", (_name, input) => {
    expect(extractUpstreamError(input).status).toBe(404);
    const error = fromMcpError(input, passthrough);
    expect((error as KitHttpError).statusCode).toBe(404);
    expect(error.message).toBe("gone");
  });

  it("passes a 404 through in the default gateway mode", () => {
    expect(
      (fromMcpError({ status: 404, message: "gone" }) as KitHttpError)
        .statusCode,
    ).toBe(404);
  });

  it("ignores a status outside 100-599", () => {
    expect(extractUpstreamError({ status: 999, message: "x" }).status).toBe(
      502,
    );
  });

  it("reads a status record without a message", () => {
    expect(extractUpstreamError({ status: 404 })).toMatchObject({
      message: "",
      source: "unknown",
      status: 404,
    });
  });

  it("round-trips its own tool results without _meta", () => {
    const result = toMcpToolResult(new NotFoundError("User 42 not found"), {
      includeMeta: false,
    });
    expect((fromMcpError(result, passthrough) as KitHttpError).statusCode).toBe(
      404,
    );
  });
});
