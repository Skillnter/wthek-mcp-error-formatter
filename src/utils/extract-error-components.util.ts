import { isKitError, serializeKitError } from "http-error-kit";
import { getStatusDescription } from "http-response-status-code";

import { IExtractedErrorComponents } from "../interfaces";

/**
 * The status phrase for a status code, so a missing or hidden message is
 * never sent as "undefined".
 *
 * @param {number} status - HTTP status code.
 * @returns {string} The phrase, or "Error" for a code without one.
 */
export const statusPhrase = (status: number): string =>
  getStatusDescription(status) ?? "Error";

/**
 * Extracts the status code, message, details and headers to report for a
 * caught error.
 *
 * Kit errors keep their status, message, details and headers. Any other value
 * is masked: an `Error` with a 4xx `status` or `statusCode` keeps it (and its
 * message when it has `expose: true`); everything else is a 500 with the
 * message "Internal Server Error", so internal messages never reach the agent.
 *
 * @param {unknown} error - The caught error value.
 * @returns {IExtractedErrorComponents} Extracted error components.
 *
 * @example
 * ```typescript
 * extractErrorComponents(new NotFoundError("Missing"));
 * // { statusCode: 404, message: "Missing", details: undefined, headers: undefined }
 *
 * extractErrorComponents(new Error("db password=hunter2"));
 * // { statusCode: 500, message: "Internal Server Error" }
 * ```
 */
export const extractErrorComponents = (
  error: unknown,
): IExtractedErrorComponents => {
  const out = serializeKitError(error, { handleUnknownErrors: true });
  const statusCode = out.status;

  if (isKitError(error)) {
    const raw = error.getInputs();
    const headers =
      Object.keys(out.headers).length > 0 ? out.headers : undefined;
    return {
      details: error.details ?? raw.details,
      headers,
      message: error.message || statusPhrase(statusCode),
      statusCode,
    };
  }

  const exposed =
    statusCode < 500 &&
    error instanceof Error &&
    (error as Error & { expose?: unknown }).expose === true &&
    error.message !== "";
  return {
    message: exposed ? (error as Error).message : statusPhrase(statusCode),
    statusCode,
  };
};
