/**
 * Deno Runtime Supervisor (IPC Entry Point)
 *
 * Keeps a single OS process alive while isolating each page navigation inside
 * a dedicated Web Worker (V8 isolate). When launched with `--prewarm`, keeps
 * one warm standby Worker ready in the background so `reset` swaps isolates in
 * sub-millisecond time.
 */

interface ManagedWorker {
  worker: Worker;
  ready: Promise<void>;
  isReady: boolean;
  onResponse: ((response: unknown) => void) | null;
  onCrash: ((message: string) => void) | null;
  terminate(): void;
}

const WORKER_URL = new URL("./worker.ts", import.meta.url).href;

function spawnWorker(): ManagedWorker {
  const worker = new Worker(WORKER_URL, { type: "module" });

  let resolveReady!: () => void;
  let rejectReady!: (reason?: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // Prevent unhandled rejection if a standby worker is terminated before ready.
  ready.catch(() => {});

  const managed: ManagedWorker = {
    worker,
    ready,
    isReady: false,
    onResponse: null,
    onCrash: null,
    terminate() {
      this.onResponse = null;
      this.onCrash = null;
      try {
        worker.terminate();
      } catch {
        // Ignore termination errors if already closed.
      }
    },
  };

  worker.onmessage = (event: MessageEvent) => {
    const msg = event.data as { kind?: string; response?: unknown };
    if (msg?.kind === "ready") {
      managed.isReady = true;
      resolveReady();
      return;
    }
    if (msg?.kind === "response" && managed.onResponse) {
      const cb = managed.onResponse;
      managed.onResponse = null;
      cb(msg.response);
    }
  };

  worker.onerror = (event: ErrorEvent) => {
    event.preventDefault();
    const message = event.message || "Deno worker crashed unexpectedly";
    console.error("[Deno Supervisor] Worker error:", message);
    if (!managed.isReady) {
      rejectReady(new Error(message));
    }
    if (managed.onCrash) {
      const cb = managed.onCrash;
      managed.onCrash = null;
      cb(message);
    }
  };

  return managed;
}

function dispatchToWorker(managed: ManagedWorker, request: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    managed.onResponse = (response) => {
      managed.onCrash = null;
      resolve(response);
    };
    managed.onCrash = (message) => {
      managed.onResponse = null;
      reject(new Error(message));
    };
    managed.worker.postMessage(request);
  });
}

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
  const prewarm = Deno.args.includes("--prewarm");
  const stdinReadable = Deno.stdin.readable;
  const stdout = Deno.stdout;

  console.error(`[Deno Supervisor] Starting (prewarm=${prewarm})...`);

  let activeWorker = spawnWorker();
  await activeWorker.ready;

  // Defer warming the standby worker until after the first `initDOM` finishes
  // so cold-start page loads do not contend for CPU with background prewarming.
  let standbyWorker: ManagedWorker | null = null;

  const encoder = new TextEncoder();

  try {
    for await (const line of readLines(stdinReadable)) {
      if (!line.trim()) {
        continue;
      }

      let requestId: number | null = null;
      try {
        const request = JSON.parse(line) as { type?: string; id?: number };
        requestId = request.id ?? null;

        if (request.type === "reset") {
          activeWorker.terminate();
          if (standbyWorker !== null) {
            activeWorker = standbyWorker;
            standbyWorker = null;
          } else {
            activeWorker = spawnWorker();
          }
          await activeWorker.ready;
          if (prewarm) {
            standbyWorker = spawnWorker();
          }
          const response = { type: "result", value: null, id: requestId };
          await writeAll(stdout, encoder.encode(JSON.stringify(response) + "\n"));
          continue;
        }

        const response = await dispatchToWorker(activeWorker, request);
        await writeAll(stdout, encoder.encode(JSON.stringify(response) + "\n"));

        if (prewarm && standbyWorker === null && request.type === "initDOM") {
          standbyWorker = spawnWorker();
        }
      } catch (error) {
        console.error("[Deno Supervisor] Failed to process request:", error);
        const errorResponse = {
          type: "error",
          message: error instanceof Error ? error.message : String(error),
          id: requestId,
        };
        await writeAll(stdout, encoder.encode(JSON.stringify(errorResponse) + "\n"));
      }
    }
  } finally {
    activeWorker.terminate();
    if (standbyWorker !== null) {
      standbyWorker.terminate();
    }
  }
}

main();
