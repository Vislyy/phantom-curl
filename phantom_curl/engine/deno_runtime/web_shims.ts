/**
 * Extended Browser & Web API Shims for PhantomCurl Deno Runtime
 *
 * Covers high-frequency browser APIs used by modern SPA frameworks, UI
 * libraries, and analytics scripts:
 * - `DOMRect`, `DOMRectReadOnly`, `DOMMatrix`, `DOMMatrixReadOnly`, `Path2D`
 * - Element geometry (`getBoundingClientRect`, `getClientRects`, `offset*`,
 *   `client*`, `scroll*`, `checkVisibility`, `animate`, `focus`/`blur`)
 * - `document` metadata (`activeElement`, `hasFocus`, `visibilityState`,
 *   `hidden`, `scrollingElement`, `fonts`, `styleSheets`, `adoptedStyleSheets`)
 * - `CSSStyleSheet` constructable stylesheets
 * - `HTMLCanvasElement` (2D / WebGL / `toDataURL` / `toBlob`), `HTMLMediaElement`,
 *   `HTMLDialogElement`, form validation (`checkValidity`, `validity`, `reset`),
 *   and `SVGElement` (`getBBox`, `getComputedTextLength`, `getScreenCTM`)
 * - `PerformanceObserver` + `performance.getEntries*`
 * - `BroadcastChannel`, `window.postMessage`, `visualViewport`,
 *   `screen.orientation`, and `navigator` enrichments
 */

// @ts-ignore
import { parseHTML } from "linkedom";

interface StyleLike {
  getPropertyValue?(name: string): string;
  [key: string]: unknown;
}

interface ElementLike {
  nodeType?: number;
  tagName?: string;
  isConnected?: boolean;
  parentNode?: unknown;
  parentElement?: ElementLike | null;
  ownerDocument?: DocumentLike | null;
  style?: StyleLike;
  textContent?: string | null;
  value?: string;
  defaultValue?: string;
  checked?: boolean;
  hasAttribute?(name: string): boolean;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  removeAttribute?(name: string): void;
  querySelectorAll?(selector: string): Iterable<ElementLike>;
  dispatchEvent?(event: Event): boolean;
  getBoundingClientRect?(): PhantomDOMRect;
}

interface DocumentLike {
  documentElement?: ElementLike | null;
  body?: ElementLike | null;
  querySelectorAll?(selector: string): Iterable<ElementLike>;
  createElement?(tag: string): ElementLike;
  [key: string]: unknown;
}

const TRANSPARENT_1X1_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

export class PhantomDOMRectReadOnly {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;

  constructor(x = 0, y = 0, width = 0, height = 0) {
    this.x = Number(x) || 0;
    this.y = Number(y) || 0;
    this.width = Number(width) || 0;
    this.height = Number(height) || 0;
    this.top = this.height < 0 ? this.y + this.height : this.y;
    this.bottom = this.height < 0 ? this.y : this.y + this.height;
    this.left = this.width < 0 ? this.x + this.width : this.x;
    this.right = this.width < 0 ? this.x : this.x + this.width;
  }

  static fromRect(other?: { x?: number; y?: number; width?: number; height?: number }): PhantomDOMRectReadOnly {
    return new PhantomDOMRectReadOnly(other?.x ?? 0, other?.y ?? 0, other?.width ?? 0, other?.height ?? 0);
  }

  toJSON(): Record<string, number> {
    return {
      x: this.x,
      y: this.y,
      width: this.width,
      height: this.height,
      top: this.top,
      left: this.left,
      bottom: this.bottom,
      right: this.right,
    };
  }
}

export class PhantomDOMRect extends PhantomDOMRectReadOnly {
  declare x: number;
  declare y: number;
  declare width: number;
  declare height: number;

  constructor(x = 0, y = 0, width = 0, height = 0) {
    super(x, y, width, height);
  }

  static override fromRect(other?: { x?: number; y?: number; width?: number; height?: number }): PhantomDOMRect {
    return new PhantomDOMRect(other?.x ?? 0, other?.y ?? 0, other?.width ?? 0, other?.height ?? 0);
  }
}

class PhantomDOMMatrixReadOnly {
  a = 1;
  b = 0;
  c = 0;
  d = 1;
  e = 0;
  f = 0;
  m11 = 1;
  m12 = 0;
  m13 = 0;
  m14 = 0;
  m21 = 0;
  m22 = 1;
  m23 = 0;
  m24 = 0;
  m31 = 0;
  m32 = 0;
  m33 = 1;
  m34 = 0;
  m41 = 0;
  m42 = 0;
  m43 = 0;
  m44 = 1;
  is2D = true;
  isIdentity = true;

  constructor(init?: string | number[]) {
    if (Array.isArray(init) && init.length >= 6) {
      [this.a, this.b, this.c, this.d, this.e, this.f] = init.map((n) => Number(n) || 0);
      this.m11 = this.a;
      this.m12 = this.b;
      this.m21 = this.c;
      this.m22 = this.d;
      this.m41 = this.e;
      this.m42 = this.f;
      this.isIdentity =
        this.a === 1 && this.b === 0 && this.c === 0 && this.d === 1 && this.e === 0 && this.f === 0;
    }
  }

  translate(tx = 0, ty = 0): PhantomDOMMatrix {
    return new PhantomDOMMatrix([this.a, this.b, this.c, this.d, this.e + tx, this.f + ty]);
  }

  scale(scaleX = 1, scaleY = scaleX): PhantomDOMMatrix {
    return new PhantomDOMMatrix([this.a * scaleX, this.b, this.c, this.d * scaleY, this.e, this.f]);
  }

  inverse(): PhantomDOMMatrix {
    return new PhantomDOMMatrix();
  }

  multiply(): PhantomDOMMatrix {
    return new PhantomDOMMatrix([this.a, this.b, this.c, this.d, this.e, this.f]);
  }

  transformPoint(point?: { x?: number; y?: number; z?: number; w?: number }): Record<string, number> {
    const x = point?.x ?? 0;
    const y = point?.y ?? 0;
    return {
      x: this.a * x + this.c * y + this.e,
      y: this.b * x + this.d * y + this.f,
      z: point?.z ?? 0,
      w: point?.w ?? 1,
    };
  }

  toString(): string {
    return `matrix(${this.a}, ${this.b}, ${this.c}, ${this.d}, ${this.e}, ${this.f})`;
  }
}

class PhantomDOMMatrix extends PhantomDOMMatrixReadOnly {}

class PhantomPath2D {
  addPath(): void {}
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  bezierCurveTo(): void {}
  quadraticCurveTo(): void {}
  arc(): void {}
  arcTo(): void {}
  ellipse(): void {}
  rect(): void {}
  roundRect(): void {}
}

class PhantomCSSStyleSheet {
  readonly cssRules: Array<{ cssText: string }> = [];
  readonly rules: Array<{ cssText: string }> = this.cssRules;
  disabled = false;
  href: string | null = null;
  readonly media = { mediaText: "", length: 0, appendMedium() {}, deleteMedium() {} };
  ownerNode: unknown = null;

