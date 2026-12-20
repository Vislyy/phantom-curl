/**
 * IPC Protocol Handler
 *
 * Registers all PhantomCurl runtime bridges on startup and routes incoming
 * Python JSON requests (`eval`, `initDOM`) to the appropriate handler.
 */

import { initDOM, installBrowserEnvironment, registerDomBridge } from "./dom.ts";
import { registerElementsBridge } from "./elements.ts";
import { registerNavigationBridge } from "./navigation.ts";
import { registerNetworkBridge } from "./network.ts";
import { registerStorageBridge } from "./storage.ts";
import { registerTimerBridge } from "./timers.ts";

// Register all bridges and baseline browser globals once on runtime startup.
installBrowserEnvironment();
registerDomBridge();
registerElementsBridge();
registerStorageBridge();
registerTimerBridge();
registerNetworkBridge();
registerNavigationBridge();

interface EvalRequest {
  type: "eval";
  code: string;
  id: number;
}

interface InitDOMRequest {
  type: "initDOM";
  html: string;
  url: string;
  referrer?: string | null;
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

export function handleRequest(request: Request): Promise<Response> | Response {
  switch (request.type) {
    case "eval":
      return handleEval(request);
    case "initDOM":
      return handleInitDOM(request);
    default: {
      const unknownRequest = request as { type?: unknown; id?: number };
      return {
        type: "error",
        message: `Unknown request type: ${String(unknownRequest.type)}`,
        id: unknownRequest.id ?? 0,
      };
    }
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

function handleInitDOM(request: InitDOMRequest): ResultResponse | ErrorResponse {
  try {
    initDOM(request.html, request.url, request.referrer);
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

function serializeValue(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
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
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    return value.map((item) => serializeValue(item, seen));
  }

  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      if (seen.has(value)) {
        return "[Circular]";
      }
      seen.add(value);
      const result: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(value)) {
        result[key] = serializeValue(val, seen);
      }
      return result;
    }
  }

  try {
    return String(value);
  } catch {
    return "[Object]";
  }
}
