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
let currentScriptNode: ScriptNode | null = null;

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const WINDOW_GLOBAL_OVERRIDES = new Set<PropertyKey>([
  "location",
  "navigator",
  "localStorage",
  "sessionStorage",
  "screen",
  "innerWidth",
  "innerHeight",
  "outerWidth",
  "outerHeight",
  "devicePixelRatio",
  "Image",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "requestIdleCallback",
  "cancelIdleCallback",
  "matchMedia",
  "getComputedStyle",
  "IntersectionObserver",
  "ResizeObserver",
  "KeyboardEvent",
  "customElements",
  "MediaStream",
  "Audio",
  "HTMLDialogElement",
  "XMLSerializer",
  "CSS",
  "NodeFilter",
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
    if (doc) {
      doc.currentScript = null;
    }
    return;
  }

  const node = getElementByHandle(nodeId) as ScriptNode | null;
  currentScriptNode = node;
  if (doc) {
    doc.currentScript = isClassic ? node : null;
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

  const windowProxy: Record<string, unknown> = new Proxy(rawWindow, {
    get(target, prop, receiver) {
      if (prop === "window" || prop === "self") {
        return windowProxy;
      }
      if (WINDOW_GLOBAL_OVERRIDES.has(prop)) {
        return (globalThis as Record<PropertyKey, unknown>)[prop];
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  phantomGlobal.document = document;
  phantomGlobal.window = windowProxy;
  resetScrollPosition();
  installDomGlobals(rawWindow);

  elementRegistry = Object.create(null);
  idCounter = 0;
  scriptsWeakMap = new WeakMap<object, string>();
  currentScriptNode = null;

  Object.defineProperty(globalThis, "self", {
    get: () => windowProxy,
    configurable: true,
  });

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
