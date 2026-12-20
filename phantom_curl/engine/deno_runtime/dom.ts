/**
 * DOM & Browser Environment Bridge for PhantomCurl Deno Runtime
 *
 * Handles Linkedom HTML parsing, baseline browser globals (`navigator`,
 * `screen`, `Image`, `document.write`), script discovery, and CSS selector
 * handle registration.
 */

import { parseHTML } from "linkedom";

interface ScriptNode {
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  textContent: string | null;
}

export interface PhantomDocument {
  URL?: string;
  referrer: string;
  location?: unknown;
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
  __phantom_write_installed?: boolean;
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
  __phantom_document?: PhantomDocument;
  __phantom_current_script?: {
    insertAdjacentHTML(position: string, text: string): void;
  } | null;
  __phantom_elements?: Record<string, unknown>;
  __phantom_id_counter?: number;
  __phantom_scripts_wm?: WeakMap<object, string>;
}

interface ScriptEntry {
  script_type: "external" | "inline";
  code_type: string;
  src?: string;
  content?: string;
  node_id: string;
}

const phantomGlobal = globalThis as unknown as PhantomGlobal;

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const WINDOW_GLOBAL_OVERRIDES = new Set<PropertyKey>([
  "navigator",
  "localStorage",
  "sessionStorage",
  "screen",
  "innerWidth",
  "innerHeight",
  "outerWidth",
  "outerHeight",
  "devicePixelRatio",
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
}

export function configureNavigatorLanguages(languages: string[]): void {
  if (!phantomGlobal.navigator || languages.length === 0) {
    return;
  }
  defineNavigatorProperty("language", languages[0]);
  defineNavigatorProperty("languages", [...languages]);
}

function installDocumentWrite(doc: PhantomDocument): void {
  if (doc.__phantom_write_installed) {
    return;
  }

  const writeImpl = (args: unknown[], addNewline: boolean): void => {
    const markup = args.map((arg) => String(arg)).join("") + (addNewline ? "\n" : "");
    const currentScript = phantomGlobal.__phantom_current_script ?? null;
    if (currentScript) {
      currentScript.insertAdjacentHTML("afterend", markup);
      return;
    }
    doc.body?.insertAdjacentHTML("beforeend", markup);
  };

  doc.write = (...args: unknown[]): void => writeImpl(args, false);
  doc.writeln = (...args: unknown[]): void => writeImpl(args, true);
  doc.__phantom_write_installed = true;
}

function ensureElementRegistry(): Record<string, unknown> {
  if (!phantomGlobal.__phantom_elements) {
    phantomGlobal.__phantom_elements = Object.create(null) as Record<string, unknown>;
  }
  if (phantomGlobal.__phantom_id_counter === undefined) {
    phantomGlobal.__phantom_id_counter = 0;
  }
  return phantomGlobal.__phantom_elements;
}

export function initDOM(html: string, url: string, referrer?: string | null): void {
  const parsed = parseHTML(html, { url });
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
  phantomGlobal.location = windowProxy.location;
  phantomGlobal.__phantom_document = document;
  phantomGlobal.__phantom_elements = Object.create(null) as Record<string, unknown>;
  phantomGlobal.__phantom_id_counter = 0;
  phantomGlobal.__phantom_scripts_wm = new WeakMap<object, string>();

  Object.defineProperty(globalThis, "self", {
    get: () => windowProxy,
    configurable: true,
  });

  if (!document.URL) {
    document.URL = url;
  }
  document.referrer = referrer || "";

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
  if (!phantomGlobal.location || !windowProxy.location) {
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
        return this.href;
      },
    };

    phantomGlobal.location = locationObj;
    document.location = locationObj;
    if (!windowProxy.location) {
      windowProxy.location = locationObj;
    }
  }
}

export function getDocumentScripts(): string {
  const doc = phantomGlobal.document;
  if (!doc) {
    return "[]";
  }

  const elements = ensureElementRegistry();
  if (!phantomGlobal.__phantom_scripts_wm) {
    phantomGlobal.__phantom_scripts_wm = new WeakMap<object, string>();
  }
  const scriptsMap = phantomGlobal.__phantom_scripts_wm;

  const out: ScriptEntry[] = [];
  const nodes = Array.from(doc.querySelectorAll("script")) as ScriptNode[];
  for (const script of nodes) {
    const codeType = (script.getAttribute("type") || "").trim().toLowerCase();
    const rawSrc = script.hasAttribute("src") ? (script.getAttribute("src") || "").trim() : "";
    const textContent = script.textContent || "";

    let entry: Omit<ScriptEntry, "node_id"> | null = null;
    if (rawSrc) {
      entry = { script_type: "external", code_type: codeType, src: rawSrc };
    } else if (textContent.trim()) {
      entry = { script_type: "inline", code_type: codeType, content: textContent };
    }
    if (!entry) {
      continue;
    }

    let id = scriptsMap.get(script as unknown as object);
    if (!id) {
      phantomGlobal.__phantom_id_counter = (phantomGlobal.__phantom_id_counter ?? 0) + 1;
      id = `script_${phantomGlobal.__phantom_id_counter}`;
      scriptsMap.set(script as unknown as object, id);
    }

    elements[id] = script;
    out.push({ ...entry, node_id: id });
  }

  return JSON.stringify(out);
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

  const elements = ensureElementRegistry();
  phantomGlobal.__phantom_id_counter = (phantomGlobal.__phantom_id_counter ?? 0) + 1;
  const id = `elem_${phantomGlobal.__phantom_id_counter}`;
  elements[id] = elem;
  return id;
}

export function querySelectorAllHandles(selector: string): string {
  const doc = phantomGlobal.document;
  if (!doc) {
    throw new ReferenceError("document is not defined");
  }

  const elements = ensureElementRegistry();
  const elems = Array.from(doc.querySelectorAll(selector));
  const ids = elems.map((elem) => {
    phantomGlobal.__phantom_id_counter = (phantomGlobal.__phantom_id_counter ?? 0) + 1;
    const id = `elem_${phantomGlobal.__phantom_id_counter}`;
    elements[id] = elem;
    return id;
  });
  return JSON.stringify(ids);
}

/**
 * Register DOM helper hooks on `globalThis` for Python's `DOMBuilder`.
 */
export function registerDomBridge(): void {
  const g = globalThis as Record<string, unknown>;
  g.__phantom_configure_navigator_languages = configureNavigatorLanguages;
  g.__phantom_get_scripts = getDocumentScripts;
  g.__phantom_query_selector = querySelectorHandle;
  g.__phantom_query_selector_all = querySelectorAllHandles;
}
