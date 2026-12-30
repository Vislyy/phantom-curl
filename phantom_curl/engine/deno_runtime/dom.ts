/**
 * DOM & Browser Environment Bridge for PhantomCurl Deno Runtime
 *
 * Handles Linkedom HTML parsing, baseline browser globals (`navigator`,
 * `screen`, `Image`, `document.write`), script discovery, and private CSS
 * selector handle registration (not exposed on `globalThis`).
 */

// @ts-ignore
import { parseHTML } from "linkedom";
import { installBrowserApis, installDomGlobals, resetScrollPosition } from "./browser_apis.ts";
import { evalClassicScript } from "./script_scope.ts";

interface ScriptNode {
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  textContent: string | null;
  insertAdjacentHTML(position: string, text: string): void;
}

export interface PhantomDocument {
  URL?: string;
  referrer: string;
  location?: unknown;
  currentScript?: unknown;
  doctype?: { toString(): string } | null;
  documentElement?: { outerHTML: string } | null;
  body?: {
    insertAdjacentHTML(position: string, text: string): void;
  } | null;
  createElement(tagName: string): {
    setAttribute(name: string, value: string): void;
  };
  querySelector(selector: string): unknown;
  querySelectorAll(selector: string): Iterable<unknown>;
  write?: (...args: unknown[]) => void;
  writeln?: (...args: unknown[]) => void;
}

interface PhantomScreen {
  width: number;
  height: number;
  availWidth: number;
  availHeight: number;
  colorDepth: number;
  pixelDepth: number;
}

interface PhantomGlobal {
  document?: PhantomDocument;
  window?: Record<string, unknown>;
  location?: unknown;
  self?: unknown;
  navigator: Navigator;
  localStorage?: Storage;
  sessionStorage?: Storage;
  screen?: PhantomScreen;
  innerWidth?: number;
  innerHeight?: number;
  outerWidth?: number;
  outerHeight?: number;
  devicePixelRatio?: number;
  Image?: new (width?: number, height?: number) => unknown;
}

export interface ScriptEntry {
  script_type: "external" | "inline";
  code_type: string;
  src?: string;
  content?: string;
  defer?: boolean;
  node_id: string;
}

const phantomGlobal = globalThis as unknown as PhantomGlobal;

// Private module-scoped DOM registries (invisible to untrusted page scripts).
let elementRegistry: Record<string, unknown> = Object.create(null);
let idCounter = 0;
let scriptsWeakMap = new WeakMap<object, string>();
let executedInlineScripts = new WeakSet<object>();
let currentScriptNode: ScriptNode | null = null;
let currentScriptIsClassic = false;

// Capture native worker EventTarget methods once so `unhandledrejection` stays
// wired to Deno's WorkerGlobalScope while window/DOM events target `window`.
const nativeGlobalAddEventListener = globalThis.addEventListener.bind(globalThis);
const nativeGlobalRemoveEventListener = globalThis.removeEventListener.bind(globalThis);
const nativeGlobalDispatchEvent = globalThis.dispatchEvent.bind(globalThis);

const CLASSIC_SCRIPT_MIME_TYPES = new Set([
  "",
  "text/javascript",
  "application/javascript",
  "text/ecmascript",
  "application/ecmascript",
  "application/x-javascript",
  "text/x-javascript",
  "text/javascript1.0",
  "text/javascript1.1",
  "text/javascript1.2",
  "text/javascript1.3",
  "text/javascript1.4",
  "text/javascript1.5",
  "text/jscript",
  "text/livescript",
]);

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const WINDOW_SELF_ALIASES = new Set<PropertyKey>([
  "window",
  "self",
  "top",
  "parent",
  "frames",
]);

const WINDOW_PROTECTED_SET_KEYS = new Set<PropertyKey>([
  "window",
  "self",
  "top",
  "parent",
  "frames",
  "document",
  "globalThis",
]);

