/**
 * Deno Runtime IPC Entry Point
 *
 * Reads newline-delimited JSON requests from stdin, dispatches them to
 * `handleRequest`, and writes newline-delimited JSON responses to stdout.
 */

// @ts-ignore
import { TextLineStream } from "@std/streams/text-line-stream";
import { handleRequest } from "./ipc.ts";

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
  const lineStream = stdinReadable
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new TextLineStream());

  for await (const line of lineStream) {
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