  constructor(options?: { media?: string; disabled?: boolean; baseURL?: string }) {
    if (options?.media) {
      this.media.mediaText = String(options.media);
    }
    if (options?.disabled !== undefined) {
      this.disabled = Boolean(options.disabled);
    }
  }

  insertRule(rule: string, index = 0): number {
    const idx = Math.max(0, Math.min(this.cssRules.length, Number(index) || 0));
    this.cssRules.splice(idx, 0, { cssText: String(rule) });
    return idx;
  }

  deleteRule(index: number): void {
    const idx = Number(index);
    if (Number.isInteger(idx) && idx >= 0 && idx < this.cssRules.length) {
      this.cssRules.splice(idx, 1);
    }
  }

  replaceSync(text: string): void {
    this.cssRules.length = 0;
    const trimmed = String(text ?? "").trim();
    if (trimmed) {
      this.cssRules.push({ cssText: trimmed });
    }
  }

  replace(text: string): Promise<PhantomCSSStyleSheet> {
    this.replaceSync(text);
    return Promise.resolve(this);
  }
}

class PhantomPerformanceObserver {
  static readonly supportedEntryTypes = Object.freeze([
    "navigation",
    "resource",
    "mark",
    "measure",
    "paint",
    "first-input",
    "largest-contentful-paint",
    "layout-shift",
    "longtask",
  ]);

  private readonly _callback: unknown;
  private _records: unknown[] = [];

  constructor(callback: unknown) {
    if (typeof callback !== "function") {
      throw new TypeError("PerformanceObserver callback must be a function");
    }
    this._callback = callback;
  }

  observe(_options?: Record<string, unknown>): void {
    // Spec-shaped no-op; avoids throwing in web-vitals / Sentry / Next.js.
    void this._callback;
  }

  disconnect(): void {
    this._records = [];
  }

  takeRecords(): unknown[] {
    const out = this._records;
    this._records = [];
    return out;
  }
}

const broadcastChannelsByName = new Map<string, Set<PhantomBroadcastChannel>>();

class PhantomBroadcastChannel {
  readonly name: string;
  onmessage: ((event: Event) => void) | null = null;
  onmessageerror: ((event: Event) => void) | null = null;
  private readonly _listeners = new Map<string, Set<(event: Event) => void>>();
  private _closed = false;

  constructor(name: string) {
    this.name = String(name);
    let peers = broadcastChannelsByName.get(this.name);
    if (!peers) {
      peers = new Set();
      broadcastChannelsByName.set(this.name, peers);
    }
    peers.add(this);
  }

  addEventListener(type: string, listener: unknown): void {
    if (typeof listener !== "function") {
      return;
    }
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(listener as (event: Event) => void);
  }

  removeEventListener(type: string, listener: unknown): void {
    this._listeners.get(type)?.delete(listener as (event: Event) => void);
  }

  dispatchEvent(event: Event): boolean {
    if (this._closed) {
      return false;
    }
    if (event.type === "message" && typeof this.onmessage === "function") {
      this.onmessage(event);
    }
    const listeners = this._listeners.get(event.type);
    if (listeners) {
      for (const fn of Array.from(listeners)) {
        fn.call(this, event);
      }
    }
    return true;
  }

  postMessage(message: unknown): void {
    if (this._closed) {
      throw new DOMException("Channel is closed", "InvalidStateError");
    }
    const peers = broadcastChannelsByName.get(this.name);
    if (!peers || peers.size <= 1) {
      return;
    }
    let cloned = message;
    try {
      cloned = structuredClone(message);
    } catch {
      // Fall back to direct reference if non-cloneable.
    }
    const g = globalThis as Record<string, unknown>;
    const origin = (g.location as { origin?: string } | undefined)?.origin ?? "";
    const MessageEventCtor = g.MessageEvent as
      | (new (type: string, init?: Record<string, unknown>) => Event)
      | undefined;
    const setTimeoutFn = g.setTimeout as ((fn: () => void, ms: number) => number) | undefined;

    for (const peer of Array.from(peers)) {
      if (peer === this || peer._closed) {
        continue;
      }
      const deliver = (): void => {
        if (peer._closed) {
          return;
        }
        const ev = typeof MessageEventCtor === "function"
          ? new MessageEventCtor("message", { data: cloned, origin })
          : Object.assign(new Event("message"), { data: cloned, origin });
        peer.dispatchEvent(ev);
      };
      if (typeof setTimeoutFn === "function") {
        setTimeoutFn(deliver, 0);
      } else {
        queueMicrotask(deliver);
      }
    }
  }

  close(): void {
    this._closed = true;
    const peers = broadcastChannelsByName.get(this.name);
    if (peers) {
      peers.delete(this);
      if (peers.size === 0) {
        broadcastChannelsByName.delete(this.name);
      }
    }
  }
}

export function resetBroadcastChannels(): void {
  for (const peers of broadcastChannelsByName.values()) {
    for (const ch of peers) {
      ch.close();
    }
  }
  broadcastChannelsByName.clear();
}

function getViewportSize(): { width: number; height: number } {
  const g = globalThis as Record<string, unknown>;
  return {
    width: typeof g.innerWidth === "number" ? g.innerWidth : 1920,
    height: typeof g.innerHeight === "number" ? g.innerHeight : 1080,
  };
}

function parsePx(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw !== "string") {
    return null;
  }
  const match = raw.trim().match(/^(-?\d+(?:\.\d+)?)(?:px)?$/i);
  return match ? Number(match[1]) : null;
}

function isElementHidden(el: ElementLike): boolean {
  if (typeof el.hasAttribute === "function" && el.hasAttribute("hidden")) {
    return true;
  }
  const tag = String(el.tagName ?? "").toUpperCase();
  if (
    tag === "HEAD" ||
    tag === "META" ||
    tag === "LINK" ||
    tag === "STYLE" ||
    tag === "SCRIPT" ||
    tag === "TITLE" ||
    tag === "TEMPLATE" ||
    tag === "NOSCRIPT"
  ) {
    return true;
  }
  const display = el.style && typeof el.style.getPropertyValue === "function"
    ? el.style.getPropertyValue("display")
    : (el.style?.display as string | undefined);
  return typeof display === "string" && display.trim().toLowerCase() === "none";
}

function isConnectedElement(el: ElementLike): boolean {
  if (el.isConnected === true) {
    return true;
  }
  const doc = el.ownerDocument ?? ((globalThis as Record<string, unknown>).document as DocumentLike | undefined);
  if (!doc) {
    return false;
  }
  let cur: unknown = el;
  let hops = 0;
  while (cur && typeof cur === "object" && hops < 512) {
    if (cur === doc || cur === doc.documentElement || cur === doc.body) {
      return true;
    }
    cur = (cur as ElementLike).parentNode;
    hops++;
  }
  return false;
}