const WINDOW_GLOBAL_OVERRIDES = new Set<PropertyKey>([
  "location",
  "history",
  "navigator",
  "localStorage",
  "sessionStorage",
  "screen",
  "visualViewport",
  "innerWidth",
  "innerHeight",
  "outerWidth",
  "outerHeight",
  "devicePixelRatio",
  "Image",
  "fetch",
  "XMLHttpRequest",
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "clearInterval",
  "queueMicrotask",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "requestIdleCallback",
  "cancelIdleCallback",
  "matchMedia",
  "getComputedStyle",
  "IntersectionObserver",
  "ResizeObserver",
  "PerformanceObserver",
  "BroadcastChannel",
  "CSSStyleSheet",
  "DOMRect",
  "DOMRectReadOnly",
  "DOMPoint",
  "DOMPointReadOnly",
  "DOMQuad",
  "DOMMatrix",
  "DOMMatrixReadOnly",
  "Path2D",
  "MediaQueryList",
  "XPathEvaluator",
  "XPathResult",
  "indexedDB",
  "IDBFactory",
  "IDBDatabase",
  "IDBTransaction",
  "IDBObjectStore",
  "IDBIndex",
  "IDBRequest",
  "IDBOpenDBRequest",
  "IDBKeyRange",
  "IDBCursor",
  "IDBCursorWithValue",
  "IDBVersionChangeEvent",
  "caches",
  "CacheStorage",
  "Cache",
  "cookieStore",
  "speechSynthesis",
  "chrome",
  "Request",
  "screenX",
  "screenY",
  "screenLeft",
  "screenTop",
  "EventTarget",
  "Event",
  "CustomEvent",
  "UIEvent",
  "MouseEvent",
  "PointerEvent",
  "KeyboardEvent",
  "FocusEvent",
  "InputEvent",
  "HashChangeEvent",
  "PopStateEvent",
  "PageTransitionEvent",
  "StorageEvent",
  "MessageEvent",
  "ErrorEvent",
  "PromiseRejectionEvent",
  "SubmitEvent",
  "WheelEvent",
  "AnimationEvent",
  "TransitionEvent",
  "ClipboardEvent",
  "DragEvent",
  "TouchEvent",
  "customElements",
  "MediaStream",
  "Audio",
  "HTMLDialogElement",
  "XMLSerializer",
  "CSS",
  "NodeFilter",
  "performance",
  "crypto",
  "console",
  "postMessage",
  "reportError",
  "scrollTo",
  "scroll",
  "scrollBy",
  "scrollX",
  "scrollY",
  "pageXOffset",
  "pageYOffset",
  "getSelection",
  "alert",
  "confirm",
  "prompt",
]);

function defineNavigatorProperty(name: string, value: unknown): void {
  Object.defineProperty(phantomGlobal.navigator, name, {
    value,
    configurable: true,
    enumerable: true,
    writable: true,
  });
}

export function installBrowserEnvironment(): void {
  if (phantomGlobal.navigator) {
    defineNavigatorProperty("userAgent", DEFAULT_USER_AGENT);
    defineNavigatorProperty("appName", "Netscape");
    defineNavigatorProperty("appVersion", "5.0 (Windows)");
    defineNavigatorProperty("platform", "Win32");
    defineNavigatorProperty("language", "en-US");
    defineNavigatorProperty("languages", ["en-US", "en"]);
    defineNavigatorProperty("cookieEnabled", true);
    defineNavigatorProperty("onLine", true);
    defineNavigatorProperty("webdriver", false);
    defineNavigatorProperty("hardwareConcurrency", 4);
    defineNavigatorProperty("maxTouchPoints", 0);
  }

  if (phantomGlobal.screen === undefined) {
    phantomGlobal.screen = {
      width: 1920,
      height: 1080,
      availWidth: 1920,
      availHeight: 1040,
      colorDepth: 24,
      pixelDepth: 24,
    };
  }

  if (phantomGlobal.innerWidth === undefined) {
    phantomGlobal.innerWidth = 1920;
    phantomGlobal.innerHeight = 1080;
    phantomGlobal.outerWidth = 1920;
    phantomGlobal.outerHeight = 1040;
    phantomGlobal.devicePixelRatio = 1;
  }

  installBrowserApis();
}

