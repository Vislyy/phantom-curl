/**
 * IPC Protocol Handler
 * Handles communication between Python and Deno runtime.
 */

interface EvalRequest {
  type: "eval";
  code: string;
  id: number;
}

interface InitDOMRequest {
  type: "initDOM";
  html: string;
  url: string;
  id: number;
}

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

type Request = EvalRequest | InitDOMRequest;
type Response = ResultResponse | ErrorResponse;

export async function handleRequest(request: Request): Promise<Response> {
  switch (request.type) {
    case "eval":
      return handleEval(request);
    case "initDOM":
      return await handleInitDOM(request);
    default:
      return {
        type: "error",
        message: `Unknown request type: ${(request as any).type}`,
        id: (request as any).id ?? 0,
      };
  }
}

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

async function handleInitDOM(request: InitDOMRequest): Promise<ResultResponse | ErrorResponse> {
  try {
    const { parseHTML } = await import("npm:linkedom@0.18.5");

    const { document, window, navigator } = parseHTML(request.html, {
      url: request.url,
    });

    (globalThis as any).document = document;
    (globalThis as any).window = window;
    (globalThis as any).navigator = navigator;
    (globalThis as any).location = window.location;

    return {
      type: "result",
      value: null,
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
