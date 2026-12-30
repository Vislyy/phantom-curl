/**
 * W3C DOM Event Constructors for PhantomCurl Deno Runtime
 *
 * Subclasses Linkedom's `rawWindow.Event` so `dispatchEvent()` works cleanly
 * across all event types without `eventPhase` descriptor conflicts, and
 * patches legacy `document.createEvent()` for jQuery / analytics / older SPAs.
 */

type BaseEventCtor = new (type: string, init?: EventInit) => Event;

export interface EventConstructorSet {
  Event: BaseEventCtor;
  CustomEvent: BaseEventCtor;
  UIEvent: BaseEventCtor;
  MouseEvent: BaseEventCtor;
  PointerEvent: BaseEventCtor;
  WheelEvent: BaseEventCtor;
  KeyboardEvent: BaseEventCtor;
  FocusEvent: BaseEventCtor;
  InputEvent: BaseEventCtor;
  SubmitEvent: BaseEventCtor;
  HashChangeEvent: BaseEventCtor;
  PopStateEvent: BaseEventCtor;
  PageTransitionEvent: BaseEventCtor;
  StorageEvent: BaseEventCtor;
  MessageEvent: BaseEventCtor;
  ErrorEvent: BaseEventCtor;
  PromiseRejectionEvent: BaseEventCtor;
  AnimationEvent: BaseEventCtor;
  TransitionEvent: BaseEventCtor;
  ClipboardEvent: BaseEventCtor;
  DragEvent: BaseEventCtor;
  TouchEvent: BaseEventCtor;
}

interface UIEventInitLike extends EventInit {
  view?: unknown;
  detail?: number;
}

interface MouseEventInitLike extends UIEventInitLike {
  screenX?: number;
  screenY?: number;
  clientX?: number;
  clientY?: number;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  button?: number;
  buttons?: number;
  relatedTarget?: unknown;
  movementX?: number;
  movementY?: number;
}

interface PointerEventInitLike extends MouseEventInitLike {
  pointerId?: number;
  width?: number;
  height?: number;
  pressure?: number;
  tangentialPressure?: number;
  tiltX?: number;
  tiltY?: number;
  twist?: number;
  pointerType?: string;
  isPrimary?: boolean;
}

interface WheelEventInitLike extends MouseEventInitLike {
  deltaX?: number;
  deltaY?: number;
  deltaZ?: number;
  deltaMode?: number;
}