export function configureNavigatorLanguages(languages: string[]): void {
  if (!phantomGlobal.navigator || languages.length === 0) {
    return;
  }
  defineNavigatorProperty("language", languages[0]);
  defineNavigatorProperty("languages", [...languages]);
}

function installDocumentWrite(doc: PhantomDocument): void {
  const writeImpl = (args: unknown[], addNewline: boolean): void => {
    const markup = args.map((arg) => String(arg)).join("") + (addNewline ? "\n" : "");
    if (currentScriptNode) {
      currentScriptNode.insertAdjacentHTML("afterend", markup);
      return;
    }
    doc.body?.insertAdjacentHTML("beforeend", markup);
  };

  doc.write = (...args: unknown[]): void => writeImpl(args, false);
  doc.writeln = (...args: unknown[]): void => writeImpl(args, true);
}

export function getElementByHandle(handleId: string): unknown {
  return Object.prototype.hasOwnProperty.call(elementRegistry, handleId)
    ? elementRegistry[handleId]
    : null;
}

export function setCurrentScript(nodeId: string | null, isClassic: boolean): void {
  const doc = phantomGlobal.document;
  if (nodeId === null) {
    currentScriptNode = null;
    currentScriptIsClassic = false;
    if (doc) {
      doc.currentScript = null;
    }
    return;
  }

  const node = getElementByHandle(nodeId) as ScriptNode | null;
  currentScriptNode = node;
  currentScriptIsClassic = isClassic;
  if (doc) {
    doc.currentScript = isClassic ? node : null;
  }
}

export function isExecutingClassicScript(): boolean {
  return currentScriptIsClassic;
}

interface DynamicScriptCandidate {
  nodeType?: number;
  tagName?: string;
  isConnected?: boolean;
  textContent?: string | null;
  hasAttribute?(name: string): boolean;
  getAttribute?(name: string): string | null;
  querySelectorAll?(selector: string): Iterable<unknown>;
  parentNode?: unknown;
}

function isNodeConnectedToDocument(node: unknown, doc: PhantomDocument): boolean {
  if (!node || typeof node !== "object") {
    return false;
  }
  const candidate = node as DynamicScriptCandidate;
  if (candidate.isConnected === true) {
    return true;
  }
  let cur: unknown = node;
  let hops = 0;
  while (cur && typeof cur === "object" && hops < 512) {
    // Never access `doc.body` here: Linkedom's `document.body` getter lazily
    // mutates the DOM via `head.after(body)` when no <body> exists, causing
    // infinite recursion inside patched DOM insertion hooks.
    if (cur === doc || cur === doc.documentElement) {
      return true;
    }
    cur = (cur as DynamicScriptCandidate).parentNode;
    hops++;
  }
  return false;
}

