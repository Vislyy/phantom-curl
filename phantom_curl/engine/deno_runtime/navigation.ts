/**
 * Navigation, History, Cookie, and Document Lifecycle Bridges
 *
 * Groups the page-level browser APIs that interact with `location`, `history`,
 * `document.cookie`, `document.readyState`, and form control defaults.
 * All internal state stays private inside this module (not on `globalThis`).
 */

interface MutableLocation {
  href: string;
  origin: string;
  protocol: string;
  host: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  hash: string;
  assign?: (value: unknown) => void;
  replace?: (value: unknown) => void;
}

interface EventCapableTarget {
  dispatchEvent(event: Event): boolean;
  querySelectorAll?(selector: string): Iterable<FormControlElement>;
}

interface FormControlElement {
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  checked?: boolean;
}

interface WindowLike extends EventCapableTarget {
  Event: new (type: string, init?: EventInit) => Event;
  history?: unknown;
}

interface HistoryEntry {
  state: unknown;
  url: string;
}

export interface PendingNavigation {
  url: string;
  method: "GET" | "POST";
  body?: string;
  contentType?: string;
}

// --- Navigation state ---
let pendingNavigations: PendingNavigation[] = [];
let setLocationForHistoryFn: ((value: unknown) => string) | null = null;

// --- Cookie state ---
let documentCookieValue = "";
let pendingCookieWrites: string[] = [];

// --- Document lifecycle state ---
let documentReadyState: "loading" | "interactive" | "complete" = "loading";

function getGlobal(): Record<string, unknown> {
  return globalThis as Record<string, unknown>;
}

export function installNavigationBridge(): void {
  pendingNavigations = [];
  const g = getGlobal();
  const locationObject = g.location as MutableLocation;
  let currentHref = locationObject.href;

  let currentHash = locationObject.hash;

  setLocationForHistoryFn = function (value: unknown): string {
    const nextLocation = new URL(String(value), currentHref);
    if (nextLocation.origin !== locationObject.origin) {
      throw new Error("PhantomCurl history only permits same-origin URLs");
    }

    currentHref = nextLocation.href;
    currentHash = nextLocation.hash;
    locationObject.origin = nextLocation.origin;
    locationObject.protocol = nextLocation.protocol;
    locationObject.host = nextLocation.host;
    locationObject.hostname = nextLocation.hostname;
    locationObject.port = nextLocation.port;
    locationObject.pathname = nextLocation.pathname;
    locationObject.search = nextLocation.search;
    return currentHref;
  };

  Object.defineProperty(locationObject, "hash", {
    configurable: true,
    enumerable: true,
    get(): string {
      return currentHash;
    },
    set(value: unknown): void {
      const raw = String(value ?? "");
      const normalized = raw === "" ? "" : (raw.startsWith("#") ? raw : `#${raw}`);
      if (normalized === currentHash) {
        return;
      }
      const oldURL = currentHref;
      const nextUrl = new URL(currentHref);
      nextUrl.hash = normalized;
      currentHash = nextUrl.hash;
      currentHref = nextUrl.href;
      const win = g.window as (WindowLike & {
        HashChangeEvent?: new (type: string, init?: { oldURL?: string; newURL?: string }) => Event;
      }) | undefined;
      if (win?.dispatchEvent) {
        const HashCtor = win.HashChangeEvent ?? (g.HashChangeEvent as typeof win.HashChangeEvent);
        const event = typeof HashCtor === "function"
          ? new HashCtor("hashchange", { oldURL, newURL: currentHref })
          : Object.assign(new win.Event("hashchange"), { oldURL, newURL: currentHref });
        win.dispatchEvent(event);
      }
    },
  });

  Object.defineProperty(locationObject, "href", {
    configurable: true,
    enumerable: true,
    get(): string {
      return currentHref;
    },
    set(value: unknown): void {
      currentHref = String(value);
      pendingNavigations.push({ url: currentHref, method: "GET" });
    },
  });

  locationObject.assign = function (value: unknown): void {
    locationObject.href = String(value);
  };

  locationObject.replace = function (value: unknown): void {
    locationObject.href = String(value);
  };

  (locationObject as unknown as Record<string, unknown>).reload = function (): void {
    pendingNavigations.push({ url: currentHref, method: "GET" });
  };
}

export function queueNavigation(entry: PendingNavigation): void {
  pendingNavigations.push(entry);
}

export function takePendingNavigations(): PendingNavigation[] {
  const pending = pendingNavigations;
  pendingNavigations = [];
  return pending;
}

function cloneHistoryState(state: unknown): unknown {
  if (state === undefined) {
    return null;
  }

  const serialized = JSON.stringify(state);
  if (serialized === undefined) {
    throw new TypeError("PhantomCurl history state must be JSON-serializable");
  }
  return JSON.parse(serialized);
}

