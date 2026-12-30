/**
 * Baseline Browser Web APIs for PhantomCurl Deno Runtime
 *
 * Provides commonly used browser globals that Linkedom/Deno either omit or
 * keep scoped only on Linkedom's internal `window` object:
 * - DOM constructors exposed on `globalThis` (`Node`, `Element`, `HTMLElement`,
 *   `MutationObserver`, `DOMParser`, etc.)
 * - `matchMedia()` with viewport & preference media-query evaluation
 * - `getComputedStyle()` backed by inline styles + tag defaults
 * - `IntersectionObserver` and `ResizeObserver` spec-shaped shims
 * - `CSS.escape()` / `CSS.supports()`, `XMLSerializer`, `NodeFilter`
 * - Viewport scrolling (`scrollTo`, `scrollBy`, `scroll`, `scrollX`/`scrollY`)
 * - Safe non-blocking `getSelection()`, `alert()`, `confirm()`, `prompt()`,
 *   and `Element.prototype.scrollIntoView()`
 */

import { installDomTraversalAndRange } from "./dom_traversal.ts";
import { installEventConstructors } from "./events.ts";
import { installIndexedDB, resetIndexedDB } from "./indexeddb.ts";
import {
  installElementAndDocumentShims,
  installWebShims,
  resetBroadcastChannels,
  resetCacheStorage,
} from "./web_shims.ts";

interface StyleLike {
  getPropertyValue?(name: string): string;
  [key: string]: unknown;
}

interface ElementLike {
  tagName?: string;
  outerHTML?: string;
  style?: StyleLike;
  hasAttribute?(name: string): boolean;
  toString?(): string;
}

interface MediaQueryListener {
  (event: { matches: boolean; media: string }): void;
}

interface ScrollToOptions {
  left?: number;
  top?: number;
  behavior?: string;
}

export type ConsoleLevel = "log" | "info" | "warn" | "error" | "debug";

export interface ConsoleEntry {
  level: ConsoleLevel;
  text: string;
}

const MAX_CONSOLE_MESSAGES = 500;
let consoleQueue: ConsoleEntry[] = [];
let consoleCaptureInstalled = false;

function formatConsoleArg(arg: unknown): string {
  if (typeof arg === "string") {
    return arg;
  }
  if (arg instanceof Error) {
    return arg.message ? `${arg.name}: ${arg.message}` : arg.name;
  }
  if (arg !== null && typeof arg === "object") {
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  }
  return String(arg);
}

export function installConsoleCapture(): (...args: unknown[]) => void {
  const rawStderr = console.error.bind(console);
  if (consoleCaptureInstalled) {
    return rawStderr;
  }
  consoleCaptureInstalled = true;

  const makeLogger = (level: ConsoleLevel) => (...args: unknown[]): void => {
    rawStderr(...args);
    if (consoleQueue.length >= MAX_CONSOLE_MESSAGES) {
      consoleQueue.shift();
    }
    consoleQueue.push({
      level,
      text: args.map(formatConsoleArg).join(" "),
    });
  };

  console.log = makeLogger("log");
  console.info = makeLogger("info");
  console.warn = makeLogger("warn");
  console.error = makeLogger("error");
  console.debug = makeLogger("debug");

  return rawStderr;
}

export function takeConsoleMessages(): ConsoleEntry[] {
  const entries = consoleQueue;
  consoleQueue = [];
  return entries;
}

export function clearConsoleMessages(): void {
  consoleQueue = [];
}

let currentScrollX = 0;
let currentScrollY = 0;

const LINKEDOM_DOM_GLOBALS = [
  "Node",
  "Element",
  "HTMLElement",
  "HTMLDivElement",
  "HTMLSpanElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "HTMLOptionElement",
  "HTMLOptGroupElement",
  "HTMLDataListElement",
  "HTMLButtonElement",
  "HTMLFormElement",
  "HTMLLabelElement",
  "HTMLFieldSetElement",
  "HTMLLegendElement",
  "HTMLOutputElement",
  "HTMLProgressElement",
  "HTMLMeterElement",
  "HTMLAnchorElement",
  "HTMLAreaElement",
  "HTMLMapElement",
  "HTMLImageElement",
  "HTMLPictureElement",
  "HTMLSourceElement",
  "HTMLTrackElement",
  "HTMLMediaElement",
  "HTMLVideoElement",
  "HTMLAudioElement",
  "HTMLCanvasElement",
  "HTMLIFrameElement",
  "HTMLTemplateElement",
  "HTMLSlotElement",
  "HTMLDetailsElement",
  "HTMLScriptElement",
  "HTMLStyleElement",
  "HTMLLinkElement",
  "HTMLHeadElement",
  "HTMLBodyElement",
  "HTMLHtmlElement",
  "HTMLTitleElement",
  "HTMLMetaElement",
  "HTMLBaseElement",
  "HTMLParagraphElement",
  "HTMLHeadingElement",
  "HTMLUListElement",
  "HTMLOListElement",
  "HTMLLIElement",
  "HTMLPreElement",
  "HTMLBRElement",
  "HTMLHRElement",
  "HTMLTableElement",
  "HTMLTableRowElement",
  "HTMLTableCellElement",
  "HTMLTimeElement",
  "HTMLDataElement",
  "HTMLObjectElement",
  "HTMLEmbedElement",
  "SVGElement",
  "Document",
  "DocumentFragment",
  "ShadowRoot",
  "Attr",
  "NamedNodeMap",
  "NodeList",
  "Text",
  "Comment",
  "CharacterData",
  "MutationObserver",
  "DOMParser",
  "customElements",
] as const;

const DEFAULT_DISPLAY_BY_TAG: Record<string, string> = {
  HEAD: "none",
  META: "none",
  LINK: "none",
  TITLE: "none",
  STYLE: "none",
  SCRIPT: "none",
  TEMPLATE: "none",
  NOSCRIPT: "none",
  BASE: "none",
  SPAN: "inline",
  A: "inline",
  STRONG: "inline",
  EM: "inline",
  B: "inline",
  I: "inline",
  U: "inline",
  SMALL: "inline",
  CODE: "inline",
  LABEL: "inline",
  ABBR: "inline",
  CITE: "inline",
  Q: "inline",
  SUB: "inline",
  SUP: "inline",
  TIME: "inline",
  MARK: "inline",
  IMG: "inline-block",
  INPUT: "inline-block",
  BUTTON: "inline-block",
  SELECT: "inline-block",
  TEXTAREA: "inline-block",
  SVG: "inline-block",
  CANVAS: "inline-block",
  VIDEO: "inline-block",
  AUDIO: "inline-block",
  TABLE: "table",
  TR: "table-row",
  TD: "table-cell",
  TH: "table-cell",
  TBODY: "table-row-group",
  THEAD: "table-header-group",
  TFOOT: "table-footer-group",
  LI: "list-item",
};

