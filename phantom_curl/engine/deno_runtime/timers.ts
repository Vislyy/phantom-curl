/**
 * Timer Bridge for PhantomCurl Deno Runtime
 *
 * Replaces Deno's real-clock timers with deterministic, Python-driven queues
 * so `Page.run_event_loop()` controls when due timers execute.
 */

interface TimerEntry {
  callback: (...args: unknown[]) => void;
  args: unknown[];
  delay: number;
  due: number;
  repeat: boolean;
}

let timers: Record<number, TimerEntry> = Object.create(null);
let nextTimerId = 0;

function scheduleTimer(
  callback: unknown,
  delay: unknown,
  args: unknown[],
  repeat: boolean,
): number {
  if (typeof callback !== "function") {
    throw new TypeError("PhantomCurl timers require a function callback");
  }

  const numericDelay = Number(delay);
  const normalizedDelay = Number.isFinite(numericDelay) ? Math.max(0, numericDelay) : 0;
  const id = ++nextTimerId;

  timers[id] = {
    callback: callback as (...cbArgs: unknown[]) => void,
    args,
    delay: repeat ? Math.max(1, normalizedDelay) : normalizedDelay,
    due: Date.now() + normalizedDelay,
    repeat,
  };
  return id;
}

export function installTimerBridge(): void {
  timers = Object.create(null);
  nextTimerId = 0;

  const g = globalThis as Record<string, unknown>;

  g.setTimeout = function (callback: unknown, delay?: unknown, ...args: unknown[]): number {
    return scheduleTimer(callback, delay, args, false);
  };

  g.setInterval = function (callback: unknown, delay?: unknown, ...args: unknown[]): number {
    return scheduleTimer(callback, delay, args, true);
  };

  g.clearTimeout = function (id: unknown): void {
    delete timers[Number(id)];
  };

  g.clearInterval = g.clearTimeout;

  g.requestAnimationFrame = function (callback: unknown): number {
    if (typeof callback !== "function") {
      throw new TypeError("requestAnimationFrame requires a function callback");
    }
    const cb = callback as (timestamp: number) => void;
    return scheduleTimer(
      () => cb(typeof performance !== "undefined" ? performance.now() : Date.now()),
      16,
      [],
      false,
    );
  };

  g.cancelAnimationFrame = function (id: unknown): void {
    delete timers[Number(id)];
  };

  g.queueMicrotask = function (callback: unknown): void {
    if (typeof callback !== "function") {
      throw new TypeError("queueMicrotask requires a function callback");
    }
    Promise.resolve().then(callback as () => void);
  };
}

export function takeDueTimers(): number[] {
  const now = Date.now();
  return Object.keys(timers)
    .map(Number)
    .filter((id) => timers[id].due <= now);
}

export function runTimer(id: number): void {
  const timer = timers[id];
  if (!timer) {
    return;
  }

  if (timer.repeat) {
    timer.due = Date.now() + timer.delay;
  } else {
    delete timers[id];
  }

  timer.callback.apply(undefined, timer.args);
}

export function nextTimerDelay(): number | null {
  const entries = Object.values(timers);
  if (entries.length === 0) {
    return null;
  }
  const earliestDue = Math.min(...entries.map((entry) => entry.due));
  return Math.max(0, earliestDue - Date.now());
}