interface KeyboardEventInitLike extends UIEventInitLike {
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

interface FocusEventInitLike extends UIEventInitLike {
  relatedTarget?: unknown;
}

interface InputEventInitLike extends UIEventInitLike {
  data?: string | null;
  isComposing?: boolean;
  inputType?: string;
}

interface SubmitEventInitLike extends EventInit {
  submitter?: unknown;
}

interface HashChangeEventInitLike extends EventInit {
  oldURL?: string;
  newURL?: string;
}

interface PopStateEventInitLike extends EventInit {
  state?: unknown;
}

interface PageTransitionEventInitLike extends EventInit {
  persisted?: boolean;
}

interface StorageEventInitLike extends EventInit {
  key?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
  url?: string;
  storageArea?: unknown;
}

interface MessageEventInitLike extends EventInit {
  data?: unknown;
  origin?: string;
  lastEventId?: string;
  source?: unknown;
  ports?: unknown[];
}

interface ErrorEventInitLike extends EventInit {
  message?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
  error?: unknown;
}

interface PromiseRejectionEventInitLike extends EventInit {
  promise?: Promise<unknown>;
  reason?: unknown;
}

interface AnimationEventInitLike extends EventInit {
  animationName?: string;
  elapsedTime?: number;
  pseudoElement?: string;
}

interface TransitionEventInitLike extends EventInit {
  propertyName?: string;
  elapsedTime?: number;
  pseudoElement?: string;
}

interface ClipboardEventInitLike extends EventInit {
  clipboardData?: unknown;
}

interface DragEventInitLike extends MouseEventInitLike {
  dataTransfer?: unknown;
}

interface TouchEventInitLike extends UIEventInitLike {
  touches?: unknown[];
  targetTouches?: unknown[];
  changedTouches?: unknown[];
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

export function createEventConstructors(
  BaseEvent: BaseEventCtor,
  BaseCustomEvent?: BaseEventCtor,
): EventConstructorSet {
  // Ensure legacy `initEvent` / `initCustomEvent` exist (used by Alpine.js, Livewire, jQuery).
  const baseEventProto = BaseEvent.prototype as unknown as Record<string, unknown>;
  if (typeof baseEventProto.initEvent !== "function") {
    baseEventProto.initEvent = function (
      this: Record<string, unknown>,
      type: string,
      bubbles = false,
      cancelable = false,
    ): void {
      const defineOrAssign = (prop: string, value: unknown): void => {
        try {
          Object.defineProperty(this, prop, {
            value,
            writable: true,
            configurable: true,
            enumerable: true,
          });
        } catch {
          this[prop] = value;
        }
      };
      defineOrAssign("type", String(type));
      defineOrAssign("bubbles", Boolean(bubbles));
      defineOrAssign("cancelable", Boolean(cancelable));
    };
  }

  const CustomEventCtor: BaseEventCtor = BaseCustomEvent ?? class PhantomCustomEvent extends BaseEvent {
    readonly detail: unknown;
    constructor(type: string, init: EventInit & { detail?: unknown } = {}) {
      super(type, init);
      this.detail = init.detail ?? null;
    }
  };

  const customProto = CustomEventCtor.prototype as unknown as Record<string, unknown>;
  if (typeof customProto.initCustomEvent !== "function") {
    customProto.initCustomEvent = function (
      this: Record<string, unknown>,
      type: string,
      bubbles = false,
      cancelable = false,
      detail: unknown = null,
    ): void {
      if (typeof this.initEvent === "function") {
        (this.initEvent as (t: string, b: boolean, c: boolean) => void)(type, bubbles, cancelable);
      }
      try {
        Object.defineProperty(this, "detail", {
          value: detail,
          writable: true,
          configurable: true,
          enumerable: true,
        });
      } catch {
        this.detail = detail;
      }
    };
  }

  class PhantomUIEvent extends BaseEvent {
    readonly view: unknown;
    readonly detail: number;
    constructor(type: string, init: UIEventInitLike = {}) {
      super(type, {
        bubbles: Boolean(init.bubbles),
        cancelable: Boolean(init.cancelable),
        composed: Boolean(init.composed),
      });
      this.view = init.view ?? null;
      this.detail = typeof init.detail === "number" ? init.detail : 0;
    }
    initUIEvent(type: string, bubbles = false, cancelable = false, view: unknown = null, detail = 0): void {
      const self = this as unknown as Record<string, unknown>;
      if (typeof self.initEvent === "function") {
        (self.initEvent as (t: string, b: boolean, c: boolean) => void)(type, bubbles, cancelable);
      }
      self.view = view;
      self.detail = detail;
    }
  }

  class PhantomMouseEvent extends PhantomUIEvent {
    readonly screenX: number;
    readonly screenY: number;
    readonly clientX: number;
    readonly clientY: number;
    readonly pageX: number;
    readonly pageY: number;
    readonly offsetX: number;
    readonly offsetY: number;
    readonly x: number;
    readonly y: number;
    readonly ctrlKey: boolean;
    readonly shiftKey: boolean;
    readonly altKey: boolean;
    readonly metaKey: boolean;
    readonly button: number;
    readonly buttons: number;
    readonly relatedTarget: unknown;
    readonly movementX: number;
    readonly movementY: number;

    constructor(type: string, init: MouseEventInitLike = {}) {
      super(type, init);
      this.screenX = typeof init.screenX === "number" ? init.screenX : 0;
      this.screenY = typeof init.screenY === "number" ? init.screenY : 0;
      this.clientX = typeof init.clientX === "number" ? init.clientX : 0;
      this.clientY = typeof init.clientY === "number" ? init.clientY : 0;
      this.pageX = this.clientX;
      this.pageY = this.clientY;
      this.offsetX = this.clientX;
      this.offsetY = this.clientY;
      this.x = this.clientX;
      this.y = this.clientY;
      this.ctrlKey = Boolean(init.ctrlKey);
      this.shiftKey = Boolean(init.shiftKey);
      this.altKey = Boolean(init.altKey);
      this.metaKey = Boolean(init.metaKey);
      this.button = typeof init.button === "number" ? init.button : 0;
      this.buttons = typeof init.buttons === "number" ? init.buttons : 0;
      this.relatedTarget = init.relatedTarget ?? null;
      this.movementX = typeof init.movementX === "number" ? init.movementX : 0;
      this.movementY = typeof init.movementY === "number" ? init.movementY : 0;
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

    initMouseEvent(
      type: string,
      canBubble = false,
      cancelable = false,
      view: unknown = null,
      detail = 0,
      screenX = 0,
      screenY = 0,
      clientX = 0,
      clientY = 0,
      ctrlKey = false,
      altKey = false,
      shiftKey = false,
      metaKey = false,
      button = 0,
      relatedTarget: unknown = null,
    ): void {
      this.initUIEvent(type, canBubble, cancelable, view, detail);
      const self = this as unknown as Record<string, unknown>;
      self.screenX = screenX;
      self.screenY = screenY;
      self.clientX = clientX;
      self.clientY = clientY;
      self.ctrlKey = ctrlKey;
      self.altKey = altKey;
      self.shiftKey = shiftKey;
      self.metaKey = metaKey;
      self.button = button;
      self.relatedTarget = relatedTarget;
    }
  }

  class PhantomPointerEvent extends PhantomMouseEvent {
    readonly pointerId: number;
    readonly width: number;
    readonly height: number;
    readonly pressure: number;
    readonly tangentialPressure: number;
    readonly tiltX: number;
    readonly tiltY: number;
    readonly twist: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;

    constructor(type: string, init: PointerEventInitLike = {}) {
      super(type, init);
      this.pointerId = typeof init.pointerId === "number" ? init.pointerId : 1;
      this.width = typeof init.width === "number" ? init.width : 1;
      this.height = typeof init.height === "number" ? init.height : 1;
      this.pressure = typeof init.pressure === "number" ? init.pressure : 0;
      this.tangentialPressure = typeof init.tangentialPressure === "number" ? init.tangentialPressure : 0;
      this.tiltX = typeof init.tiltX === "number" ? init.tiltX : 0;
      this.tiltY = typeof init.tiltY === "number" ? init.tiltY : 0;
      this.twist = typeof init.twist === "number" ? init.twist : 0;
      this.pointerType = init.pointerType !== undefined ? String(init.pointerType) : "mouse";
      this.isPrimary = init.isPrimary !== undefined ? Boolean(init.isPrimary) : true;
    }

    getCoalescedEvents(): unknown[] {
      return [];
    }

    getPredictedEvents(): unknown[] {
      return [];
    }
  }

  class PhantomWheelEvent extends PhantomMouseEvent {
    static readonly DOM_DELTA_PIXEL = 0;
    static readonly DOM_DELTA_LINE = 1;
    static readonly DOM_DELTA_PAGE = 2;
    readonly deltaX: number;
    readonly deltaY: number;
    readonly deltaZ: number;
    readonly deltaMode: number;

    constructor(type: string, init: WheelEventInitLike = {}) {
      super(type, init);
      this.deltaX = typeof init.deltaX === "number" ? init.deltaX : 0;
      this.deltaY = typeof init.deltaY === "number" ? init.deltaY : 0;
      this.deltaZ = typeof init.deltaZ === "number" ? init.deltaZ : 0;
      this.deltaMode = typeof init.deltaMode === "number" ? init.deltaMode : 0;
    }
  }

  class PhantomKeyboardEvent extends PhantomUIEvent {
    static readonly DOM_KEY_LOCATION_STANDARD = 0;
    static readonly DOM_KEY_LOCATION_LEFT = 1;
    static readonly DOM_KEY_LOCATION_RIGHT = 2;
    static readonly DOM_KEY_LOCATION_NUMPAD = 3;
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
      super(type, init);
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
  }

  class PhantomFocusEvent extends PhantomUIEvent {
    readonly relatedTarget: unknown;
    constructor(type: string, init: FocusEventInitLike = {}) {
      super(type, init);
      this.relatedTarget = init.relatedTarget ?? null;
    }
  }

  class PhantomInputEvent extends PhantomUIEvent {
    readonly data: string | null;
    readonly isComposing: boolean;
    readonly inputType: string;
    constructor(type: string, init: InputEventInitLike = {}) {
      super(type, init);
      this.data = init.data !== undefined ? init.data : null;
      this.isComposing = Boolean(init.isComposing);
      this.inputType = init.inputType !== undefined ? String(init.inputType) : "";
    }
  }

  class PhantomSubmitEvent extends BaseEvent {
    readonly submitter: unknown;
    constructor(type: string, init: SubmitEventInitLike = {}) {
      super(type, init);
      this.submitter = init.submitter ?? null;
    }
  }

  class PhantomHashChangeEvent extends BaseEvent {
    readonly oldURL: string;
    readonly newURL: string;
    constructor(type: string, init: HashChangeEventInitLike = {}) {
      super(type, init);
      this.oldURL = init.oldURL !== undefined ? String(init.oldURL) : "";
      this.newURL = init.newURL !== undefined ? String(init.newURL) : "";
    }
  }

  class PhantomPopStateEvent extends BaseEvent {
    readonly state: unknown;
    constructor(type: string, init: PopStateEventInitLike = {}) {
      super(type, init);
      this.state = init.state !== undefined ? init.state : null;
    }
  }

  class PhantomPageTransitionEvent extends BaseEvent {
    readonly persisted: boolean;
    constructor(type: string, init: PageTransitionEventInitLike = {}) {
      super(type, init);
      this.persisted = Boolean(init.persisted);
    }
  }

  class PhantomStorageEvent extends BaseEvent {
    readonly key: string | null;
    readonly oldValue: string | null;
    readonly newValue: string | null;
    readonly url: string;
    readonly storageArea: unknown;
    constructor(type: string, init: StorageEventInitLike = {}) {
      super(type, init);
      this.key = init.key ?? null;
      this.oldValue = init.oldValue ?? null;
      this.newValue = init.newValue ?? null;
      this.url = init.url ?? "";
      this.storageArea = init.storageArea ?? null;
    }
  }

  class PhantomMessageEvent extends BaseEvent {
    readonly data: unknown;
    readonly origin: string;
    readonly lastEventId: string;
    readonly source: unknown;
    readonly ports: readonly unknown[];
    constructor(type: string, init: MessageEventInitLike = {}) {
      super(type, init);
      this.data = init.data !== undefined ? init.data : null;
      this.origin = init.origin !== undefined ? String(init.origin) : "";
      this.lastEventId = init.lastEventId !== undefined ? String(init.lastEventId) : "";
      this.source = init.source ?? null;
      this.ports = Object.freeze(Array.isArray(init.ports) ? [...init.ports] : []);
    }
  }

  class PhantomErrorEvent extends BaseEvent {
    readonly message: string;
    readonly filename: string;
    readonly lineno: number;
    readonly colno: number;
    readonly error: unknown;
    constructor(type: string, init: ErrorEventInitLike = {}) {
      super(type, init);
      this.message = init.message !== undefined ? String(init.message) : "";
      this.filename = init.filename !== undefined ? String(init.filename) : "";
      this.lineno = typeof init.lineno === "number" ? init.lineno : 0;
      this.colno = typeof init.colno === "number" ? init.colno : 0;
      this.error = init.error !== undefined ? init.error : null;
    }
  }

  class PhantomPromiseRejectionEvent extends BaseEvent {
    readonly promise: Promise<unknown> | null;
    readonly reason: unknown;
    constructor(type: string, init: PromiseRejectionEventInitLike = {}) {
      super(type, init);
      this.promise = init.promise ?? null;
      this.reason = init.reason;
    }
  }

  class PhantomAnimationEvent extends BaseEvent {
    readonly animationName: string;
    readonly elapsedTime: number;
    readonly pseudoElement: string;
    constructor(type: string, init: AnimationEventInitLike = {}) {
      super(type, init);
      this.animationName = init.animationName ?? "";
      this.elapsedTime = typeof init.elapsedTime === "number" ? init.elapsedTime : 0;
      this.pseudoElement = init.pseudoElement ?? "";
    }
  }

  class PhantomTransitionEvent extends BaseEvent {
    readonly propertyName: string;
    readonly elapsedTime: number;
    readonly pseudoElement: string;
    constructor(type: string, init: TransitionEventInitLike = {}) {
      super(type, init);
      this.propertyName = init.propertyName ?? "";
      this.elapsedTime = typeof init.elapsedTime === "number" ? init.elapsedTime : 0;
      this.pseudoElement = init.pseudoElement ?? "";
    }
  }

  class PhantomClipboardEvent extends BaseEvent {
    readonly clipboardData: unknown;
    constructor(type: string, init: ClipboardEventInitLike = {}) {
      super(type, init);
      this.clipboardData = init.clipboardData ?? null;
    }
  }

  class PhantomDragEvent extends PhantomMouseEvent {
    readonly dataTransfer: unknown;
    constructor(type: string, init: DragEventInitLike = {}) {
      super(type, init);
      this.dataTransfer = init.dataTransfer ?? null;
    }
  }

  class PhantomTouchEvent extends PhantomUIEvent {
    readonly touches: unknown[];
    readonly targetTouches: unknown[];
    readonly changedTouches: unknown[];
    readonly ctrlKey: boolean;
    readonly shiftKey: boolean;
    readonly altKey: boolean;
    readonly metaKey: boolean;
    constructor(type: string, init: TouchEventInitLike = {}) {
      super(type, init);
      this.touches = Array.isArray(init.touches) ? [...init.touches] : [];
      this.targetTouches = Array.isArray(init.targetTouches) ? [...init.targetTouches] : [];
      this.changedTouches = Array.isArray(init.changedTouches) ? [...init.changedTouches] : [];
      this.ctrlKey = Boolean(init.ctrlKey);
      this.shiftKey = Boolean(init.shiftKey);
      this.altKey = Boolean(init.altKey);
      this.metaKey = Boolean(init.metaKey);
    }
  }

  return {
    Event: BaseEvent,
    CustomEvent: CustomEventCtor,
    UIEvent: PhantomUIEvent,
    MouseEvent: PhantomMouseEvent,
    PointerEvent: PhantomPointerEvent,
    WheelEvent: PhantomWheelEvent,
    KeyboardEvent: PhantomKeyboardEvent,
    FocusEvent: PhantomFocusEvent,
    InputEvent: PhantomInputEvent,
    SubmitEvent: PhantomSubmitEvent,
    HashChangeEvent: PhantomHashChangeEvent,
    PopStateEvent: PhantomPopStateEvent,
    PageTransitionEvent: PhantomPageTransitionEvent,
    StorageEvent: PhantomStorageEvent,
    MessageEvent: PhantomMessageEvent,
    ErrorEvent: PhantomErrorEvent,
    PromiseRejectionEvent: PhantomPromiseRejectionEvent,
    AnimationEvent: PhantomAnimationEvent,
    TransitionEvent: PhantomTransitionEvent,
    ClipboardEvent: PhantomClipboardEvent,
    DragEvent: PhantomDragEvent,
    TouchEvent: PhantomTouchEvent,
  };
}

const WINDOW_ON_EVENT_NAMES = [
  "load",
  "error",
  "hashchange",
  "popstate",
  "message",
  "messageerror",
  "resize",
  "scroll",
  "storage",
  "pageshow",
  "pagehide",
  "beforeunload",
  "unload",
  "online",
  "offline",
  "focus",
  "blur",
  "keydown",
  "keyup",
  "keypress",
  "click",
  "dblclick",
  "mousedown",
  "mouseup",
  "mousemove",
  "wheel",
  "pointerdown",
  "pointerup",
  "pointermove",
  "touchstart",
  "touchend",
  "touchmove",
  "animationend",
  "transitionend",
  "unhandledrejection",
  "rejectionhandled",
] as const;

function installWindowOnEventProperties(rawWindow: Record<string, unknown>): void {
  const add = typeof rawWindow.addEventListener === "function"
    ? (rawWindow.addEventListener as (type: string, fn: unknown) => void).bind(rawWindow)
    : null;
  const remove = typeof rawWindow.removeEventListener === "function"
    ? (rawWindow.removeEventListener as (type: string, fn: unknown) => void).bind(rawWindow)
    : null;

  for (const eventName of WINDOW_ON_EVENT_NAMES) {
    const prop = `on${eventName}`;
    let currentHandler: ((event: Event) => unknown) | null = null;
    Object.defineProperty(rawWindow, prop, {
      configurable: true,
      enumerable: true,
      get(): ((event: Event) => unknown) | null {
        return currentHandler;
      },
      set(next: unknown): void {
        if (currentHandler && remove) {
          remove(eventName, currentHandler);
        }
        if (typeof next === "function") {
          currentHandler = next as (event: Event) => unknown;
          add?.(eventName, currentHandler);
        } else {
          currentHandler = null;
        }
      },
    });
  }
}

function isValidEventListener(listener: unknown): boolean {
  return typeof listener === "function" || (listener !== null && typeof listener === "object");
}

function makeEventMutableForLinkedom(event: unknown): void {
  if (!event || typeof event !== "object") {
    return;
  }
  const evRecord = event as Record<string, unknown>;
  // Foreign events (e.g. Deno's native `ErrorEvent` from `reportError()`) lack
  // Linkedom's internal `_path` array, causing `event._path.push(...)` to crash.
  if (!Array.isArray(evRecord._path)) {
    try {
      evRecord._path = [];
    } catch {
      // Ignore frozen event objects.
    }
  }
  for (const prop of ["eventPhase", "target", "currentTarget", "srcElement"] as const) {
    let owner: object | null = event as object;
    let desc: PropertyDescriptor | undefined;
    while (owner && owner !== Object.prototype) {
      desc = Object.getOwnPropertyDescriptor(owner, prop);
      if (desc) {
        break;
      }
      owner = Object.getPrototypeOf(owner);
    }
    if (desc && desc.get && !desc.set) {
      try {
        const currentVal = (event as Record<string, unknown>)[prop];
        Object.defineProperty(event, prop, {
          value: currentVal,
          writable: true,
          configurable: true,
          enumerable: true,
        });
      } catch {
        // Ignore non-configurable exotic events.
      }
    }
  }
}

function patchLinkedomEventTargetSafety(rawWindow: Record<string, unknown>): void {
  const seen = new Set<object>();
  const owners = [
    rawWindow.EventTarget,
    rawWindow.Node,
    rawWindow.Element,
    rawWindow.HTMLElement,
    rawWindow.Document,
  ];

  for (const ctor of owners) {
    let proto = (ctor as { prototype?: object } | undefined)?.prototype;
    while (proto && proto !== Object.prototype && !seen.has(proto)) {
      seen.add(proto);
      const record = proto as Record<string, unknown>;

      for (const method of ["addEventListener", "removeEventListener"] as const) {
        if (
          Object.prototype.hasOwnProperty.call(proto, method) &&
          typeof record[method] === "function" &&
          !(record[method] as { __phantomSafeListener?: boolean }).__phantomSafeListener
        ) {
          const orig = record[method] as (type: string, listener: unknown, options?: unknown) => unknown;
          const wrapped = function (this: unknown, type: string, listener: unknown, options?: unknown): unknown {
            if (!isValidEventListener(listener)) {
              return undefined;
            }
            return orig.call(this, type, listener, options);
          };
          (wrapped as { __phantomSafeListener?: boolean }).__phantomSafeListener = true;
          record[method] = wrapped;
        }
      }

      if (
        Object.prototype.hasOwnProperty.call(proto, "dispatchEvent") &&
        typeof record.dispatchEvent === "function" &&
        !(record.dispatchEvent as { __phantomSafeDispatch?: boolean }).__phantomSafeDispatch
      ) {
        const origDispatch = record.dispatchEvent as (event: unknown) => boolean;
        const wrappedDispatch = function (this: unknown, event: unknown): boolean {
          makeEventMutableForLinkedom(event);
          return origDispatch.call(this, event);
        };
        (wrappedDispatch as { __phantomSafeDispatch?: boolean }).__phantomSafeDispatch = true;
        record.dispatchEvent = wrappedDispatch;
      }

      proto = Object.getPrototypeOf(proto);
    }
  }
}

export function installEventConstructors(rawWindow: Record<string, unknown>): EventConstructorSet | null {
  const g = globalThis as Record<string, unknown>;
  const BaseEvent = rawWindow.Event as BaseEventCtor | undefined;
  if (typeof BaseEvent !== "function") {
    return null;
  }
  const BaseCustomEvent = typeof rawWindow.CustomEvent === "function"
    ? (rawWindow.CustomEvent as BaseEventCtor)
    : undefined;
  const ctors = createEventConstructors(BaseEvent, BaseCustomEvent);

  for (const [name, ctor] of Object.entries(ctors)) {
    g[name] = ctor;
    rawWindow[name] = ctor;
  }

  // Expose Linkedom's EventTarget so `new EventTarget()` / `class X extends EventTarget`
  // is 100% compatible with Linkedom's Event / CustomEvent constructors.
  if (typeof rawWindow.EventTarget === "function") {
    g.EventTarget = rawWindow.EventTarget;
  }

  patchLinkedomEventTargetSafety(rawWindow);
  installWindowOnEventProperties(rawWindow);

  const doc = rawWindow.document as Record<string, unknown> | undefined;
  if (doc) {
    doc.createEvent = function (interfaceName: string): Event {
      const normalized = String(interfaceName ?? "").toLowerCase();
      switch (normalized) {
        case "mouseevent":
        case "mouseevents":
          return new ctors.MouseEvent("");
        case "uievent":
        case "uievents":
          return new ctors.UIEvent("");
        case "keyboardevent":
          return new ctors.KeyboardEvent("");
        case "customevent":
          return new ctors.CustomEvent("");
        case "messageevent":
          return new ctors.MessageEvent("");
        case "hashchangeevent":
          return new ctors.HashChangeEvent("");
        case "popstateevent":
          return new ctors.PopStateEvent("");
        case "focusevent":
          return new ctors.FocusEvent("");
        case "inputevent":
          return new ctors.InputEvent("");
        case "storageevent":
          return new ctors.StorageEvent("");
        case "touchevent":
          return new ctors.TouchEvent("");
        default:
          return new ctors.Event("");
      }
    };
  }

  return ctors;
}