const DEFAULT_COMPUTED_PROPS: Record<string, string> = {
  visibility: "visible",
  opacity: "1",
  position: "static",
  "box-sizing": "content-box",
  "pointer-events": "auto",
  overflow: "visible",
  "z-index": "auto",
};

function toKebabCase(prop: string): string {
  if (prop.startsWith("--")) {
    return prop;
  }
  return prop.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`);
}

function getViewportSize(): { width: number; height: number } {
  const g = globalThis as Record<string, unknown>;
  const width = typeof g.innerWidth === "number" ? g.innerWidth : 1920;
  const height = typeof g.innerHeight === "number" ? g.innerHeight : 1080;
  return { width, height };
}

function evaluateMediaFeature(feature: string): boolean {
  const trimmed = feature.trim().toLowerCase();
  if (!trimmed || trimmed === "all" || trimmed === "screen") {
    return true;
  }
  if (trimmed === "print" || trimmed === "speech") {
    return false;
  }

  const inner = trimmed.startsWith("(") && trimmed.endsWith(")")
    ? trimmed.slice(1, -1).trim()
    : trimmed;

  const { width, height } = getViewportSize();

  const pxMatch = inner.match(/^(min|max)-(width|height)\s*:\s*([0-9.]+)\s*(px|em|rem)?$/);
  if (pxMatch) {
    const bound = pxMatch[1];
    const axis = pxMatch[2];
    const rawValue = Number(pxMatch[3]);
    const unit = pxMatch[4] ?? "px";
    const valuePx = unit === "em" || unit === "rem" ? rawValue * 16 : rawValue;
    const actual = axis === "width" ? width : height;
    return bound === "min" ? actual >= valuePx : actual <= valuePx;
  }

  const colonIdx = inner.indexOf(":");
  if (colonIdx !== -1) {
    const name = inner.slice(0, colonIdx).trim();
    const value = inner.slice(colonIdx + 1).trim();
    switch (name) {
      case "prefers-color-scheme":
        return value === "light";
      case "prefers-reduced-motion":
        return value === "no-preference";
      case "pointer":
      case "any-pointer":
        return value === "fine";
      case "hover":
      case "any-hover":
        return value === "hover";
      case "orientation":
        return value === (width >= height ? "landscape" : "portrait");
      case "display-mode":
        return value === "browser";
      default:
        return false;
    }
  }

  if (inner === "color" || inner === "hover" || inner === "any-hover") {
    return true;
  }
  return false;
}

function evaluateMediaQuery(query: string): boolean {
  const normalized = String(query ?? "").trim();
  if (!normalized) {
    return true;
  }

  // Comma-separated media query list acts as logical OR.
  return normalized.split(",").some((branch) => {
    let part = branch.trim();
    if (!part) {
      return false;
    }

    let negated = false;
    if (/^not\s+/i.test(part)) {
      negated = true;
      part = part.replace(/^not\s+/i, "").trim();
    } else if (/^only\s+/i.test(part)) {
      part = part.replace(/^only\s+/i, "").trim();
    }

    const terms = part.split(/\s+and\s+/i);
    const matched = terms.every((term) => evaluateMediaFeature(term));
    return negated ? !matched : matched;
  });
}

function createMatchMedia(query: string): Record<string, unknown> {
  const media = String(query);
  const matches = evaluateMediaQuery(media);
  const listeners = new Set<MediaQueryListener>();

  const mql: Record<string, unknown> = {
    media,
    matches,
    onchange: null as MediaQueryListener | null,
    addEventListener(type: string, listener: unknown): void {
      if (type === "change" && typeof listener === "function") {
        listeners.add(listener as MediaQueryListener);
      }
    },
    removeEventListener(type: string, listener: unknown): void {
      if (type === "change" && typeof listener === "function") {
        listeners.delete(listener as MediaQueryListener);
      }
    },
    addListener(listener: unknown): void {
      if (typeof listener === "function") {
        listeners.add(listener as MediaQueryListener);
      }
    },
    removeListener(listener: unknown): void {
      if (typeof listener === "function") {
        listeners.delete(listener as MediaQueryListener);
      }
    },
    dispatchEvent(): boolean {
      return true;
    },
  };

  return mql;
}

function createComputedStyle(element: unknown): Record<string, unknown> {
  const el = element && typeof element === "object" ? (element as ElementLike) : null;
  const inlineStyle = el?.style;
  const tagName = typeof el?.tagName === "string" ? el.tagName.toUpperCase() : "";

  const getPropertyValue = (rawProp: string): string => {
    const prop = toKebabCase(String(rawProp ?? "").trim());
    if (!prop) {
      return "";
    }

    if (inlineStyle) {
      if (typeof inlineStyle.getPropertyValue === "function") {
        const inlineVal = inlineStyle.getPropertyValue(prop);
        if (typeof inlineVal === "string" && inlineVal !== "") {
          return inlineVal;
        }
      }
      const direct = inlineStyle[prop];
      if (typeof direct === "string" && direct !== "") {
        return direct;
      }
    }

    if (prop === "display") {
      if (typeof el?.hasAttribute === "function" && el.hasAttribute("hidden")) {
        return "none";
      }
      if (!tagName) {
        return "";
      }
      return DEFAULT_DISPLAY_BY_TAG[tagName] ?? "block";
    }

    return DEFAULT_COMPUTED_PROPS[prop] ?? "";
  };

  const base: Record<string, unknown> = {
    getPropertyValue,
    getPropertyPriority: () => "",
    setProperty: () => {
      throw new DOMException("These styles are computed, and therefore read-only.", "NoModificationAllowedError");
    },
    removeProperty: () => {
      throw new DOMException("These styles are computed, and therefore read-only.", "NoModificationAllowedError");
    },
    item: () => "",
    length: 0,
    cssText: "",
  };

  return new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "symbol" || prop in target) {
        return Reflect.get(target, prop, receiver);
      }
      return getPropertyValue(prop);
    },
  });
}

interface KeyboardEventInitLike extends EventInit {
  key?: string;
  code?: string;
  location?: number;
  repeat?: boolean;
  isComposing?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  keyCode?: number;
  which?: number;
  charCode?: number;
}

function createKeyboardEventClass(
  BaseEvent: new (type: string, init?: EventInit) => Event,
): new (type: string, init?: KeyboardEventInitLike) => Event {
  return class PhantomKeyboardEvent extends BaseEvent {
    readonly key: string;
    readonly code: string;
    readonly location: number;
    readonly repeat: boolean;
    readonly isComposing: boolean;
    readonly ctrlKey: boolean;
    readonly shiftKey: boolean;
    readonly altKey: boolean;
    readonly metaKey: boolean;
    readonly keyCode: number;
    readonly which: number;
    readonly charCode: number;

    constructor(type: string, init: KeyboardEventInitLike = {}) {
      super(type, {
        bubbles: Boolean(init.bubbles),
        cancelable: Boolean(init.cancelable),
        composed: Boolean(init.composed),
      });
      this.key = init.key !== undefined ? String(init.key) : "";
      this.code = init.code !== undefined ? String(init.code) : "";
      this.location = typeof init.location === "number" ? init.location : 0;
      this.repeat = Boolean(init.repeat);
      this.isComposing = Boolean(init.isComposing);
      this.ctrlKey = Boolean(init.ctrlKey);
      this.shiftKey = Boolean(init.shiftKey);
      this.altKey = Boolean(init.altKey);
      this.metaKey = Boolean(init.metaKey);
      this.keyCode = typeof init.keyCode === "number" ? init.keyCode : 0;
      this.which = typeof init.which === "number" ? init.which : this.keyCode;
      this.charCode = typeof init.charCode === "number" ? init.charCode : 0;
    }

    getModifierState(modifier: string): boolean {
      switch (modifier) {
        case "Control":
          return this.ctrlKey;
        case "Shift":
          return this.shiftKey;
        case "Alt":
          return this.altKey;
        case "Meta":
          return this.metaKey;
        default:
          return false;
      }
    }
  };
}

interface DOMRectSnapshot {
  x: number;
  y: number;
  width: number;
  height: number;
  top: number;
  left: number;
  bottom: number;
  right: number;
  toJSON(): Record<string, number>;
}

interface IntersectionObserverEntryLike {
  time: number;
  rootBounds: DOMRectSnapshot;
  boundingClientRect: DOMRectSnapshot;
  intersectionRect: DOMRectSnapshot;
  isIntersecting: boolean;
  intersectionRatio: number;
  target: unknown;
}

function makeRect(x: number, y: number, width: number, height: number): DOMRectSnapshot {
  const rect = { x, y, width, height, top: y, left: x, bottom: y + height, right: x + width };
  return {
    ...rect,
    toJSON() {
      return { ...rect };
    },
  };
}

function isTargetHidden(target: unknown): boolean {
  if (!target || typeof target !== "object") {
    return true;
  }
  const el = target as ElementLike;
  if (typeof el.hasAttribute === "function" && el.hasAttribute("hidden")) {
    return true;
  }
  const display = el.style && typeof el.style.getPropertyValue === "function"
    ? el.style.getPropertyValue("display")
    : (el.style?.display as string | undefined);
  return typeof display === "string" && display.trim().toLowerCase() === "none";
}

function buildIntersectionEntry(target: unknown): IntersectionObserverEntryLike {
  const viewport = getViewportSize();
  const rootBounds = makeRect(0, 0, viewport.width, viewport.height);
  const hidden = isTargetHidden(target);

  let boundingClientRect: DOMRectSnapshot;
  if (hidden) {
    boundingClientRect = makeRect(0, 0, 0, 0);
  } else {
    const candidate = target as { getBoundingClientRect?: () => Partial<DOMRectSnapshot> };
    const measured = typeof candidate.getBoundingClientRect === "function"
      ? candidate.getBoundingClientRect()
      : null;
    if (
      measured &&
      typeof measured.width === "number" &&
      typeof measured.height === "number" &&
      (measured.width > 0 || measured.height > 0)
    ) {
      boundingClientRect = makeRect(
        measured.x ?? measured.left ?? 0,
        measured.y ?? measured.top ?? 0,
        measured.width,
        measured.height,
      );
    } else {
      boundingClientRect = makeRect(0, 0, 100, 100);
    }
  }

  const isIntersecting = !hidden;
  const intersectionRect = isIntersecting
    ? makeRect(boundingClientRect.x, boundingClientRect.y, boundingClientRect.width, boundingClientRect.height)
    : makeRect(0, 0, 0, 0);

  return {
    time: typeof performance !== "undefined" ? performance.now() : Date.now(),
    rootBounds,
    boundingClientRect,
    intersectionRect,
    isIntersecting,
    intersectionRatio: isIntersecting ? 1 : 0,
    target,
  };
}

class PhantomIntersectionObserver {
  readonly root: unknown;
  readonly rootMargin: string;
  readonly thresholds: readonly number[];
  private readonly _callback: (entries: IntersectionObserverEntryLike[], observer: PhantomIntersectionObserver) => void;
  private readonly _targets = new Set<unknown>();
  private readonly _pendingEntries = new Map<unknown, IntersectionObserverEntryLike>();
  private _flushTimerId: number | null = null;

  constructor(
    callback: unknown,
    options?: { root?: unknown; rootMargin?: string; threshold?: number | number[] },
  ) {
    if (typeof callback !== "function") {
      throw new TypeError("IntersectionObserver callback must be a function");
    }
    this._callback = callback as (
      entries: IntersectionObserverEntryLike[],
      observer: PhantomIntersectionObserver,
    ) => void;
    this.root = options?.root ?? null;
    this.rootMargin = options?.rootMargin ?? "0px 0px 0px 0px";
    const threshold = options?.threshold ?? 0;
    this.thresholds = Object.freeze(Array.isArray(threshold) ? [...threshold] : [threshold]);
  }

  private _scheduleFlush(): void {
    if (this._flushTimerId !== null) {
      return;
    }
    const g = globalThis as Record<string, unknown>;
    const setTimeoutFn = g.setTimeout as ((fn: () => void, ms: number) => number) | undefined;
    const flush = (): void => {
      this._flushTimerId = null;
      const entries = this.takeRecords().filter((entry) => this._targets.has(entry.target));
      if (entries.length > 0) {
        this._callback(entries, this);
      }
    };
    if (typeof setTimeoutFn === "function") {
      this._flushTimerId = setTimeoutFn(flush, 0);
    } else {
      queueMicrotask(flush);
    }
  }

  observe(target: unknown): void {
    if (!target || typeof target !== "object") {
      return;
    }
    this._targets.add(target);
    this._pendingEntries.set(target, buildIntersectionEntry(target));
    this._scheduleFlush();
  }

  unobserve(target: unknown): void {
    this._targets.delete(target);
    this._pendingEntries.delete(target);
  }

  disconnect(): void {
    this._targets.clear();
    this._pendingEntries.clear();
    if (this._flushTimerId !== null) {
      const g = globalThis as Record<string, unknown>;
      const clearTimeoutFn = g.clearTimeout as ((id: number) => void) | undefined;
      if (typeof clearTimeoutFn === "function") {
        clearTimeoutFn(this._flushTimerId);
      }
      this._flushTimerId = null;
    }
  }

  takeRecords(): IntersectionObserverEntryLike[] {
    const records = Array.from(this._pendingEntries.values());
    this._pendingEntries.clear();
    return records;
  }
}

interface ResizeObserverEntryLike {
  target: unknown;
  contentRect: DOMRectSnapshot;
  borderBoxSize: readonly { inlineSize: number; blockSize: number }[];
  contentBoxSize: readonly { inlineSize: number; blockSize: number }[];
  devicePixelContentBoxSize: readonly { inlineSize: number; blockSize: number }[];
}

class PhantomResizeObserver {
  private readonly _callback: (entries: ResizeObserverEntryLike[], observer: PhantomResizeObserver) => void;
  private readonly _targets = new Set<unknown>();
  private readonly _pendingTargets = new Set<unknown>();
  private _flushTimerId: number | null = null;

  constructor(callback: unknown) {
    if (typeof callback !== "function") {
      throw new TypeError("ResizeObserver callback must be a function");
    }
    this._callback = callback as (
      entries: ResizeObserverEntryLike[],
      observer: PhantomResizeObserver,
    ) => void;
  }

  private _buildEntry(target: unknown): ResizeObserverEntryLike {
    const candidate = target as { getBoundingClientRect?: () => Partial<DOMRectSnapshot> };
    const measured = typeof candidate?.getBoundingClientRect === "function"
      ? candidate.getBoundingClientRect()
      : null;
    const width = measured && typeof measured.width === "number" ? measured.width : 100;
    const height = measured && typeof measured.height === "number" ? measured.height : 20;
    const contentRect = makeRect(0, 0, width, height);
    const boxSize = Object.freeze([{ inlineSize: width, blockSize: height }]);
    return {
      target,
      contentRect,
      borderBoxSize: boxSize,
      contentBoxSize: boxSize,
      devicePixelContentBoxSize: boxSize,
    };
  }

  private _scheduleFlush(): void {
    if (this._flushTimerId !== null) {
      return;
    }
    const g = globalThis as Record<string, unknown>;
    const setTimeoutFn = g.setTimeout as ((fn: () => void, ms: number) => number) | undefined;
    const flush = (): void => {
      this._flushTimerId = null;
      const targets = Array.from(this._pendingTargets).filter((t) => this._targets.has(t));
      this._pendingTargets.clear();
      if (targets.length > 0) {
        const entries = targets.map((t) => this._buildEntry(t));
        this._callback(entries, this);
      }
    };
    if (typeof setTimeoutFn === "function") {
      this._flushTimerId = setTimeoutFn(flush, 0);
    } else {
      queueMicrotask(flush);
    }
  }

  observe(target: unknown): void {
    if (target && typeof target === "object") {
      this._targets.add(target);
      this._pendingTargets.add(target);
      this._scheduleFlush();
    }
  }

  unobserve(target: unknown): void {
    this._targets.delete(target);
    this._pendingTargets.delete(target);
  }

  disconnect(): void {
    this._targets.clear();
    this._pendingTargets.clear();
    if (this._flushTimerId !== null) {
      const g = globalThis as Record<string, unknown>;
      const clearTimeoutFn = g.clearTimeout as ((id: number) => void) | undefined;
      if (typeof clearTimeoutFn === "function") {
        clearTimeoutFn(this._flushTimerId);
      }
      this._flushTimerId = null;
    }
  }
}

class PhantomMediaStream {
  readonly id = "phantom-media-stream";
  readonly active = false;
  getTracks(): unknown[] {
    return [];
  }
  getAudioTracks(): unknown[] {
    return [];
  }
  getVideoTracks(): unknown[] {
    return [];
  }
  addTrack(): void {}
  removeTrack(): void {}
  clone(): PhantomMediaStream {
    return new PhantomMediaStream();
  }
}

class PhantomAudio {
  src = "";
  volume = 1;
  muted = false;
  paused = true;
  currentTime = 0;
  duration = NaN;
  constructor(src?: string) {
    if (src !== undefined) {
      this.src = String(src);
    }
  }
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  load(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
}

class PhantomXMLSerializer {
  serializeToString(node: unknown): string {
    if (!node || typeof node !== "object") {
      return "";
    }
    const candidate = node as ElementLike & { documentElement?: ElementLike };
    if (typeof candidate.outerHTML === "string") {
      return candidate.outerHTML;
    }
    if (candidate.documentElement && typeof candidate.documentElement.outerHTML === "string") {
      return candidate.documentElement.outerHTML;
    }
    return typeof candidate.toString === "function" ? candidate.toString() : "";
  }
}

/**
 * CSSOM `CSS.escape()` per https://drafts.csswg.org/cssom/#serialize-an-identifier
 */
function cssEscape(value: unknown): string {
  const str = String(value);
  const length = str.length;
  let result = "";
  const firstCodeUnit = length > 0 ? str.charCodeAt(0) : -1;

  for (let i = 0; i < length; i++) {
    const codeUnit = str.charCodeAt(i);
    if (codeUnit === 0x0000) {
      result += "\uFFFD";
      continue;
    }
    if (
      (codeUnit >= 0x0001 && codeUnit <= 0x001f) ||
      codeUnit === 0x007f ||
      (i === 0 && codeUnit >= 0x0030 && codeUnit <= 0x0039) ||
      (i === 1 && codeUnit >= 0x0030 && codeUnit <= 0x0039 && firstCodeUnit === 0x002d)
    ) {
      result += `\\${codeUnit.toString(16)} `;
      continue;
    }
    if (i === 0 && length === 1 && codeUnit === 0x002d) {
      result += `\\${str.charAt(i)}`;
      continue;
    }
    if (
      codeUnit >= 0x0080 ||
      codeUnit === 0x002d ||
      codeUnit === 0x005f ||
      (codeUnit >= 0x0030 && codeUnit <= 0x0039) ||
      (codeUnit >= 0x0041 && codeUnit <= 0x005a) ||
      (codeUnit >= 0x0061 && codeUnit <= 0x007a)
    ) {
      result += str.charAt(i);
      continue;
    }
    result += `\\${str.charAt(i)}`;
  }

  return result;
}

const CSS_API = {
  escape: cssEscape,
  registerProperty(_definition?: Record<string, unknown>): void {},
  supports(propertyOrCondition: unknown, value?: unknown): boolean {
    const first = String(propertyOrCondition ?? "").trim();
    if (!first) {
      return false;
    }
    if (value !== undefined) {
      return String(value).trim().length > 0;
    }
    return first.includes(":");
  },
};

const NODE_FILTER = Object.freeze({
  FILTER_ACCEPT: 1,
  FILTER_REJECT: 2,
  FILTER_SKIP: 3,
  SHOW_ALL: 0xffffffff,
  SHOW_ELEMENT: 0x1,
  SHOW_ATTRIBUTE: 0x2,
  SHOW_TEXT: 0x4,
  SHOW_CDATA_SECTION: 0x8,
  SHOW_ENTITY_REFERENCE: 0x10,
  SHOW_ENTITY: 0x20,
  SHOW_PROCESSING_INSTRUCTION: 0x40,
  SHOW_COMMENT: 0x80,
  SHOW_DOCUMENT: 0x100,
  SHOW_DOCUMENT_TYPE: 0x200,
  SHOW_DOCUMENT_FRAGMENT: 0x400,
  SHOW_NOTATION: 0x800,
});

function parseScrollArgs(
  xOrOptions?: number | ScrollToOptions,
  y?: number,
): { x: number; y: number } {
  if (xOrOptions !== null && typeof xOrOptions === "object") {
    const left = typeof xOrOptions.left === "number" && Number.isFinite(xOrOptions.left)
      ? xOrOptions.left
      : currentScrollX;
    const top = typeof xOrOptions.top === "number" && Number.isFinite(xOrOptions.top)
      ? xOrOptions.top
      : currentScrollY;
    return { x: left, y: top };
  }
  const nextX = typeof xOrOptions === "number" && Number.isFinite(xOrOptions) ? xOrOptions : 0;
  const nextY = typeof y === "number" && Number.isFinite(y) ? y : 0;
  return { x: nextX, y: nextY };
}

function scrollToImpl(xOrOptions?: number | ScrollToOptions, y?: number): void {
  const coords = parseScrollArgs(xOrOptions, y);
  currentScrollX = Math.max(0, coords.x);
  currentScrollY = Math.max(0, coords.y);
}

function scrollByImpl(xOrOptions?: number | ScrollToOptions, y?: number): void {
  if (xOrOptions !== null && typeof xOrOptions === "object") {
    const dx = typeof xOrOptions.left === "number" && Number.isFinite(xOrOptions.left)
      ? xOrOptions.left
      : 0;
    const dy = typeof xOrOptions.top === "number" && Number.isFinite(xOrOptions.top)
      ? xOrOptions.top
      : 0;
    currentScrollX = Math.max(0, currentScrollX + dx);
    currentScrollY = Math.max(0, currentScrollY + dy);
    return;
  }
  const dx = typeof xOrOptions === "number" && Number.isFinite(xOrOptions) ? xOrOptions : 0;
  const dy = typeof y === "number" && Number.isFinite(y) ? y : 0;
  currentScrollX = Math.max(0, currentScrollX + dx);
  currentScrollY = Math.max(0, currentScrollY + dy);
}

function getSelectionImpl(): Record<string, unknown> {
  return {
    anchorNode: null,
    anchorOffset: 0,
    focusNode: null,
    focusOffset: 0,
    isCollapsed: true,
    rangeCount: 0,
    type: "None",
    toString: () => "",
    removeAllRanges: () => {},
    empty: () => {},
    addRange: () => {},
    collapse: () => {},
    collapseToStart: () => {},
    collapseToEnd: () => {},
    extend: () => {},
    selectAllChildren: () => {},
    deleteFromDocument: () => {},
    setBaseAndExtent: () => {},
    containsNode: () => false,
    getRangeAt: () => {
      throw new DOMException("The index provided (0) is greater than the maximum bound (0).", "IndexSizeError");
    },
  };
}

export function resetScrollPosition(): void {
  currentScrollX = 0;
  currentScrollY = 0;
}

function installPerformanceTiming(): void {
  const g = globalThis as Record<string, unknown>;
  const perf = g.performance as Record<string, unknown> | undefined;
  if (!perf) {
    return;
  }

  const originMs = typeof perf.timeOrigin === "number" && Number.isFinite(perf.timeOrigin)
    ? Math.floor(perf.timeOrigin)
    : Date.now();

  if (!("timing" in perf)) {
    const timing = {
      navigationStart: originMs,
      unloadEventStart: 0,
      unloadEventEnd: 0,
      redirectStart: 0,
      redirectEnd: 0,
      fetchStart: originMs,
      domainLookupStart: originMs,
      domainLookupEnd: originMs,
      connectStart: originMs,
      connectEnd: originMs,
      secureConnectionStart: 0,
      requestStart: originMs,
      responseStart: originMs,
      responseEnd: originMs,
      domLoading: originMs,
      domInteractive: originMs,
      domContentLoadedEventStart: originMs,
      domContentLoadedEventEnd: originMs,
      domComplete: originMs,
      loadEventStart: originMs,
      loadEventEnd: originMs,
    };
    Object.defineProperty(perf, "timing", {
      value: timing,
      configurable: true,
      enumerable: true,
    });
  }

  if (!("navigation" in perf)) {
    Object.defineProperty(perf, "navigation", {
      value: {
        type: 0,
        redirectCount: 0,
        TYPE_NAVIGATE: 0,
        TYPE_RELOAD: 1,
        TYPE_BACK_FORWARD: 2,
        TYPE_RESERVED: 255,
      },
      configurable: true,
      enumerable: true,
    });
  }

  // Allow Navigation Timing mark names (e.g. "navigationStart" used by Next.js)
  // in performance.measure() without throwing SyntaxError in Deno workers.
  const origMeasure = perf.measure;
  if (typeof origMeasure === "function") {
    const navTimingNames = new Set([
      "navigationStart",
      "unloadEventStart",
      "unloadEventEnd",
      "redirectStart",
      "redirectEnd",
      "fetchStart",
      "domainLookupStart",
      "domainLookupEnd",
      "connectStart",
      "connectEnd",
      "secureConnectionStart",
      "requestStart",
      "responseStart",
      "responseEnd",
      "domLoading",
      "domInteractive",
      "domContentLoadedEventStart",
      "domContentLoadedEventEnd",
      "domComplete",
      "loadEventStart",
      "loadEventEnd",
    ]);
    const normalizeMark = (mark: unknown): unknown => {
      if (typeof mark === "string" && navTimingNames.has(mark)) {
        return 0;
      }
      return mark;
    };
    perf.measure = function (
      name: string,
      startOrOptions?: unknown,
      endMark?: unknown,
    ): unknown {
      try {
        if (startOrOptions !== null && typeof startOrOptions === "object") {
          const opts = { ...(startOrOptions as Record<string, unknown>) };
          if ("start" in opts) {
            opts.start = normalizeMark(opts.start);
          }
          if ("end" in opts) {
            opts.end = normalizeMark(opts.end);
          }
          return (origMeasure as (...args: unknown[]) => unknown).call(perf, name, opts);
        }
        const normalizedStart = normalizeMark(startOrOptions);
        const normalizedEnd = normalizeMark(endMark);
        if (normalizedEnd !== undefined) {
          return (origMeasure as (...args: unknown[]) => unknown).call(perf, name, normalizedStart, normalizedEnd);
        }
        if (normalizedStart !== undefined) {
          return (origMeasure as (...args: unknown[]) => unknown).call(perf, name, normalizedStart);
        }
        return (origMeasure as (...args: unknown[]) => unknown).call(perf, name);
      } catch {
        return {
          name: String(name),
          entryType: "measure",
          startTime: 0,
          duration: 0,
          detail: null,
          toJSON() {
            return { name: String(name), entryType: "measure", startTime: 0, duration: 0 };
          },
        };
      }
    };
  }
}

export function installBrowserApis(): void {
  const g = globalThis as Record<string, unknown>;
  installPerformanceTiming();

  g.matchMedia = createMatchMedia;
  g.getComputedStyle = createComputedStyle;
  g.IntersectionObserver = PhantomIntersectionObserver;
  g.ResizeObserver = PhantomResizeObserver;
  if (typeof g.KeyboardEvent !== "function" && typeof g.Event === "function") {
    g.KeyboardEvent = createKeyboardEventClass(g.Event as new (type: string, init?: EventInit) => Event);
  }
  g.MediaStream = PhantomMediaStream;
  g.Audio = PhantomAudio;
  g.XMLSerializer = PhantomXMLSerializer;
  g.CSS = CSS_API;
  g.NodeFilter = NODE_FILTER;
  g.scrollTo = scrollToImpl;
  g.scroll = scrollToImpl;
  g.scrollBy = scrollByImpl;
  g.getSelection = getSelectionImpl;
  g.alert = () => {};
  g.confirm = () => false;
  g.prompt = () => null;

  if (typeof g.requestAnimationFrame !== "function") {
    g.requestAnimationFrame = (callback: unknown): number => {
      if (typeof callback !== "function") {
        throw new TypeError("requestAnimationFrame requires a function callback");
      }
      const cb = callback as (timestamp: number) => void;
      const setTimeoutFn = g.setTimeout as (fn: () => void, ms: number) => number;
      return setTimeoutFn(
        () => cb(typeof performance !== "undefined" ? performance.now() : Date.now()),
        16,
      );
    };
    g.cancelAnimationFrame = (id: unknown): void => {
      const clearTimeoutFn = g.clearTimeout as (timerId: unknown) => void;
      clearTimeoutFn(id);
    };
  }

  if (typeof g.requestIdleCallback !== "function") {
    g.requestIdleCallback = (callback: unknown): number => {
      if (typeof callback !== "function") {
        throw new TypeError("requestIdleCallback requires a function callback");
      }
      const cb = callback as (deadline: { didTimeout: boolean; timeRemaining: () => number }) => void;
      const setTimeoutFn = g.setTimeout as (fn: () => void, ms: number) => number;
      return setTimeoutFn(
        () => cb({ didTimeout: false, timeRemaining: () => 50 }),
        0,
      );
    };
    g.cancelIdleCallback = (id: unknown): void => {
      const clearTimeoutFn = g.clearTimeout as (timerId: unknown) => void;
      clearTimeoutFn(id);
    };
  }

  const defineScrollGetter = (name: string, getter: () => number): void => {
    Object.defineProperty(globalThis, name, {
      get: getter,
      configurable: true,
      enumerable: true,
    });
  };

  defineScrollGetter("scrollX", () => currentScrollX);
  defineScrollGetter("pageXOffset", () => currentScrollX);
  defineScrollGetter("scrollY", () => currentScrollY);
  defineScrollGetter("pageYOffset", () => currentScrollY);

  g.MediaQueryList = class PhantomMediaQueryList {};
  installIndexedDB();
  installWebShims();
}

function patchLinkedomDomMethods(rawWindow: Record<string, unknown>): void {
  const nativeMethodNames = [
    "querySelector",
    "querySelectorAll",
    "getElementsByClassName",
    "getElementsByTagName",
    "getElementById",
    "matches",
    "compareDocumentPosition",
    "contains",
  ];

  const protoOwners = [rawWindow.Document, rawWindow.Element, rawWindow.HTMLElement];
  const seenProtos = new Set<object>();

  for (const ctor of protoOwners) {
    let proto = (ctor as { prototype?: object } | undefined)?.prototype;
    while (proto && proto !== Object.prototype && !seenProtos.has(proto)) {
      seenProtos.add(proto);
      const record = proto as Record<string, unknown>;

      // Fix Linkedom's getElementsByTagName("*") returning empty NodeList.
      const origGetByTag = record.getElementsByTagName;
      if (
        Object.prototype.hasOwnProperty.call(proto, "getElementsByTagName") &&
        typeof origGetByTag === "function"
      ) {
        const patched = function (this: { querySelectorAll?: (s: string) => unknown }, tag: string) {
          if (tag === "*" && typeof this.querySelectorAll === "function") {
            return this.querySelectorAll("*");
          }
          return (origGetByTag as (t: string) => unknown).call(this, tag);
        };
        Object.defineProperty(patched, "toString", {
          value: () => "function getElementsByTagName() { [native code] }",
          configurable: true,
        });
        record.getElementsByTagName = patched;
      }

      // Guard Linkedom's css-select against valid browser pseudo-classes it does not
      // implement (`:target`, `:focus`, `:focus-visible`, `:hover`, `:popover-open`, etc.).
      const isUnsupportedPseudoError = (err: unknown): boolean => {
        const msg = err instanceof Error ? err.message : String(err);
        return /Unknown pseudo-class|Unmatched selector|Unsupported pseudo/i.test(msg);
      };

      const resolveTargetId = (): string => {
        const hash = String(((globalThis as Record<string, unknown>).location as { hash?: string } | undefined)?.hash ?? "");
        return hash.startsWith("#") && hash.length > 1 ? decodeURIComponent(hash.slice(1)) : "";
      };

      const origQS = record.querySelector;
      if (
        Object.prototype.hasOwnProperty.call(proto, "querySelector") &&
        typeof origQS === "function"
      ) {
        const patchedQS = function (this: { getElementById?: (id: string) => unknown }, selector: string) {
          try {
            return (origQS as (s: string) => unknown).call(this, selector);
          } catch (err) {
            if (!isUnsupportedPseudoError(err)) {
              throw err;
            }
            const trimmed = String(selector ?? "").trim();
            if (trimmed === ":target") {
              const targetId = resolveTargetId();
              const doc = (globalThis as Record<string, unknown>).document as
                | { getElementById?: (id: string) => unknown }
                | undefined;
              return targetId && doc?.getElementById ? doc.getElementById(targetId) : null;
            }
            if (trimmed === ":focus" || trimmed === ":focus-visible") {
              const doc = (globalThis as Record<string, unknown>).document as
                | { activeElement?: unknown }
                | undefined;
              return doc?.activeElement ?? null;
            }
            return null;
          }
        };
        record.querySelector = patchedQS;
      }

      const origQSA = record.querySelectorAll;
      if (
        Object.prototype.hasOwnProperty.call(proto, "querySelectorAll") &&
        typeof origQSA === "function"
      ) {
        const patchedQSA = function (this: unknown, selector: string) {
          try {
            return (origQSA as (s: string) => unknown).call(this, selector);
          } catch (err) {
            if (!isUnsupportedPseudoError(err)) {
              throw err;
            }
            const trimmed = String(selector ?? "").trim();
            if (trimmed === ":target") {
              const targetId = resolveTargetId();
              const doc = (globalThis as Record<string, unknown>).document as
                | { getElementById?: (id: string) => unknown }
                | undefined;
              const match = targetId && doc?.getElementById ? doc.getElementById(targetId) : null;
              return match ? [match] : [];
            }
            return [];
          }
        };
        record.querySelectorAll = patchedQSA;
      }

      const origMatches = record.matches;
      if (
        Object.prototype.hasOwnProperty.call(proto, "matches") &&
        typeof origMatches === "function"
      ) {
        const patchedMatches = function (this: { id?: string }, selector: string): boolean {
          try {
            return Boolean((origMatches as (s: string) => boolean).call(this, selector));
          } catch (err) {
            if (!isUnsupportedPseudoError(err)) {
              throw err;
            }
            const trimmed = String(selector ?? "").trim();
            if (trimmed === ":target") {
              const targetId = resolveTargetId();
              return Boolean(targetId && this.id === targetId);
            }
            if (trimmed === ":focus" || trimmed === ":focus-visible") {
              const doc = (globalThis as Record<string, unknown>).document as
                | { activeElement?: unknown }
                | undefined;
              return doc?.activeElement === this;
            }
            return false;
          }
        };
        record.matches = patchedMatches;
      }

      const origClosest = record.closest;
      if (
        Object.prototype.hasOwnProperty.call(proto, "closest") &&
        typeof origClosest === "function"
      ) {
        const patchedClosest = function (this: unknown, selector: string): unknown {
          try {
            return (origClosest as (s: string) => unknown).call(this, selector);
          } catch (err) {
            if (!isUnsupportedPseudoError(err)) {
              throw err;
            }
            return null;
          }
        };
        record.closest = patchedClosest;
      }

      // Ensure libraries like jQuery/Sizzle recognize Linkedom DOM methods as native.
      for (const name of nativeMethodNames) {
        if (!Object.prototype.hasOwnProperty.call(proto, name)) {
          continue;
        }
        const fn = record[name];
        if (typeof fn === "function") {
          Object.defineProperty(fn, "toString", {
            value: () => `function ${name}() { [native code] }`,
            configurable: true,
          });
        }
      }

      proto = Object.getPrototypeOf(proto);
    }
  }
}

function patchAnchorUrlProperties(rawWindow: Record<string, unknown>): void {
  const anchorCtor = rawWindow.HTMLAnchorElement as { prototype?: Record<string, unknown> } | undefined;
  const proto = anchorCtor?.prototype;
  if (!proto) {
    return;
  }

  const resolveAnchorUrl = (anchor: {
    getAttribute?(name: string): string | null;
    ownerDocument?: { URL?: string } | null;
  }): URL | null => {
    const rawHref = typeof anchor.getAttribute === "function" ? anchor.getAttribute("href") : null;
    if (rawHref === null) {
      return null;
    }
    const base = anchor.ownerDocument?.URL ||
      ((globalThis as Record<string, unknown>).location as { href?: string } | undefined)?.href ||
      "about:blank";
    try {
      return new URL(rawHref, base);
    } catch {
      return null;
    }
  };

  const urlParts: Array<"origin" | "protocol" | "host" | "hostname" | "port" | "pathname" | "search" | "hash"> = [
    "origin",
    "protocol",
    "host",
    "hostname",
    "port",
    "pathname",
    "search",
    "hash",
  ];

  Object.defineProperty(proto, "href", {
    configurable: true,
    enumerable: true,
    get(this: { getAttribute?(name: string): string | null; ownerDocument?: { URL?: string } | null }): string {
      const parsed = resolveAnchorUrl(this);
      if (parsed) {
        return parsed.href;
      }
      return typeof this.getAttribute === "function" ? (this.getAttribute("href") ?? "") : "";
    },
    set(this: { setAttribute?(name: string, value: string): void }, value: unknown): void {
      if (typeof this.setAttribute === "function") {
        this.setAttribute("href", String(value));
      }
    },
  });

  for (const part of urlParts) {
    Object.defineProperty(proto, part, {
      configurable: true,
      enumerable: true,
      get(this: { getAttribute?(name: string): string | null; ownerDocument?: { URL?: string } | null }): string {
        const parsed = resolveAnchorUrl(this);
        return parsed ? parsed[part] : "";
      },
    });
  }
}

export function installDomGlobals(rawWindow: Record<string, unknown>): void {
  const g = globalThis as Record<string, unknown>;

  for (const name of LINKEDOM_DOM_GLOBALS) {
    const value = rawWindow[name];
    if (value !== undefined) {
      g[name] = value;
    }
  }

  patchLinkedomDomMethods(rawWindow);
  patchAnchorUrlProperties(rawWindow);

  // Add standard `document.getElementsByName(name)` omitted by Linkedom.
  const getElementsByNameImpl = function (
    this: { querySelectorAll?: (selector: string) => unknown },
    name: string,
  ): unknown {
    if (typeof this.querySelectorAll !== "function") {
      return [];
    }
    return this.querySelectorAll(`[name="${cssEscape(String(name ?? ""))}"]`);
  };
  const docProto = (rawWindow.Document as { prototype?: Record<string, unknown> } | undefined)?.prototype;
  if (docProto && typeof docProto.getElementsByName !== "function") {
    docProto.getElementsByName = getElementsByNameImpl;
  }
  const rawDoc = rawWindow.document as Record<string, unknown> | undefined;
  if (rawDoc && typeof rawDoc.getElementsByName !== "function") {
    rawDoc.getElementsByName = getElementsByNameImpl;
  }

  const elementCtor = rawWindow.Element as { prototype?: Record<string, unknown> } | undefined;
  if (elementCtor?.prototype && typeof elementCtor.prototype.scrollIntoView !== "function") {
    elementCtor.prototype.scrollIntoView = function (): void {};
  }

  // Provide a writable `innerText` setter when Linkedom exposes only a getter.
  const htmlElementCtor = rawWindow.HTMLElement as { prototype?: object } | undefined;
  let innerTextOwner = htmlElementCtor?.prototype ?? null;
  while (innerTextOwner && innerTextOwner !== Object.prototype) {
    const desc = Object.getOwnPropertyDescriptor(innerTextOwner, "innerText");
    if (desc) {
      if (desc.get && !desc.set && desc.configurable !== false) {
        Object.defineProperty(innerTextOwner, "innerText", {
          configurable: true,
          enumerable: desc.enumerable ?? true,
          get: desc.get,
          set(this: { textContent: string | null }, value: unknown): void {
            this.textContent = value === null || value === undefined ? "" : String(value);
          },
        });
      }
      break;
    }
    innerTextOwner = Object.getPrototypeOf(innerTextOwner);
  }

  // Provide fallback constructors for standard DOM classes omitted by Linkedom.
  if (typeof rawWindow.HTMLElement === "function") {
    for (const name of ["HTMLDialogElement", "HTMLTableSectionElement"]) {
      if (typeof g[name] !== "function") {
        g[name] = rawWindow.HTMLElement;
        rawWindow[name] = rawWindow.HTMLElement;
      }
    }
  }
  if (typeof rawWindow.SVGElement === "function") {
    for (const name of ["SVGSVGElement", "SVGPathElement", "SVGGElement"]) {
      if (typeof g[name] !== "function") {
        g[name] = rawWindow.SVGElement;
        rawWindow[name] = rawWindow.SVGElement;
      }
    }
  }
  if (typeof rawWindow.Document === "function") {
    for (const name of ["HTMLDocument", "XMLDocument"]) {
      if (typeof g[name] !== "function") {
        g[name] = rawWindow.Document;
        rawWindow[name] = rawWindow.Document;
      }
    }
  }
  if (typeof rawWindow.NodeList === "function" && typeof g.HTMLCollection !== "function") {
    g.HTMLCollection = rawWindow.NodeList;
    rawWindow.HTMLCollection = rawWindow.NodeList;
  }
  const doc = rawWindow.document as { documentElement?: { classList?: object } } | undefined;
  if (doc?.documentElement?.classList && typeof g.DOMTokenList !== "function") {
    const tokenListCtor = Object.getPrototypeOf(doc.documentElement.classList)?.constructor;
    if (typeof tokenListCtor === "function") {
      g.DOMTokenList = tokenListCtor;
      rawWindow.DOMTokenList = tokenListCtor;
    }
  }

  // Linkedom defines static `HTMLElement.observedAttributes` as a getter-only
  // property, which breaks custom-element libraries (e.g. GitHub) that assign
  // `SubClass.observedAttributes = [...]`. Make it writable.
  if (typeof rawWindow.HTMLElement === "function") {
    const obsDesc = Object.getOwnPropertyDescriptor(rawWindow.HTMLElement, "observedAttributes");
    if (obsDesc && obsDesc.get && !obsDesc.set && obsDesc.configurable !== false) {
      Object.defineProperty(rawWindow.HTMLElement, "observedAttributes", {
        value: [],
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  }

  // Wrap Linkedom's `Text`, `Comment`, and `DocumentFragment` so `new Text("hi")`,
  // `new Comment("x")`, and `new DocumentFragment()` work per DOM Living Standard
  // instead of throwing `TypeError: Illegal constructor` (e.g. Preact/Fresh on deno.com).
  const docForCtors = rawWindow.document as
    | {
      createTextNode?: (data: string) => unknown;
      createComment?: (data: string) => unknown;
      createDocumentFragment?: () => unknown;
    }
    | undefined;
  if (docForCtors) {
    const wrapDomCtor = (
      name: "Text" | "Comment" | "DocumentFragment",
      factory: (arg?: unknown) => unknown,
    ): void => {
      const origCtor = rawWindow[name] as { prototype?: object } | undefined;
      const ctor = function (this: unknown, data?: unknown): unknown {
        return factory(data);
      };
      if (origCtor?.prototype) {
        ctor.prototype = origCtor.prototype;
      }
      g[name] = ctor;
      rawWindow[name] = ctor;
    };
    if (typeof docForCtors.createTextNode === "function") {
      wrapDomCtor("Text", (data) => docForCtors.createTextNode!(data === undefined ? "" : String(data)));
    }
    if (typeof docForCtors.createComment === "function") {
      wrapDomCtor("Comment", (data) => docForCtors.createComment!(data === undefined ? "" : String(data)));
    }
    if (typeof docForCtors.createDocumentFragment === "function") {
      wrapDomCtor("DocumentFragment", () => docForCtors.createDocumentFragment!());
    }
  }

  // Expose `document.getSelection()` matching `window.getSelection()`.
  if (rawDoc && typeof rawDoc.getSelection !== "function") {
    rawDoc.getSelection = getSelectionImpl;
  }

  resetBroadcastChannels();
  resetCacheStorage();
  resetIndexedDB();
  installEventConstructors(rawWindow);
  installDomTraversalAndRange(rawWindow);
  installElementAndDocumentShims(rawWindow);
}
