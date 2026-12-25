/**
 * Isolated V8 Worker for PhantomCurl Deno Runtime
 *
 * Each page navigation runs inside its own dedicated Web Worker (V8 isolate),
 * guaranteeing clean `globalThis`, lexical `const`/`let` bindings, and ES
 * module cache without spawning a new OS process.
 */

import { handleRequest } from "./ipc.ts";

interface WorkerGlobalBridge {
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
}

// Capture worker IPC handles BEFORE `dom.ts` aliases `globalThis.self = windowProxy`.
const workerScope = globalThis as unknown as WorkerGlobalBridge;
const postToSupervisor = workerScope.postMessage.bind(workerScope);

// Redirect console output to stderr so supervisor stdout remains pure JSON IPC.
const writeLog = (...args: unknown[]): void => console.error(...args);
console.log = writeLog;
console.info = writeLog;
console.warn = writeLog;
console.debug = writeLog;

// Prevent unhandled Promise rejections from crashing the worker isolate.
globalThis.addEventListener("unhandledrejection", (event) => {
  event.preventDefault();
  console.error("[Deno Worker] Unhandled promise rejection:", event.reason);
});

// Hide Deno internals from untrusted page JavaScript.
Reflect.deleteProperty(globalThis, "Deno");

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