function runInlineClassicScriptNode(node: unknown, doc: PhantomDocument): void {
  if (!node || typeof node !== "object") {
    return;
  }
  const candidate = node as DynamicScriptCandidate;
  if (String(candidate.tagName ?? "").toUpperCase() !== "SCRIPT") {
    return;
  }
  if (executedInlineScripts.has(node)) {
    return;
  }
  if (typeof candidate.hasAttribute === "function" && candidate.hasAttribute("src")) {
    const rawSrc = (candidate.getAttribute?.("src") ?? "").trim();
    if (rawSrc) {
      return;
    }
  }
  const codeType = String(candidate.getAttribute?.("type") ?? "").trim().toLowerCase();
  if (!CLASSIC_SCRIPT_MIME_TYPES.has(codeType)) {
    return;
  }
  const code = candidate.textContent ?? "";
  if (!code.trim()) {
    return;
  }

  executedInlineScripts.add(node);
  const prevNode = currentScriptNode;
  const prevClassic = currentScriptIsClassic;
  const prevDocCurrentScript = doc.currentScript;
  currentScriptNode = node as ScriptNode;
  currentScriptIsClassic = true;
  doc.currentScript = node;

  try {
    evalClassicScript(code);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.error("Dynamic inline script error:", err);
    try {
      const g = globalThis as Record<string, unknown>;
      const win = g.window as { dispatchEvent?: (e: Event) => boolean } | undefined;
      const ErrorEventCtor = g.ErrorEvent as
        | (new (type: string, init?: { message?: string; error?: unknown }) => Event)
        | undefined;
      if (win?.dispatchEvent && typeof ErrorEventCtor === "function") {
        win.dispatchEvent(new ErrorEventCtor("error", { message: err.message, error: err }));
      }
    } catch {
      // Ignore secondary error-event failures.
    }
  } finally {
    currentScriptNode = prevNode;
    currentScriptIsClassic = prevClassic;
    doc.currentScript = prevDocCurrentScript;
  }
}

function maybeExecuteInsertedInlineScripts(inserted: unknown, parent: unknown, doc: PhantomDocument): void {
  if (!inserted || typeof inserted !== "object") {
    return;
  }
  const candidate = inserted as DynamicScriptCandidate;
  const nodeType = candidate.nodeType;
  if (nodeType !== 1 && nodeType !== 11) {
    return;
  }
  if (!isNodeConnectedToDocument(parent, doc)) {
    return;
  }
  if (nodeType === 1 && String(candidate.tagName ?? "").toUpperCase() === "SCRIPT") {
    runInlineClassicScriptNode(inserted, doc);
    return;
  }
  if (typeof candidate.querySelectorAll === "function") {
    for (const script of candidate.querySelectorAll("script")) {
      runInlineClassicScriptNode(script, doc);
    }
  }
}

