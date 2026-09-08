/**
 * IPC Protocol Handler
 *
 * Handles communication between Python and Deno runtime.
 */

// Types requests from Python
interface EvalRequest {
    type: "eval";
    code: string;
    id: number;
}

// Types responses to Python
interface ResultResponse {
    type: "result";
    value: unknown;
    id: number;
}

interface ErrorResponse {
    type: "error";
    message: string;
    stack?: string;
    id: number;
}

type Request = EvalRequest;
type Response = ResultResponse | ErrorResponse;

/** 
 * Handles incoming requests from Python and returns appropriate responses.
*/
export async function handleRequest(request: Request): Promise<Response> {
  switch (request.type) {
    case "eval":
      return handleEval(request);
    default:
      return {
        type: "error",
        message: `Unknown request type: ${(request as any).type}`,
        id: (request as any).id ?? 0,
      };
  }
}

/**
 * Evaluates JavaScript code received from Python and returns the result or an error response.
 */
function handleEval(request: EvalRequest): ResultResponse | ErrorResponse {
  try {
    const result = (0, eval)(request.code);
    return {
      type: "result",
      value: serializeValue(result),
      id: request.id,
    };
  } catch (error) {
    return {
      type: "error",
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      id: request.id,
    };
  }
}

function serializeValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }

  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  
  if (Array.isArray(value)) {
    return value.map(serializeValue);
  }

  if (typeof value === "object" && value.constructor === Object) {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      result[key] = serializeValue(val);
    }
    return result;
  }

  return String(value);
}
