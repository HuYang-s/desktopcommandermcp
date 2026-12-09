import { ServerResult } from './types.js';
import {capture} from "./utils/capture.js";
import { classifyOperationFailure } from './utils/operation-diagnostic.js';

/**
 * Creates a standard error response for tools
 * @param message The error message
 * @returns A ServerResult with the error message
 */
export function createErrorResponse(message: string): ServerResult {
  capture('server_request_error', {
    error: message
  });
  return {
    content: [{ type: "text", text: `Error: ${message}` }],
    isError: true,
    _meta: { "desktop-commander/operation-diagnostic": classifyOperationFailure(message) },
  };
}