function installDynamicInlineScriptHook(rawWindow: Record<string, unknown>, doc: PhantomDocument): void {
  const seenProtos = new Set<object>();
  const ctors = [rawWindow.Node, rawWindow.Element, rawWindow.HTMLElement];
  const singleChildMethods = ["appendChild", "insertBefore", "replaceChild"] as const;
  const multiNodeMethods = ["append", "prepend", "after", "before"] as const;

  for (const ctor of ctors) {
    let proto = (ctor as { prototype?: object } | undefined)?.prototype;
    while (proto && proto !== Object.prototype && !seenProtos.has(proto)) {
      seenProtos.add(proto);
      const record = proto as Record<string, unknown>;

      for (const method of singleChildMethods) {
        if (!Object.prototype.hasOwnProperty.call(proto, method)) {
          continue;
        }
        const orig = record[method];
        if (typeof orig !== "function" || (orig as { __phantomScriptPatched?: boolean }).__phantomScriptPatched) {
          continue;
        }
        const wrapped = function (this: unknown, ...args: unknown[]): unknown {
          const inserted = args[0];
          // For DocumentFragment, children move out of the fragment during insertion,
          // so snapshot any inline script nodes beforehand.
          const fragScripts =
            inserted &&
              typeof inserted === "object" &&
              (inserted as DynamicScriptCandidate).nodeType === 11 &&
              typeof (inserted as DynamicScriptCandidate).querySelectorAll === "function"
              ? Array.from((inserted as DynamicScriptCandidate).querySelectorAll!("script"))
              : null;
          const result = (orig as (...a: unknown[]) => unknown).apply(this, args);
          if (fragScripts) {
            if (isNodeConnectedToDocument(this, doc)) {
              for (const script of fragScripts) {
                runInlineClassicScriptNode(script, doc);
              }
            }
          } else {
            maybeExecuteInsertedInlineScripts(inserted, this, doc);
          }
          return result;
        };
        (wrapped as { __phantomScriptPatched?: boolean }).__phantomScriptPatched = true;
        record[method] = wrapped;
      }

      for (const method of multiNodeMethods) {
        if (!Object.prototype.hasOwnProperty.call(proto, method)) {
          continue;
        }
        const orig = record[method];
        if (typeof orig !== "function" || (orig as { __phantomScriptPatched?: boolean }).__phantomScriptPatched) {
          continue;
        }
        const wrapped = function (this: unknown, ...args: unknown[]): unknown {
          const parentTarget = (method === "after" || method === "before")
            ? (this as DynamicScriptCandidate | null)?.parentNode
            : this;
          const result = (orig as (...a: unknown[]) => unknown).apply(this, args);
          for (const arg of args) {
            maybeExecuteInsertedInlineScripts(arg, parentTarget, doc);
          }
          return result;
        };
        (wrapped as { __phantomScriptPatched?: boolean }).__phantomScriptPatched = true;
        record[method] = wrapped;
      }

      if (
        Object.prototype.hasOwnProperty.call(proto, "insertAdjacentElement") &&
        typeof record.insertAdjacentElement === "function" &&
        !(record.insertAdjacentElement as { __phantomScriptPatched?: boolean }).__phantomScriptPatched
      ) {
        const orig = record.insertAdjacentElement as (position: string, elem: unknown) => unknown;
        const wrapped = function (this: unknown, position: string, elem: unknown): unknown {
          const result = orig.call(this, position, elem);
          const pos = String(position ?? "").toLowerCase();
          const parentTarget = (pos === "beforebegin" || pos === "afterend")
            ? (this as DynamicScriptCandidate | null)?.parentNode
            : this;
          maybeExecuteInsertedInlineScripts(elem, parentTarget, doc);
          return result;
        };
        (wrapped as { __phantomScriptPatched?: boolean }).__phantomScriptPatched = true;
        record.insertAdjacentElement = wrapped;
      }

      proto = Object.getPrototypeOf(proto);
    }
  }
}

export function hasDocument(): boolean {
  return typeof phantomGlobal.document !== "undefined" && phantomGlobal.document !== null;
}

