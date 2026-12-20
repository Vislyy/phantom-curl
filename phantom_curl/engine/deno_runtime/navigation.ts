/**
 * Navigation, History, Cookie, and Document Lifecycle Bridges
 *
 * Groups the page-level browser APIs that interact with `location`, `history`,
 * `document.cookie`, `document.readyState`, and form control defaults.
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

// --- Navigation state ---
let pendingNavigations: string[] = [];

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

  g.__phantom_set_location_for_history = function (value: unknown): string {
    const nextLocation = new URL(String(value), currentHref);
    if (nextLocation.origin !== locationObject.origin) {
      throw new Error("PhantomCurl history only permits same-origin URLs");
    }

    currentHref = nextLocation.href;
    locationObject.origin = nextLocation.origin;
    locationObject.protocol = nextLocation.protocol;
    locationObject.host = nextLocation.host;
    locationObject.hostname = nextLocation.hostname;
    locationObject.port = nextLocation.port;
    locationObject.pathname = nextLocation.pathname;
    locationObject.search = nextLocation.search;
    locationObject.hash = nextLocation.hash;
    return currentHref;
  };

  Object.defineProperty(locationObject, "href", {
    configurable: true,
    enumerable: true,
    get(): string {
      return currentHref;
    },
    set(value: unknown): void {
      currentHref = String(value);
      pendingNavigations.push(currentHref);
    },
  });

  locationObject.assign = function (value: unknown): void {
    locationObject.href = String(value);
  };

  locationObject.replace = function (value: unknown): void {
    locationObject.href = String(value);
  };
}

export function takePendingNavigations(): string {
  const pending = pendingNavigations;
  pendingNavigations = [];
  return JSON.stringify(pending);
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
  const setLocationForHistory = g.__phantom_set_location_for_history as (value: unknown) => string;

  const historyEntries: HistoryEntry[] = [{
    state: null,
    url: locationObject.href,
  }];
  let historyIndex = 0;

  const historyObject: Record<string, unknown> = {
    pushState(state: unknown, _unused?: unknown, url?: unknown): void {
      const nextState = cloneHistoryState(state);
      const nextUrl = arguments.length < 3 || url === undefined
        ? locationObject.href
        : setLocationForHistory(url);

      historyEntries.splice(historyIndex + 1);
      historyEntries.push({ state: nextState, url: nextUrl });
      historyIndex = historyEntries.length - 1;
    },

    replaceState(state: unknown, _unused?: unknown, url?: unknown): void {
      const nextState = cloneHistoryState(state);
      const nextUrl = arguments.length < 3 || url === undefined
        ? locationObject.href
        : setLocationForHistory(url);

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
      setLocationForHistory(entry.url);

      const event = new win.Event("popstate") as Event & { state?: unknown };
      event.state = cloneHistoryState(entry.state);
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

export function fireDomContentLoaded(): void {
  const g = getGlobal();
  const doc = g.document as EventCapableTarget;
  const win = g.window as WindowLike;
  documentReadyState = "interactive";
  doc.dispatchEvent(new win.Event("DOMContentLoaded"));
}

export function fireWindowLoad(): void {
  const g = getGlobal();
  const win = g.window as WindowLike;
  documentReadyState = "complete";
  win.dispatchEvent(new win.Event("load"));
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

export function takeCookieWrites(): string {
  const pending = pendingCookieWrites;
  pendingCookieWrites = [];
  return JSON.stringify(pending);
}

export function replaceDocumentCookie(value: string): void {
  documentCookieValue = value;
}

/**
 * Register navigation, history, cookie, lifecycle, and form hooks on `globalThis`.
 */
export function registerNavigationBridge(): void {
  const g = getGlobal();
  g.__phantom_install_navigation = installNavigationBridge;
  g.__phantom_take_navigations = takePendingNavigations;
  g.__phantom_install_history = installHistoryBridge;
  g.__phantom_init_form_controls = initializeFormControlDefaults;
  g.__phantom_install_lifecycle = installDocumentLifecycle;
  g.__phantom_fire_dom_content_loaded = fireDomContentLoaded;
  g.__phantom_fire_window_load = fireWindowLoad;
  g.__phantom_install_cookie_bridge = installCookieBridge;
  g.__phantom_take_cookie_writes = takeCookieWrites;
  g.__phantom_replace_document_cookie = replaceDocumentCookie;
}