export function installHistoryBridge(): void {
  const g = getGlobal();
  const locationObject = g.location as MutableLocation;
  const win = g.window as WindowLike;

  const updateLocation = (value: unknown): string => {
    if (!setLocationForHistoryFn) {
      throw new Error("Navigation bridge must be installed before history");
    }
    return setLocationForHistoryFn(value);
  };

  const historyEntries: HistoryEntry[] = [{
    state: null,
    url: locationObject.href,
  }];
  let historyIndex = 0;

  const historyObject: Record<string, unknown> = {
    scrollRestoration: "auto",
    pushState(state: unknown, _unused?: unknown, url?: unknown): void {
      const nextState = cloneHistoryState(state);
      const nextUrl = arguments.length < 3 || url === undefined
        ? locationObject.href
        : updateLocation(url);

      historyEntries.splice(historyIndex + 1);
      historyEntries.push({ state: nextState, url: nextUrl });
      historyIndex = historyEntries.length - 1;
    },

    replaceState(state: unknown, _unused?: unknown, url?: unknown): void {
      const nextState = cloneHistoryState(state);
      const nextUrl = arguments.length < 3 || url === undefined
        ? locationObject.href
        : updateLocation(url);

      historyEntries[historyIndex] = { state: nextState, url: nextUrl };
    },

    go(delta?: unknown): void {
      const numericDelta = delta === undefined ? 0 : Number(delta);
      if (!Number.isFinite(numericDelta)) {
        return;
      }

      const nextIndex = historyIndex + Math.trunc(numericDelta);
      if (nextIndex < 0 || nextIndex >= historyEntries.length || nextIndex === historyIndex) {
        return;
      }

      historyIndex = nextIndex;
      const entry = historyEntries[historyIndex];
      updateLocation(entry.url);

      const PopStateCtor = (g.PopStateEvent as (new (type: string, init?: { state?: unknown }) => Event) | undefined);
      const stateCopy = cloneHistoryState(entry.state);
      const event = typeof PopStateCtor === "function"
        ? new PopStateCtor("popstate", { state: stateCopy })
        : Object.assign(new win.Event("popstate"), { state: stateCopy });
      win.dispatchEvent(event);
    },

    back(): void {
      (this as { go(delta: number): void }).go(-1);
    },

    forward(): void {
      (this as { go(delta: number): void }).go(1);
    },
  };

  Object.defineProperty(historyObject, "length", {
    enumerable: true,
    get(): number {
      return historyEntries.length;
    },
  });

  Object.defineProperty(historyObject, "state", {
    enumerable: true,
    get(): unknown {
      return cloneHistoryState(historyEntries[historyIndex].state);
    },
  });

  g.history = historyObject;
  win.history = historyObject;
}

export function initializeFormControlDefaults(): void {
  const g = getGlobal();
  const doc = g.document as EventCapableTarget | undefined;
  if (!doc?.querySelectorAll) {
    return;
  }

  for (const control of doc.querySelectorAll("input")) {
    const type = String(control.getAttribute("type") || "").toLowerCase();
    if ((type === "checkbox" || type === "radio") && control.hasAttribute("checked")) {
      control.checked = true;
    }
  }
}

export function installDocumentLifecycle(): void {
  const g = getGlobal();
  const doc = g.document as EventCapableTarget;
  documentReadyState = "loading";

  Object.defineProperty(doc, "readyState", {
    configurable: true,
    enumerable: true,
    get(): string {
      return documentReadyState;
    },
  });
}

function safeDispatchLifecycleEvent(target: EventCapableTarget | undefined, event: Event): void {
  if (!target?.dispatchEvent) {
    return;
  }
  try {
    target.dispatchEvent(event);
  } catch (error) {
    console.error(`Lifecycle event "${event.type}" listener failed:`, error);
  }
}

export function fireDomContentLoaded(): void {
  const g = getGlobal();
  const doc = g.document as EventCapableTarget;
  const win = g.window as WindowLike;
  documentReadyState = "interactive";
  safeDispatchLifecycleEvent(doc, new win.Event("readystatechange"));
  safeDispatchLifecycleEvent(doc, new win.Event("DOMContentLoaded"));
}

export function fireWindowLoad(): void {
  const g = getGlobal();
  const doc = g.document as EventCapableTarget | undefined;
  const win = g.window as WindowLike;
  documentReadyState = "complete";
  safeDispatchLifecycleEvent(doc, new win.Event("readystatechange"));
  safeDispatchLifecycleEvent(win, new win.Event("load"));
  const PageTransitionCtor = g.PageTransitionEvent as
    | (new (type: string, init?: { persisted?: boolean }) => Event)
    | undefined;
  const pageshow = typeof PageTransitionCtor === "function"
    ? new PageTransitionCtor("pageshow", { persisted: false })
    : new win.Event("pageshow");
  safeDispatchLifecycleEvent(win, pageshow);
}

export function installCookieBridge(initialCookieString: string): void {
  const g = getGlobal();
  const doc = g.document as Record<string, unknown>;
  documentCookieValue = initialCookieString;
  pendingCookieWrites = [];

  Object.defineProperty(doc, "cookie", {
    configurable: true,
    get(): string {
      return documentCookieValue;
    },
    set(cookie: unknown): void {
      if (typeof cookie !== "string") {
        return;
      }

      const pair = cookie.split(";", 1)[0];
      const separator = pair.indexOf("=");
      if (separator <= 0) {
        return;
      }

      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1);
      const values: Record<string, string> = Object.create(null);
      if (documentCookieValue) {
        for (const item of documentCookieValue.split("; ")) {
          const itemSeparator = item.indexOf("=");
          values[item.slice(0, itemSeparator)] = item.slice(itemSeparator + 1);
        }
      }
      values[name] = value;
      documentCookieValue = Object.keys(values)
        .map((key) => `${key}=${values[key]}`)
        .join("; ");
      pendingCookieWrites.push(cookie);
    },
  });
}

export function takeCookieWrites(): string[] {
  const pending = pendingCookieWrites;
  pendingCookieWrites = [];
  return pending;
}

export function replaceDocumentCookie(value: string): void {
  documentCookieValue = value;
}