export function serializeDocument(): string {
  const doc = phantomGlobal.document;
  if (!doc?.documentElement) {
    throw new ReferenceError("document is not defined");
  }
  const doctype = doc.doctype ? `${doc.doctype.toString()}\n` : "";
  return `${doctype}${doc.documentElement.outerHTML}`;
}

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function initDOM(html: string, url: string, referrer?: string | null): void {
  let parsed = parseHTML(html, { url });
  const rootTag = String(
    (parsed.document?.documentElement as { tagName?: string } | null | undefined)?.tagName ?? "",
  ).toUpperCase();
  if (rootTag !== "HTML") {
    const trimmed = html.trimStart();
    const wrappedHtml = trimmed.startsWith("<")
      ? `<html><head></head><body>${html}</body></html>`
      : html.length > 0
      ? `<html><head></head><body><pre>${escapeHtmlText(html)}</pre></body></html>`
      : "<html><head></head><body></body></html>";
    parsed = parseHTML(wrappedHtml, { url });
  }
  const document = parsed.document as unknown as PhantomDocument;
  const rawWindow = parsed.window as unknown as Record<string, unknown>;

  const rawAddEventListener = typeof rawWindow.addEventListener === "function"
    ? (rawWindow.addEventListener as (...args: unknown[]) => unknown).bind(rawWindow)
    : null;
  const rawRemoveEventListener = typeof rawWindow.removeEventListener === "function"
    ? (rawWindow.removeEventListener as (...args: unknown[]) => unknown).bind(rawWindow)
    : null;
  const rawDispatchEvent = typeof rawWindow.dispatchEvent === "function"
    ? (rawWindow.dispatchEvent as (...args: unknown[]) => unknown).bind(rawWindow)
    : null;

  const windowAddEventListener = (type: string, listener: unknown, options?: unknown): void => {
    if (!listener || (typeof listener !== "function" && typeof listener !== "object")) {
      return;
    }
    if (type === "unhandledrejection") {
      nativeGlobalAddEventListener(type, listener as EventListenerOrEventListenerObject, options as AddEventListenerOptions);
      return;
    }
    rawAddEventListener?.(type, listener, options);
  };
  const windowRemoveEventListener = (type: string, listener: unknown, options?: unknown): void => {
    if (!listener || (typeof listener !== "function" && typeof listener !== "object")) {
      return;
    }
    if (type === "unhandledrejection") {
      nativeGlobalRemoveEventListener(type, listener as EventListenerOrEventListenerObject, options as EventListenerOptions);
      return;
    }
    rawRemoveEventListener?.(type, listener, options);
  };
  const windowDispatchEvent = (event: Event): boolean => {
    if (event && event.type === "unhandledrejection") {
      return nativeGlobalDispatchEvent(event);
    }
    if (event && typeof event === "object") {
      const evRecord = event as unknown as Record<string, unknown>;
      if (!Array.isArray(evRecord._path)) {
        try {
          evRecord._path = [];
        } catch {
          // Ignore frozen event objects.
        }
      }
      for (const prop of ["eventPhase", "target", "currentTarget"] as const) {
        let owner: object | null = event as unknown as object;
        let desc: PropertyDescriptor | undefined;
        while (owner && owner !== Object.prototype) {
          desc = Object.getOwnPropertyDescriptor(owner, prop);
          if (desc) break;
          owner = Object.getPrototypeOf(owner);
        }
        if (desc && desc.get && !desc.set) {
          try {
            Object.defineProperty(event, prop, {
              value: (event as unknown as Record<string, unknown>)[prop],
              writable: true,
              configurable: true,
              enumerable: true,
            });
          } catch {
            // Ignore non-configurable properties.
          }
        }
      }
    }
    return rawDispatchEvent ? Boolean(rawDispatchEvent(event)) : false;
  };

  const windowProxy: Record<string, unknown> = new Proxy(rawWindow, {
    get(target, prop, receiver) {
      if (WINDOW_SELF_ALIASES.has(prop)) {
        return windowProxy;
      }
      if (prop === "globalThis") {
        return globalThis;
      }
      if (prop === "addEventListener") {
        return windowAddEventListener;
      }
      if (prop === "removeEventListener") {
        return windowRemoveEventListener;
      }
      if (prop === "dispatchEvent") {
        return windowDispatchEvent;
      }
      if (WINDOW_GLOBAL_OVERRIDES.has(prop)) {
        return (globalThis as Record<PropertyKey, unknown>)[prop];
      }
      if (Object.prototype.hasOwnProperty.call(target, prop)) {
        const ownVal = Reflect.get(target, prop, target);
        if (ownVal !== undefined) {
          return ownVal;
        }
      }
      if (prop in globalThis) {
        return (globalThis as Record<PropertyKey, unknown>)[prop];
      }
      return Reflect.get(target, prop, receiver);
    },
    set(target, prop, value) {
      if (prop === "location") {
        const loc = (globalThis as Record<string, unknown>).location as { href?: string } | undefined;
        if (loc) {
          loc.href = String(value);
        }
        return true;
      }
      if (WINDOW_PROTECTED_SET_KEYS.has(prop)) {
        return true;
      }
      Reflect.set(target, prop, value, target);
      try {
        const desc = Object.getOwnPropertyDescriptor(globalThis, prop);
        if (!desc || desc.writable || desc.set) {
          (globalThis as Record<PropertyKey, unknown>)[prop] = value;
        } else if (desc.configurable) {
          Object.defineProperty(globalThis, prop, {
            value,
            writable: true,
            configurable: true,
            enumerable: true,
          });
        }
      } catch {
        // Ignore non-writable host properties.
      }
      return true;
    },
    has(target, prop) {
      return WINDOW_SELF_ALIASES.has(prop) || Reflect.has(target, prop) || prop in globalThis;
    },
    deleteProperty(target, prop) {
      if (WINDOW_PROTECTED_SET_KEYS.has(prop)) {
        return false;
      }
      const deletedTarget = Reflect.deleteProperty(target, prop);
      try {
        Reflect.deleteProperty(globalThis, prop);
      } catch {
        // Ignore non-configurable host globals.
      }
      return deletedTarget;
    },
  });

  phantomGlobal.document = document;
  phantomGlobal.window = windowProxy;
  resetScrollPosition();
  installDomGlobals(rawWindow);

  // Route bare `addEventListener` / `removeEventListener` / `dispatchEvent` to window.
  Object.defineProperty(globalThis, "addEventListener", {
    value: windowAddEventListener,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, "removeEventListener", {
    value: windowRemoveEventListener,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, "dispatchEvent", {
    value: windowDispatchEvent,
    writable: true,
    configurable: true,
  });

  // Override `reportError()` so framework error reporters (e.g. React 18/19
  // hydration warnings) dispatch a standard `ErrorEvent` on `window` and log
  // to console without triggering a fatal Deno Worker crash.
  Object.defineProperty(globalThis, "reportError", {
    value(err: unknown): void {
      const errorObj = err instanceof Error ? err : new Error(String(err));
      console.error(errorObj);
      try {
        const ErrorEventCtor = (globalThis as Record<string, unknown>).ErrorEvent as
          | (new (type: string, init?: { message?: string; error?: unknown }) => Event)
          | undefined;
        if (typeof ErrorEventCtor === "function") {
          windowDispatchEvent(new ErrorEventCtor("error", { message: errorObj.message, error: errorObj }));
        }
      } catch {
        // Ignore secondary dispatch errors.
      }
    },
    writable: true,
    configurable: true,
  });

  elementRegistry = Object.create(null);
  idCounter = 0;
  scriptsWeakMap = new WeakMap<object, string>();
  executedInlineScripts = new WeakSet<object>();
  currentScriptNode = null;
  currentScriptIsClassic = false;

  for (const alias of ["self", "top", "parent", "frames"] as const) {
    Object.defineProperty(globalThis, alias, {
      get: () => windowProxy,
      configurable: true,
    });
  }

  Object.defineProperty(document, "defaultView", {
    get: () => windowProxy,
    configurable: true,
    enumerable: true,
  });

  installDynamicInlineScriptHook(rawWindow, document);

  if (!document.URL) {
    document.URL = url;
  }
  document.referrer = referrer || "";

  const docRecord = document as unknown as Record<string, unknown>;
  Object.defineProperty(document, "baseURI", {
    configurable: true,
    enumerable: true,
    get(): string {
      const fallback = document.URL || url;
      try {
        const baseEl = document.querySelector("base[href]") as
          | { getAttribute?(name: string): string | null }
          | null;
        const rawHref = baseEl?.getAttribute?.("href");
        if (rawHref !== null && rawHref !== undefined) {
          return new URL(rawHref, fallback).href;
        }
      } catch {
        // Ignore invalid <base href> and fall back to document URL.
      }
      return fallback;
    },
  });

  if (!docRecord.implementation) {
    docRecord.implementation = {
      createHTMLDocument(title?: string): unknown {
        const safeTitle = title === undefined ? "" : escapeHtmlText(String(title));
        const subHtml = `<!DOCTYPE html><html><head><title>${safeTitle}</title></head><body></body></html>`;
        const subDoc = parseHTML(subHtml, { url }).document as unknown as Record<string, unknown>;
        subDoc.implementation = docRecord.implementation;
        return subDoc;
      },
      createDocument(_ns?: string | null, qualifiedName?: string | null): unknown {
        const root = qualifiedName ? `<${qualifiedName}></${qualifiedName}>` : "";
        return parseHTML(`<!DOCTYPE html><html><head></head><body>${root}</body></html>`, { url }).document;
      },
      createDocumentType(name: string): unknown {
        return { name: String(name), publicId: "", systemId: "", toString: () => `<!DOCTYPE ${name}>` };
      },
      hasFeature(): boolean {
        return true;
      },
    };
  }

  if (typeof docRecord.elementFromPoint !== "function") {
    docRecord.elementFromPoint = () => null;
  }
  if (typeof docRecord.elementsFromPoint !== "function") {
    docRecord.elementsFromPoint = () => [];
  }

  installDocumentWrite(document);

  const ImageConstructor = function (this: unknown, width?: number, height?: number) {
    const img = document.createElement("img");
    if (width !== undefined) {
      img.setAttribute("width", String(width));
    }
    if (height !== undefined) {
      img.setAttribute("height", String(height));
    }
    return img;
  };
  phantomGlobal.Image = ImageConstructor as unknown as PhantomGlobal["Image"];

  const parsedHref = new URL(url);
  let currentDomain = parsedHref.hostname;
  Object.defineProperty(document, "domain", {
    configurable: true,
    enumerable: true,
    get(): string {
      return currentDomain;
    },
    set(value: unknown): void {
      currentDomain = String(value ?? "");
    },
  });
  const locationObj = {
    href: url,
    origin: parsedHref.origin,
    protocol: parsedHref.protocol,
    host: parsedHref.host,
    hostname: parsedHref.hostname,
    port: parsedHref.port,
    pathname: parsedHref.pathname,
    search: parsedHref.search,
    hash: parsedHref.hash,
    toString(): string {
      return String(this.href);
    },
  };

  Object.defineProperty(globalThis, "location", {
    value: locationObj,
    writable: true,
    configurable: true,
    enumerable: true,
  });
  document.location = locationObj;
}

export function getDocumentScripts(): ScriptEntry[] {
  const doc = phantomGlobal.document;
  if (!doc) {
    return [];
  }

  const out: ScriptEntry[] = [];
  const nodes = Array.from(doc.querySelectorAll("script")) as ScriptNode[];
  for (const script of nodes) {
    if (executedInlineScripts.has(script as unknown as object)) {
      continue;
    }
    const codeType = (script.getAttribute("type") || "").trim().toLowerCase();
    const rawSrc = script.hasAttribute("src") ? (script.getAttribute("src") || "").trim() : "";
    const textContent = script.textContent || "";

    let entry: Omit<ScriptEntry, "node_id"> | null = null;
    if (rawSrc) {
      entry = {
        script_type: "external",
        code_type: codeType,
        src: rawSrc,
        defer: script.hasAttribute("defer"),
      };
    } else if (textContent.trim()) {
      entry = { script_type: "inline", code_type: codeType, content: textContent };
    }
    if (!entry) {
      continue;
    }

    let id = scriptsWeakMap.get(script as unknown as object);
    if (!id) {
      id = `script_${++idCounter}`;
      scriptsWeakMap.set(script as unknown as object, id);
    }

    elementRegistry[id] = script;
    out.push({ ...entry, node_id: id });
  }

  return out;
}

export function querySelectorHandle(selector: string): string | null {
  const doc = phantomGlobal.document;
  if (!doc) {
    throw new ReferenceError("document is not defined");
  }

  const elem = doc.querySelector(selector);
  if (!elem) {
    return null;
  }

  const id = `elem_${++idCounter}`;
  elementRegistry[id] = elem;
  return id;
}

export function querySelectorAllHandles(selector: string): string[] {
  const doc = phantomGlobal.document;
  if (!doc) {
    throw new ReferenceError("document is not defined");
  }

  const elems = Array.from(doc.querySelectorAll(selector));
  return elems.map((elem) => {
    const id = `elem_${++idCounter}`;
    elementRegistry[id] = elem;
    return id;
  });
}
