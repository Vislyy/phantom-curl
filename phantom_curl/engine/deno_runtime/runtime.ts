/**
 * Deno Runtime IPC Handler
 * 
 * This module handles inter-process communication (IPC) between the Deno runtime and Python.
 * It defines the request and response types, and provides functions to handle incoming requests and send appropriate responses.
 */

import { handleRequest } from "./ipc.ts";
// @ts-ignore - Deno runtime resolves this JSR module at execution time.
import { TextLineStream } from "jsr:@std/streams/text-line-stream";

async function main() {
    console.error("[Deno Runtime] Starting...");

    // @ts-ignore - Deno global is provided by the Deno runtime.
    const lineStream = Deno.stdin.readable
        .pipeThrough(new TextDecoderStream())
        .pipeThrough(new TextLineStream());

    for await (const line of lineStream) {
        try {
            const request = JSON.parse(line);
            const response = await handleRequest(request);

            const encoder = new TextEncoder();
            const responseText = JSON.stringify(response) + "\n";
            // @ts-ignore - Deno global is provided by the Deno runtime.
            await Deno.stdout.write(encoder.encode(responseText));
        } catch (error) {
            console.error("[Deno Runtime] Failed to process request:", error);
            const errorResponse = {
                type: "error",
                message: error instanceof Error ? error.message : String(error),
                id: null,
            };
            const encoder = new TextEncoder();
            const errorText = JSON.stringify(errorResponse) + "\n";
            // @ts-ignore - Deno global is provided by the Deno runtime.
            await Deno.stdout.write(encoder.encode(errorText));
        }
    }
}

main();