function computeElementBox(el: ElementLike): { x: number; y: number; width: number; height: number } {
  const tag = String(el.tagName ?? "").toUpperCase();
  const vp = getViewportSize();
  if (tag === "HTML" || tag === "BODY") {
    return { x: 0, y: 0, width: vp.width, height: vp.height };
  }
  if (isElementHidden(el) || !isConnectedElement(el)) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  const readStyle = (prop: string): string => {
    if (!el.style) {
      return "";
    }
    if (typeof el.style.getPropertyValue === "function") {
      const v = el.style.getPropertyValue(prop);
      if (v) {
        return v;
      }
    }
    const direct = el.style[prop];
    return typeof direct === "string" ? direct : "";
  };

  const x = parsePx(readStyle("left")) ?? 0;
  const y = parsePx(readStyle("top")) ?? 0;
  const width =
    parsePx(readStyle("width")) ??
    parsePx(el.getAttribute?.("width")) ??
    100;
  const height =
    parsePx(readStyle("height")) ??
    parsePx(el.getAttribute?.("height")) ??
    20;

  return { x, y, width: Math.max(0, width), height: Math.max(0, height) };
}

function createCanvas2DContextStub(canvas: ElementLike): Record<string, unknown> {
  const noop = () => {};
  const gradientStub = { addColorStop: noop };
  const ctx: Record<string, unknown> = {
    canvas,
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 10,
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    direction: "ltr",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    shadowBlur: 0,
    shadowColor: "rgba(0, 0, 0, 0)",
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    imageSmoothingEnabled: true,
    save: noop,
    restore: noop,
    scale: noop,
    rotate: noop,
    translate: noop,
    transform: noop,
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => new PhantomDOMMatrix(),
    createLinearGradient: () => gradientStub,
    createRadialGradient: () => gradientStub,
    createConicGradient: () => gradientStub,
    createPattern: () => ({ setTransform: noop }),
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    isPointInPath: () => false,
    isPointInStroke: () => false,
    fillText: noop,
    strokeText: noop,
    measureText(text: unknown) {
      const width = String(text ?? "").length * 8;
      return {
        width,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: width,
        actualBoundingBoxAscent: 10,
        actualBoundingBoxDescent: 2,
        fontBoundingBoxAscent: 12,
        fontBoundingBoxDescent: 3,
      };
    },
    drawImage: noop,
    createImageData(sw: number, sh?: number) {
      const w = Math.max(1, Math.trunc(Number(sw) || 1));
      const h = Math.max(1, Math.trunc(Number(sh ?? sw) || 1));
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    getImageData(_sx: number, _sy: number, sw: number, sh: number) {
      const w = Math.max(1, Math.trunc(Number(sw) || 1));
      const h = Math.max(1, Math.trunc(Number(sh) || 1));
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData: noop,
    setLineDash: noop,
    getLineDash: () => [],
    getContextAttributes: () => ({ alpha: true, desynchronized: false, colorSpace: "srgb" }),
  };
  return ctx;
}

function createWebGLContextStub(canvas: ElementLike): Record<string, unknown> {
  const noop = () => {};
  return {
    canvas,
    drawingBufferWidth: parsePx(canvas.getAttribute?.("width")) ?? 300,
    drawingBufferHeight: parsePx(canvas.getAttribute?.("height")) ?? 150,
    VENDOR: 0x1f00,
    RENDERER: 0x1f01,
    VERSION: 0x1f02,
    SHADING_LANGUAGE_VERSION: 0x8b8c,
    UNMASKED_VENDOR_WEBGL: 0x9245,
    UNMASKED_RENDERER_WEBGL: 0x9246,
    MAX_TEXTURE_SIZE: 0x0d33,
    getParameter(param: number): unknown {
      switch (param) {
        case 0x1f00:
        case 0x9245:
          return "Google Inc. (Intel)";
        case 0x1f01:
        case 0x9246:
          return "ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0 ps_5_0)";
        case 0x1f02:
          return "WebGL 1.0 (OpenGL ES 2.0 Chromium)";
        case 0x8b8c:
          return "WebGL GLSL ES 1.0 (OpenGL ES GLSL ES 1.0 Chromium)";
        case 0x0d33:
          return 16384;
        default:
          return 0;
      }
    },
    getExtension(name: string): unknown {
      if (name === "WEBGL_debug_renderer_info") {
        return { UNMASKED_VENDOR_WEBGL: 0x9245, UNMASKED_RENDERER_WEBGL: 0x9246 };
      }
      return null;
    },
    getSupportedExtensions: () => ["WEBGL_debug_renderer_info"],
    getContextAttributes: () => ({ alpha: true, antialias: true, depth: true, stencil: false }),
    createShader: () => ({}),
    shaderSource: noop,
    compileShader: noop,
    getShaderParameter: () => true,
    createProgram: () => ({}),
    attachShader: noop,
    linkProgram: noop,
    getProgramParameter: () => true,
    useProgram: noop,
    createBuffer: () => ({}),
    bindBuffer: noop,
    bufferData: noop,
    enableVertexAttribArray: noop,
    vertexAttribPointer: noop,
    getAttribLocation: () => 0,
    getUniformLocation: () => ({}),
    viewport: noop,
    clearColor: noop,
    clear: noop,
    drawArrays: noop,
    deleteShader: noop,
    deleteProgram: noop,
    deleteBuffer: noop,
    isContextLost: () => false,
  };
}

function createAnimationStub(): Record<string, unknown> {
  const listeners = new Map<string, Set<() => void>>();
  let resolveFinished!: (anim: Record<string, unknown>) => void;
  const finished = new Promise<Record<string, unknown>>((resolve) => {
    resolveFinished = resolve;
  });

  const anim: Record<string, unknown> = {
    playState: "finished",
    currentTime: 0,
    startTime: 0,
    playbackRate: 1,
    pending: false,
    id: "",
    onfinish: null as (() => void) | null,
    oncancel: null as (() => void) | null,
    finished,
    ready: Promise.resolve(),
    play() {
      anim.playState = "running";
    },
    pause() {
      anim.playState = "paused";
    },
    cancel() {
      anim.playState = "idle";
      if (typeof anim.oncancel === "function") {
        (anim.oncancel as () => void)();
      }
    },
    finish() {
      anim.playState = "finished";
      if (typeof anim.onfinish === "function") {
        (anim.onfinish as () => void)();
      }
      for (const fn of listeners.get("finish") ?? []) {
        fn();
      }
    },
    reverse() {},
    commitStyles() {},
    persist() {},
    addEventListener(type: string, fn: unknown) {
      if (typeof fn === "function") {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn as () => void);
      }
    },
    removeEventListener(type: string, fn: unknown) {
      listeners.get(type)?.delete(fn as () => void);
    },
  };

  queueMicrotask(() => {
    resolveFinished(anim);
    if (typeof anim.onfinish === "function") {
      try {
        (anim.onfinish as () => void)();
      } catch {
        // Ignore callback errors.
      }
    }
    for (const fn of listeners.get("finish") ?? []) {
      try {
        fn();
      } catch {
        // Ignore listener errors.
      }
    }
  });

  return anim;
}

export function installWebShims(): void {
  const g = globalThis as Record<string, unknown>;

  g.DOMRectReadOnly = PhantomDOMRectReadOnly;
  g.DOMRect = PhantomDOMRect;
  g.DOMMatrixReadOnly = PhantomDOMMatrixReadOnly;
  g.DOMMatrix = PhantomDOMMatrix;
  g.Path2D = PhantomPath2D;
  g.CSSStyleSheet = PhantomCSSStyleSheet;
  g.PerformanceObserver = PhantomPerformanceObserver;
  g.BroadcastChannel = PhantomBroadcastChannel;

  // `visualViewport`
  const vpListeners = new Map<string, Set<() => void>>();
  g.visualViewport = {
    get width(): number {
      return getViewportSize().width;
    },
    get height(): number {
      return getViewportSize().height;
    },
    offsetLeft: 0,
    offsetTop: 0,
    pageLeft: 0,
    pageTop: 0,
    scale: 1,
    onresize: null,
    onscroll: null,
    addEventListener(type: string, fn: unknown): void {
      if (typeof fn === "function") {
        let set = vpListeners.get(type);
        if (!set) {
          set = new Set();
          vpListeners.set(type, set);
        }
        set.add(fn as () => void);
      }
    },
    removeEventListener(type: string, fn: unknown): void {
      vpListeners.get(type)?.delete(fn as () => void);
    },
  };

  // `screen.orientation`
  const screenObj = g.screen as Record<string, unknown> | undefined;
  if (screenObj && !("orientation" in screenObj)) {
    screenObj.orientation = {
      type: "landscape-primary",
      angle: 0,
      onchange: null,
      lock: () => Promise.resolve(),
      unlock: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  }

  // `navigator` enrichments
  const nav = g.navigator as Record<string, unknown> | undefined;
  if (nav) {
    const defineNav = (name: string, value: unknown): void => {
      try {
        Object.defineProperty(nav, name, {
          value,
          configurable: true,
          enumerable: true,
          writable: true,
        });
      } catch {
        // Ignore read-only host navigator properties.
      }
    };

    defineNav("vendor", "Google Inc.");
    defineNav("deviceMemory", 8);
    defineNav("pdfViewerEnabled", true);
    defineNav("doNotTrack", null);
    defineNav("connection", {
      effectiveType: "4g",
      type: "wifi",
      rtt: 50,
      downlink: 10,
      saveData: false,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    defineNav("sendBeacon", (url: unknown, _data?: unknown): boolean => {
      return typeof url === "string" && url.trim().length > 0;
    });
    let clipboardText = "";
    defineNav("clipboard", {
      readText: () => Promise.resolve(clipboardText),
      writeText: (text: unknown) => {
        clipboardText = String(text ?? "");
        return Promise.resolve();
      },
      read: () => Promise.resolve([]),
      write: () => Promise.resolve(),
    });
    defineNav("permissions", {
      query: (_desc?: unknown) =>
        Promise.resolve({
          state: "prompt",
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
    });
    defineNav("mediaDevices", {
      enumerateDevices: () => Promise.resolve([]),
      getUserMedia: () => Promise.reject(new DOMException("Requested device not found", "NotFoundError")),
      getDisplayMedia: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    const uaBrands = [
      { brand: "Google Chrome", version: "131" },
      { brand: "Chromium", version: "131" },
      { brand: "Not_A Brand", version: "24" },
    ];
    defineNav("userAgentData", {
      brands: uaBrands,
      mobile: false,
      platform: "Windows",
      getHighEntropyValues: (hints: string[] = []) => {
        const all: Record<string, unknown> = {
          architecture: "x86",
          bitness: "64",
          brands: uaBrands,
          fullVersionList: [
            { brand: "Google Chrome", version: "131.0.0.0" },
            { brand: "Chromium", version: "131.0.0.0" },
          ],
          mobile: false,
          model: "",
          platform: "Windows",
          platformVersion: "15.0.0",
          uaFullVersion: "131.0.0.0",
        };
        const out: Record<string, unknown> = { brands: uaBrands, mobile: false, platform: "Windows" };
        for (const hint of hints) {
          if (hint in all) {
            out[hint] = all[hint];
          }
        }
        return Promise.resolve(out);
      },
      toJSON() {
        return { brands: uaBrands, mobile: false, platform: "Windows" };
      },
    });
  }

  // `performance.getEntriesByType("navigation")` enhancement
  const perf = g.performance as Record<string, unknown> | undefined;
  if (perf) {
    const origGetEntriesByType = typeof perf.getEntriesByType === "function"
      ? (perf.getEntriesByType as (type: string) => unknown[]).bind(perf)
      : null;
    const origGetEntries = typeof perf.getEntries === "function"
      ? (perf.getEntries as () => unknown[]).bind(perf)
      : null;
    const origGetEntriesByName = typeof perf.getEntriesByName === "function"
      ? (perf.getEntriesByName as (name: string, type?: string) => unknown[]).bind(perf)
      : null;

    const makeNavEntry = (): Record<string, unknown> => ({
      name: (g.location as { href?: string } | undefined)?.href ?? "about:blank",
      entryType: "navigation",
      startTime: 0,
      duration: 1,
      initiatorType: "navigation",
      type: "navigate",
      redirectCount: 0,
      fetchStart: 0,
      domainLookupStart: 0,
      domainLookupEnd: 0,
      connectStart: 0,
      connectEnd: 0,
      requestStart: 0,
      responseStart: 0,
      responseEnd: 1,
      domInteractive: 1,
      domContentLoadedEventStart: 1,
      domContentLoadedEventEnd: 1,
      domComplete: 1,
      loadEventStart: 1,
      loadEventEnd: 1,
      transferSize: 0,
      encodedBodySize: 0,
      decodedBodySize: 0,
      toJSON() {
        return { name: this.name, entryType: "navigation", startTime: 0, duration: 1, type: "navigate" };
      },
    });

    perf.getEntriesByType = (type: string): unknown[] => {
      const existing = origGetEntriesByType ? origGetEntriesByType(type) : [];
      if (type === "navigation" && existing.length === 0) {
        return [makeNavEntry()];
      }
      return existing;
    };

    perf.getEntries = (): unknown[] => {
      const existing = origGetEntries ? origGetEntries() : [];
      const hasNav = existing.some((e) => (e as { entryType?: string })?.entryType === "navigation");
      return hasNav ? existing : [makeNavEntry(), ...existing];
    };

    perf.getEntriesByName = (name: string, type?: string): unknown[] => {
      return origGetEntriesByName ? origGetEntriesByName(name, type) : [];
    };
  }
}

export function installElementAndDocumentShims(rawWindow: Record<string, unknown>): void {
  const g = globalThis as Record<string, unknown>;
  // Install `window.postMessage` inside `initDOM` (AFTER `worker.ts` has bound
  // its internal `postToSupervisor` IPC handle on the WorkerGlobalScope).
  const windowPostMessage = function (message: unknown, _targetOrigin?: string): void {
    const win = g.window as { dispatchEvent?: (event: Event) => boolean } | undefined;
    if (!win?.dispatchEvent) {
      return;
    }
    const origin = (g.location as { origin?: string } | undefined)?.origin ?? "";
    const MessageEventCtor = g.MessageEvent as
      | (new (type: string, init?: Record<string, unknown>) => Event)
      | undefined;
    const setTimeoutFn = g.setTimeout as ((fn: () => void, ms: number) => number) | undefined;
    const dispatch = (): void => {
      const ev = typeof MessageEventCtor === "function"
        ? new MessageEventCtor("message", { data: message, origin, source: win })
        : Object.assign(new Event("message"), { data: message, origin, source: win });
      win.dispatchEvent?.(ev);
    };
    if (typeof setTimeoutFn === "function") {
      setTimeoutFn(dispatch, 0);
    } else {
      queueMicrotask(dispatch);
    }
  };
  g.postMessage = windowPostMessage;
  rawWindow.postMessage = windowPostMessage;

  // Standard window metadata & non-blocking browser action stubs
  if (!("name" in rawWindow)) rawWindow.name = "";
  if (!("closed" in rawWindow)) rawWindow.closed = false;
  if (!("length" in rawWindow)) rawWindow.length = 0;
  if (!("crossOriginIsolated" in rawWindow)) rawWindow.crossOriginIsolated = false;
  Object.defineProperty(rawWindow, "origin", {
    configurable: true,
    enumerable: true,
    get: () => ((g.location as { origin?: string } | undefined)?.origin ?? "null"),
  });
  Object.defineProperty(rawWindow, "isSecureContext", {
    configurable: true,
    enumerable: true,
    get: () => {
      const loc = g.location as { protocol?: string; hostname?: string } | undefined;
      return loc?.protocol === "https:" || loc?.hostname === "localhost" || loc?.hostname === "127.0.0.1";
    },
  });
  if (typeof rawWindow.open !== "function") rawWindow.open = () => null;
  if (typeof rawWindow.close !== "function") rawWindow.close = () => {};
  if (typeof rawWindow.focus !== "function") rawWindow.focus = () => {};
  if (typeof rawWindow.blur !== "function") rawWindow.blur = () => {};
  if (typeof rawWindow.print !== "function") rawWindow.print = () => {};
  if (typeof rawWindow.stop !== "function") rawWindow.stop = () => {};

  const doc = rawWindow.document as DocumentLike | undefined;
  const elemProto = (rawWindow.Element as { prototype?: Record<string, unknown> } | undefined)?.prototype;
  const htmlElemProto = (rawWindow.HTMLElement as { prototype?: Record<string, unknown> } | undefined)?.prototype;
  const svgElemProto = (rawWindow.SVGElement as { prototype?: Record<string, unknown> } | undefined)?.prototype;

  const elementScrollState = new WeakMap<object, { top: number; left: number }>();
  const customValidityMap = new WeakMap<object, string>();
  const styleSheetCache = new WeakMap<object, PhantomCSSStyleSheet>();
  let activeElement: ElementLike | null = null;

  const getScrollState = (el: object): { top: number; left: number } => {
    let state = elementScrollState.get(el);
    if (!state) {
      state = { top: 0, left: 0 };
      elementScrollState.set(el, state);
    }
    return state;
  };

  // --- Element.prototype geometry, scrolling, visibility, Web Animations ---
  if (elemProto) {
    // Override Linkedom's built-in all-zeros getBoundingClientRect stub.
    elemProto.getBoundingClientRect = function (this: ElementLike): PhantomDOMRect {
      const box = computeElementBox(this);
      return new PhantomDOMRect(box.x, box.y, box.width, box.height);
    };

    elemProto.getClientRects = function (this: ElementLike): PhantomDOMRect[] {
      const rect = this.getBoundingClientRect?.() ?? new PhantomDOMRect();
      return rect.width === 0 && rect.height === 0 ? [] : [rect];
    };

    if (typeof elemProto.checkVisibility !== "function") {
      elemProto.checkVisibility = function (this: ElementLike): boolean {
        return !isElementHidden(this) && isConnectedElement(this);
      };
    }

    if (typeof elemProto.animate !== "function") {
      elemProto.animate = function (): Record<string, unknown> {
        return createAnimationStub();
      };
    }

    if (typeof elemProto.setPointerCapture !== "function") {
      elemProto.setPointerCapture = () => {};
    }
    if (typeof elemProto.releasePointerCapture !== "function") {
      elemProto.releasePointerCapture = () => {};
    }
    if (typeof elemProto.hasPointerCapture !== "function") {
      elemProto.hasPointerCapture = () => false;
    }

    if (typeof elemProto.scrollTo !== "function") {
      elemProto.scrollTo = function (this: object, xOrOpts?: number | { left?: number; top?: number }, y?: number): void {
        const state = getScrollState(this);
        if (xOrOpts !== null && typeof xOrOpts === "object") {
          if (typeof xOrOpts.left === "number" && Number.isFinite(xOrOpts.left)) {
            state.left = Math.max(0, xOrOpts.left);
          }
          if (typeof xOrOpts.top === "number" && Number.isFinite(xOrOpts.top)) {
            state.top = Math.max(0, xOrOpts.top);
          }
          return;
        }
        if (typeof xOrOpts === "number" && Number.isFinite(xOrOpts)) {
          state.left = Math.max(0, xOrOpts);
        }
        if (typeof y === "number" && Number.isFinite(y)) {
          state.top = Math.max(0, y);
        }
      };
      elemProto.scroll = elemProto.scrollTo;
    }

    if (typeof elemProto.scrollBy !== "function") {
      elemProto.scrollBy = function (this: object, xOrOpts?: number | { left?: number; top?: number }, y?: number): void {
        const state = getScrollState(this);
        if (xOrOpts !== null && typeof xOrOpts === "object") {
          if (typeof xOrOpts.left === "number" && Number.isFinite(xOrOpts.left)) {
            state.left = Math.max(0, state.left + xOrOpts.left);
          }
          if (typeof xOrOpts.top === "number" && Number.isFinite(xOrOpts.top)) {
            state.top = Math.max(0, state.top + xOrOpts.top);
          }
          return;
        }
        if (typeof xOrOpts === "number" && Number.isFinite(xOrOpts)) {
          state.left = Math.max(0, state.left + xOrOpts);
        }
        if (typeof y === "number" && Number.isFinite(y)) {
          state.top = Math.max(0, state.top + y);
        }
      };
    }

    const defineElemMetric = (name: string, getter: (el: ElementLike) => unknown, setter?: (el: ElementLike, v: unknown) => void): void => {
      if (Object.getOwnPropertyDescriptor(elemProto, name)) {
        return;
      }
      Object.defineProperty(elemProto, name, {
        configurable: true,
        enumerable: true,
        get(this: ElementLike) {
          return getter(this);
        },
        ...(setter
          ? {
            set(this: ElementLike, v: unknown) {
              setter(this, v);
            },
          }
          : {}),
      });
    };

    defineElemMetric("clientWidth", (el) => computeElementBox(el).width);
    defineElemMetric("clientHeight", (el) => computeElementBox(el).height);
    defineElemMetric("clientTop", () => 0);
    defineElemMetric("clientLeft", () => 0);
    defineElemMetric("scrollWidth", (el) => computeElementBox(el).width);
    defineElemMetric("scrollHeight", (el) => computeElementBox(el).height);
    defineElemMetric(
      "scrollTop",
      (el) => getScrollState(el as unknown as object).top,
      (el, v) => {
        const n = Number(v);
        if (Number.isFinite(n)) {
          getScrollState(el as unknown as object).top = Math.max(0, n);
        }
      },
    );
    defineElemMetric(
      "scrollLeft",
      (el) => getScrollState(el as unknown as object).left,
      (el, v) => {
        const n = Number(v);
        if (Number.isFinite(n)) {
          getScrollState(el as unknown as object).left = Math.max(0, n);
        }
      },
    );
  }

  // --- HTMLElement.prototype layout + focus/blur ---
  if (htmlElemProto) {
    const defineHtmlMetric = (name: string, getter: (el: ElementLike) => unknown): void => {
      if (Object.getOwnPropertyDescriptor(htmlElemProto, name)) {
        return;
      }
      Object.defineProperty(htmlElemProto, name, {
        configurable: true,
        enumerable: true,
        get(this: ElementLike) {
          return getter(this);
        },
      });
    };

    defineHtmlMetric("offsetWidth", (el) => computeElementBox(el).width);
    defineHtmlMetric("offsetHeight", (el) => computeElementBox(el).height);
    defineHtmlMetric("offsetTop", (el) => computeElementBox(el).y);
    defineHtmlMetric("offsetLeft", (el) => computeElementBox(el).x);
    defineHtmlMetric("offsetParent", (el) => {
      const tag = String(el.tagName ?? "").toUpperCase();
      if (tag === "HTML" || tag === "BODY" || isElementHidden(el) || !isConnectedElement(el)) {
        return null;
      }
      return doc?.body ?? null;
    });

    const dispatchFocusEvent = (target: ElementLike, type: string, bubbles: boolean): void => {
      const FocusEventCtor = (globalThis as Record<string, unknown>).FocusEvent as
        | (new (t: string, init?: { bubbles?: boolean; cancelable?: boolean }) => Event)
        | undefined;
      if (typeof target.dispatchEvent === "function" && typeof FocusEventCtor === "function") {
        target.dispatchEvent(new FocusEventCtor(type, { bubbles, cancelable: false }));
      }
    };

    htmlElemProto.focus = function (this: ElementLike): void {
      if (activeElement === this) {
        return;
      }
      const prev = activeElement;
      activeElement = this;
      if (prev) {
        dispatchFocusEvent(prev, "blur", false);
        dispatchFocusEvent(prev, "focusout", true);
      }
      dispatchFocusEvent(this, "focus", false);
      dispatchFocusEvent(this, "focusin", true);
    };

    htmlElemProto.blur = function (this: ElementLike): void {
      if (activeElement !== this) {
        return;
      }
      activeElement = null;
      dispatchFocusEvent(this, "blur", false);
      dispatchFocusEvent(this, "focusout", true);
    };
  }

  // --- SVGElement geometry shims (cover both createElementNS and createElement("svg")) ---
  const svgTargets = [svgElemProto, htmlElemProto].filter(
    (p): p is Record<string, unknown> => Boolean(p && p !== Object.prototype),
  );
  for (const targetProto of svgTargets) {
    if (typeof targetProto.getBBox !== "function") {
      targetProto.getBBox = function (this: ElementLike): PhantomDOMRect {
        const box = computeElementBox(this);
        return new PhantomDOMRect(box.x, box.y, box.width || 100, box.height || 100);
      };
    }
    if (typeof targetProto.getComputedTextLength !== "function") {
      targetProto.getComputedTextLength = function (this: ElementLike): number {
        return String(this.textContent ?? "").length * 8;
      };
    }
    if (typeof targetProto.getScreenCTM !== "function") {
      targetProto.getScreenCTM = () => new PhantomDOMMatrix();
    }
    if (typeof targetProto.createSVGMatrix !== "function") {
      targetProto.createSVGMatrix = () => new PhantomDOMMatrix();
    }
  }

  // --- Canvas, Media, Dialog, Style, Form control prototypes via concrete elements ---
  if (doc?.createElement) {
    // 1. Canvas (override Linkedom's built-in null-returning stub)
    const canvasProto = Object.getPrototypeOf(doc.createElement("canvas")) as Record<string, unknown> | null;
    if (canvasProto && canvasProto !== Object.prototype) {
      canvasProto.getContext = function (this: ElementLike, contextId: string): unknown {
        const kind = String(contextId ?? "").toLowerCase();
        if (kind === "2d") {
          return createCanvas2DContextStub(this);
        }
        if (kind === "webgl" || kind === "webgl2" || kind === "experimental-webgl") {
          return createWebGLContextStub(this);
        }
        return null;
      };
      canvasProto.toDataURL = (): string => TRANSPARENT_1X1_PNG_DATA_URL;
      canvasProto.toBlob = (callback: unknown, type = "image/png"): void => {
        if (typeof callback === "function") {
          queueMicrotask(() => {
            (callback as (b: Blob) => void)(new Blob([], { type: String(type) }));
          });
        }
      };
    }

    // 2. Media (<video> & <audio>)
    const canPlayTypeImpl = (mime: unknown): string => {
      const m = String(mime ?? "").toLowerCase();
      if (!m) {
        return "";
      }
      if (
        m.includes("mp4") ||
        m.includes("webm") ||
        m.includes("ogg") ||
        m.includes("mpeg") ||
        m.includes("wav") ||
        m.includes("aac")
      ) {
        return "probably";
      }
      return "";
    };
    for (const mediaTag of ["video", "audio"]) {
      const mediaProto = Object.getPrototypeOf(doc.createElement(mediaTag)) as Record<string, unknown> | null;
      if (mediaProto && mediaProto !== Object.prototype) {
        if (typeof mediaProto.play !== "function") {
          mediaProto.play = function (this: Record<string, unknown>): Promise<void> {
            this.paused = false;
            return Promise.resolve();
          };
        }
        if (typeof mediaProto.pause !== "function") {
          mediaProto.pause = function (this: Record<string, unknown>): void {
            this.paused = true;
          };
        }
        if (typeof mediaProto.load !== "function") {
          mediaProto.load = (): void => {};
        }
        if (typeof mediaProto.canPlayType !== "function") {
          mediaProto.canPlayType = canPlayTypeImpl;
        }
      }
    }

    // 3. Dialog (<dialog> shares HTMLElement.prototype in Linkedom)
    const dialogProto = Object.getPrototypeOf(doc.createElement("dialog")) as Record<string, unknown> | null;
    if (dialogProto && dialogProto !== Object.prototype) {
      if (typeof dialogProto.show !== "function") {
        dialogProto.show = function (this: ElementLike): void {
          this.setAttribute?.("open", "");
        };
      }
      if (typeof dialogProto.showModal !== "function") {
        dialogProto.showModal = function (this: ElementLike): void {
          this.setAttribute?.("open", "");
        };
      }
      if (typeof dialogProto.close !== "function") {
        dialogProto.close = function (this: ElementLike & { returnValue?: string }, returnValue?: string): void {
          if (returnValue !== undefined) {
            this.returnValue = String(returnValue);
          }
          this.removeAttribute?.("open");
          const EventCtor = (globalThis as Record<string, unknown>).Event as
            | (new (t: string) => Event)
            | undefined;
          if (typeof this.dispatchEvent === "function" && typeof EventCtor === "function") {
            this.dispatchEvent(new EventCtor("close"));
          }
        };
      }
      if (!Object.getOwnPropertyDescriptor(dialogProto, "open")) {
        Object.defineProperty(dialogProto, "open", {
          configurable: true,
          enumerable: true,
          get(this: ElementLike): boolean {
            return Boolean(this.hasAttribute?.("open"));
          },
          set(this: ElementLike, v: unknown): void {
            if (v) {
              this.setAttribute?.("open", "");
            } else {
              this.removeAttribute?.("open");
            }
          },
        });
      }
    }

    // 4. Form & input constraint validation + reset + selection
    const computeValidity = (control: ElementLike): Record<string, boolean> => {
      const customMsg = customValidityMap.get(control as unknown as object) ?? "";
      const customError = customMsg.length > 0;
      const val = String(control.value ?? "");
      const required = Boolean(control.hasAttribute?.("required"));
      const type = String(control.getAttribute?.("type") ?? "").toLowerCase();
      const valueMissing = required && (
        (type === "checkbox" || type === "radio") ? !control.checked : val.length === 0
      );
      let patternMismatch = false;
      const pattern = control.getAttribute?.("pattern");
      if (pattern && val.length > 0) {
        try {
          patternMismatch = !new RegExp(`^(?:${pattern})$`).test(val);
        } catch {
          patternMismatch = false;
        }
      }
      let typeMismatch = false;
      if (val.length > 0 && type === "email") {
        typeMismatch = !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
      } else if (val.length > 0 && type === "url") {
        try {
          new URL(val);
        } catch {
          typeMismatch = true;
        }
      }
      const valid = !customError && !valueMissing && !patternMismatch && !typeMismatch;
      return {
        badInput: false,
        customError,
        patternMismatch,
        rangeOverflow: false,
        rangeUnderflow: false,
        stepMismatch: false,
        tooLong: false,
        tooShort: false,
        typeMismatch,
        valueMissing,
        valid,
      };
    };

    const patchControlProto = (proto: Record<string, unknown> | null): void => {
      if (!proto || proto === Object.prototype) {
        return;
      }
      if (!Object.getOwnPropertyDescriptor(proto, "validity")) {
        Object.defineProperty(proto, "validity", {
          configurable: true,
          enumerable: true,
          get(this: ElementLike) {
            return computeValidity(this);
          },
        });
      }
      if (!Object.getOwnPropertyDescriptor(proto, "validationMessage")) {
        Object.defineProperty(proto, "validationMessage", {
          configurable: true,
          enumerable: true,
          get(this: ElementLike): string {
            const custom = customValidityMap.get(this as unknown as object);
            if (custom) {
              return custom;
            }
            const v = computeValidity(this);
            if (v.valueMissing) return "Please fill out this field.";
            if (v.typeMismatch) return "Please enter a valid value.";
            if (v.patternMismatch) return "Please match the requested format.";
            return "";
          },
        });
      }
      if (typeof proto.setCustomValidity !== "function") {
        proto.setCustomValidity = function (this: object, message: string): void {
          customValidityMap.set(this, String(message ?? ""));
        };
      }
      if (typeof proto.checkValidity !== "function") {
        proto.checkValidity = function (this: ElementLike): boolean {
          const ok = computeValidity(this).valid;
          if (!ok && typeof this.dispatchEvent === "function") {
            const EventCtor = (globalThis as Record<string, unknown>).Event as
              | (new (t: string, init?: EventInit) => Event)
              | undefined;
            if (typeof EventCtor === "function") {
              this.dispatchEvent(new EventCtor("invalid", { bubbles: false, cancelable: true }));
            }
          }
          return ok;
        };
      }
      if (typeof proto.reportValidity !== "function") {
        proto.reportValidity = function (this: { checkValidity?: () => boolean }): boolean {
          return typeof this.checkValidity === "function" ? this.checkValidity() : true;
        };
      }
      if (typeof proto.select !== "function") {
        proto.select = () => {};
      }
      if (typeof proto.setSelectionRange !== "function") {
        proto.setSelectionRange = () => {};
      }
    };

    for (const controlTag of ["input", "textarea", "select"]) {
      patchControlProto(Object.getPrototypeOf(doc.createElement(controlTag)) as Record<string, unknown> | null);
    }

    const formProto = Object.getPrototypeOf(doc.createElement("form")) as Record<string, unknown> | null;
    if (formProto && formProto !== Object.prototype) {
      if (typeof formProto.checkValidity !== "function") {
        formProto.checkValidity = function (this: ElementLike): boolean {
          let allValid = true;
          if (typeof this.querySelectorAll === "function") {
            for (const ctrl of this.querySelectorAll("input, textarea, select")) {
              const check = (ctrl as unknown as { checkValidity?: () => boolean }).checkValidity;
              if (typeof check === "function" && !check.call(ctrl)) {
                allValid = false;
              }
            }
          }
          return allValid;
        };
      }
      if (typeof formProto.reportValidity !== "function") {
        formProto.reportValidity = function (this: { checkValidity?: () => boolean }): boolean {
          return typeof this.checkValidity === "function" ? this.checkValidity() : true;
        };
      }
      if (typeof formProto.reset !== "function") {
        formProto.reset = function (this: ElementLike): void {
          if (typeof this.querySelectorAll === "function") {
            for (const ctrl of this.querySelectorAll("input, textarea, select")) {
              const type = String(ctrl.getAttribute?.("type") ?? "").toLowerCase();
              if (type === "checkbox" || type === "radio") {
                ctrl.checked = Boolean(ctrl.hasAttribute?.("checked"));
              } else {
                ctrl.value = ctrl.getAttribute?.("value") ?? "";
              }
            }
          }
        };
      }
    }

    // 5. `<style>` / `<link>` `.sheet` getter
    const getSheetFor = (el: ElementLike): PhantomCSSStyleSheet => {
      let sheet = styleSheetCache.get(el as unknown as object);
      if (!sheet) {
        sheet = new PhantomCSSStyleSheet();
        sheet.ownerNode = el;
        sheet.href = el.getAttribute?.("href") ?? null;
        if (el.textContent?.trim()) {
          sheet.replaceSync(el.textContent);
        }
        styleSheetCache.set(el as unknown as object, sheet);
      }
      return sheet;
    };

    for (const sheetTag of ["style", "link"]) {
      const proto = Object.getPrototypeOf(doc.createElement(sheetTag)) as Record<string, unknown> | null;
      if (proto && proto !== Object.prototype && !Object.getOwnPropertyDescriptor(proto, "sheet")) {
        Object.defineProperty(proto, "sheet", {
          configurable: true,
          enumerable: true,
          get(this: ElementLike) {
            return getSheetFor(this);
          },
        });
      }
    }

    // 6. `<iframe>` lazy `contentDocument` / `contentWindow` shim (about:blank & srcdoc)
    const iframeCache = new WeakMap<object, { doc: unknown; win: Record<string, unknown> }>();
    const getIframeEnv = (el: ElementLike): { doc: unknown; win: Record<string, unknown> } => {
      let cached = iframeCache.get(el as unknown as object);
      if (!cached) {
        const srcdoc = el.getAttribute?.("srcdoc");
        const rawHtml = typeof srcdoc === "string" && srcdoc.length > 0
          ? srcdoc
          : "<!DOCTYPE html><html><head></head><body></body></html>";
        const parentUrl = ((g.location as { href?: string } | undefined)?.href) ?? "about:blank";
        const parsed = parseHTML(rawHtml, { url: parentUrl });
        const childDoc = parsed.document as unknown as Record<string, unknown>;
        const iframeHref = el.getAttribute?.("src") || "about:blank";
        const listeners = new Map<string, Set<(event: Event) => void>>();
        const childWin: Record<string, unknown> = {
          document: childDoc,
          get parent() {
            return g.window;
          },
          get top() {
            return g.window;
          },
          get frameElement() {
            return el;
          },
          location: {
            href: iframeHref,
            origin: (g.location as { origin?: string } | undefined)?.origin ?? "null",
            toString(): string {
              return iframeHref;
            },
          },
          localStorage: g.localStorage,
          sessionStorage: g.sessionStorage,
          addEventListener(type: string, fn: unknown): void {
            if (typeof fn !== "function") return;
            let set = listeners.get(type);
            if (!set) {
              set = new Set();
              listeners.set(type, set);
            }
            set.add(fn as (event: Event) => void);
          },
          removeEventListener(type: string, fn: unknown): void {
            listeners.get(type)?.delete(fn as (event: Event) => void);
          },
          dispatchEvent(event: Event): boolean {
            const set = listeners.get(event.type);
            if (set) {
              for (const fn of Array.from(set)) {
                fn.call(childWin, event);
              }
            }
            return true;
          },
          postMessage(message: unknown): void {
            const MessageEventCtor = g.MessageEvent as
              | (new (type: string, init?: Record<string, unknown>) => Event)
              | undefined;
            const origin = (g.location as { origin?: string } | undefined)?.origin ?? "";
            const setTimeoutFn = g.setTimeout as ((fn: () => void, ms: number) => number) | undefined;
            const deliver = (): void => {
              const ev = typeof MessageEventCtor === "function"
                ? new MessageEventCtor("message", { data: message, origin, source: g.window })
                : Object.assign(new Event("message"), { data: message, origin, source: g.window });
              (childWin.dispatchEvent as (e: Event) => boolean)(ev);
            };
            if (typeof setTimeoutFn === "function") {
              setTimeoutFn(deliver, 0);
            } else {
              queueMicrotask(deliver);
            }
          },
        };
        childWin.window = childWin;
        childWin.self = childWin;
        Object.defineProperty(childDoc, "defaultView", {
          get: () => childWin,
          configurable: true,
          enumerable: true,
        });
        cached = { doc: childDoc, win: childWin };
        iframeCache.set(el as unknown as object, cached);
      }
      return cached;
    };

    const iframeProto = Object.getPrototypeOf(doc.createElement("iframe")) as Record<string, unknown> | null;
    if (iframeProto && iframeProto !== Object.prototype) {
      if (!Object.getOwnPropertyDescriptor(iframeProto, "contentDocument")) {
        Object.defineProperty(iframeProto, "contentDocument", {
          configurable: true,
          enumerable: true,
          get(this: ElementLike): unknown {
            if (String(this.tagName ?? "").toUpperCase() !== "IFRAME") {
              return undefined;
            }
            return getIframeEnv(this).doc;
          },
        });
      }
      if (!Object.getOwnPropertyDescriptor(iframeProto, "contentWindow")) {
        Object.defineProperty(iframeProto, "contentWindow", {
          configurable: true,
          enumerable: true,
          get(this: ElementLike): unknown {
            if (String(this.tagName ?? "").toUpperCase() !== "IFRAME") {
              return undefined;
            }
            return getIframeEnv(this).win;
          },
        });
      }
    }

    // --- Document metadata & FontFaceSet / styleSheets ---
    if (doc) {
      if (typeof doc.execCommand !== "function") {
        doc.execCommand = () => false;
      }
      if (typeof doc.queryCommandSupported !== "function") {
        doc.queryCommandSupported = () => false;
      }
      Object.defineProperty(doc, "activeElement", {
        configurable: true,
        enumerable: true,
        get: () => activeElement ?? doc.body ?? null,
      });

      if (typeof doc.hasFocus !== "function") {
        doc.hasFocus = () => true;
      }
      if (!("visibilityState" in doc)) {
        Object.defineProperty(doc, "visibilityState", {
          configurable: true,
          enumerable: true,
          get: () => "visible",
        });
      }
      if (!("hidden" in doc)) {
        Object.defineProperty(doc, "hidden", {
          configurable: true,
          enumerable: true,
          get: () => false,
        });
      }
      if (!("scrollingElement" in doc)) {
        Object.defineProperty(doc, "scrollingElement", {
          configurable: true,
          enumerable: true,
          get: () => doc.documentElement ?? doc.body ?? null,
        });
      }
      if (!("compatMode" in doc)) {
        doc.compatMode = "CSS1Compat";
      }
      if (!("characterSet" in doc)) {
        doc.characterSet = "UTF-8";
      }
      if (!("charset" in doc)) {
        doc.charset = "UTF-8";
      }
      if (!("contentType" in doc)) {
        doc.contentType = "text/html";
      }
      if (!("adoptedStyleSheets" in doc)) {
        doc.adoptedStyleSheets = [];
      }
      if (!("styleSheets" in doc)) {
        Object.defineProperty(doc, "styleSheets", {
          configurable: true,
          enumerable: true,
          get: () => {
            if (!doc.querySelectorAll) {
              return [];
            }
            const sheets: PhantomCSSStyleSheet[] = [];
            for (const el of doc.querySelectorAll('style, link[rel~="stylesheet"]')) {
              sheets.push(getSheetFor(el));
            }
            return sheets;
          },
        });
      }
      if (!("fonts" in doc)) {
        const fontFaceSet: Record<string, unknown> = {
          status: "loaded",
          size: 0,
          onloading: null,
          onloadingdone: null,
          onloadingerror: null,
          check: () => true,
          load: () => Promise.resolve([]),
          forEach: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          [Symbol.iterator]: function* () {},
        };
        fontFaceSet.ready = Promise.resolve(fontFaceSet);
        doc.fonts = fontFaceSet;
      }
    }
  }
}
