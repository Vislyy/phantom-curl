/**
 * Isolated V8 Worker for PhantomCurl Deno Runtime
 *
 * Each page navigation runs inside its own dedicated Web Worker (V8 isolate),
 * guaranteeing clean `globalThis`, lexical `const`/`let` bindings, and ES
 * module cache without spawning a new OS process.
 */

import { installConsoleCapture } from "./browser_apis.ts";
import { handleRequest } from "./ipc.ts";

interface WorkerGlobalBridge {
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
}

// Capture worker IPC handles BEFORE `dom.ts` aliases `globalThis.self = windowProxy`.
const workerScope = globalThis as unknown as WorkerGlobalBridge;
const postToSupervisor = workerScope.postMessage.bind(workerScope);

// Redirect console output to stderr (keeping stdout pure JSON IPC) and capture messages for Python.
const rawStderr = installConsoleCapture();

// Prevent unhandled Promise rejections and uncaught async errors from crashing the worker isolate.
globalThis.addEventListener("unhandledrejection", (event) => {
  event.preventDefault();
  rawStderr("[Deno Worker] Unhandled promise rejection:", event.reason);
});
globalThis.addEventListener("error", (event) => {
  event.preventDefault();
  rawStderr("[Deno Worker] Uncaught error:", event.error ?? event.message);
});

// Hide Deno and Node-compat host globals from untrusted page JavaScript
// (otherwise `process.env` proxies throw `Deno is not defined`, `setImmediate`
// bypasses the deterministic timer queue, and host identity leaks).
Reflect.deleteProperty(globalThis, "Deno");
Reflect.deleteProperty(globalThis, "process");
Reflect.deleteProperty(globalThis, "setImmediate");
Reflect.deleteProperty(globalThis, "clearImmediate");

workerScope.addEventListener("message", async (event: MessageEvent) => {
  const request = event.data;
  try {
    const response = await handleRequest(request);
    postToSupervisor({ kind: "response", response });
  } catch (error) {
    postToSupervisor({
      kind: "response",
      response: {
        type: "error",
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        id: request?.id ?? null,
      },
    });
  }
});

// Signal supervisor that Linkedom and all bridges are loaded and ready.
postToSupervisor({ kind: "ready" });
