/**
 * Deno Runtime IPC Entry Point
 *
 * Reads newline-delimited JSON requests from stdin, dispatches them to
 * `handleRequest`, and writes newline-delimited JSON responses to stdout.
 */

import { handleRequest } from "./ipc.ts";

async function* readLines(readable: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = readable.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
        buffer = buffer.slice(newlineIndex + 1);
        yield line;
        newlineIndex = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      yield buffer.replace(/\r$/, "");
    }
  } finally {
    reader.releaseLock();
  }
}

async function writeAll(
  writer: { write(p: Uint8Array): Promise<number> },
  data: Uint8Array,
): Promise<void> {
  let written = 0;
  while (written < data.length) {
    written += await writer.write(data.subarray(written));
  }
}

async function main(): Promise<void> {
  // Capture IPC streams before locking down the Deno global so page scripts
  // evaluated in global scope cannot touch Deno APIs.
  // @ts-ignore
  const stdinReadable = Deno.stdin.readable;
  // @ts-ignore
  const stdout = Deno.stdout;

  // Redirect console output to stderr so stdout stays strictly JSON IPC.
  const writeLog = (...args: unknown[]): void => console.error(...args);
  console.log = writeLog;
  console.info = writeLog;
  console.warn = writeLog;
  console.debug = writeLog;

  // Prevent unhandled Promise rejections inside page scripts from crashing
  // the Deno subprocess.
  globalThis.addEventListener("unhandledrejection", (event) => {
    event.preventDefault();
    console.error("[Deno Runtime] Unhandled promise rejection:", event.reason);
  });

  // Hide Deno runtime internals from untrusted page JavaScript.
  Reflect.deleteProperty(globalThis, "Deno");

  console.error("[Deno Runtime] Starting...");

  const encoder = new TextEncoder();

  for await (const line of readLines(stdinReadable)) {
    if (!line.trim()) {
      continue;
    }

    try {
      const request = JSON.parse(line);
      const response = await handleRequest(request);
      const responseBytes = encoder.encode(JSON.stringify(response) + "\n");
      await writeAll(stdout, responseBytes);
    } catch (error) {
      console.error("[Deno Runtime] Failed to process request:", error);
      const errorResponse = {
        type: "error",
        message: error instanceof Error ? error.message : String(error),
        id: null,
      };
      const errorBytes = encoder.encode(JSON.stringify(errorResponse) + "\n");
      await writeAll(stdout, errorBytes);
    }
  }
}

main();
