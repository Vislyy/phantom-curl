/**
 * Element Interaction Bridge for PhantomCurl Deno Runtime
 *
 * Implements DOM element inspection (`text`, `innerHTML`, `outerHTML`, `attrs`,
 * `getAttribute`) and user interactions (`click`, `type`, `dispatchEvent`)
 * operating on private element handles managed by `dom.ts`.
 */

import { getElementByHandle } from "./dom.ts";
import { queueNavigation } from "./navigation.ts";

interface LegacyEvent {
  initEvent(type: string, bubbles?: boolean, cancelable?: boolean): void;
}

interface KeyboardEventInitLike extends EventInit {
  key?: string;
  code?: string;
  keyCode?: number;
  which?: number;
  charCode?: number;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

interface DomWindowLike {
  Event?: new (type: string, init?: EventInit) => Event;
  MouseEvent?: new (type: string, init?: EventInit) => Event;
  KeyboardEvent?: new (type: string, init?: KeyboardEventInitLike) => Event;
}

interface DomDocumentLike {
  defaultView?: DomWindowLike | null;
  createEvent?(type: string): LegacyEvent;
  querySelectorAll(selector: string): Iterable<DomElementLike>;
}

interface DomElementLike {
  nodeType: number;
  tagName: string;
  textContent: string | null;
  innerHTML: string;
  outerHTML: string;
  parentElement: DomElementLike | null;
  ownerDocument: DomDocumentLike | null;
  checked?: boolean;
  value?: string;
  getAttributeNames(): string[];
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  querySelectorAll(selector: string): Iterable<DomElementLike>;
  dispatchEvent(event: Event | LegacyEvent): boolean;
}

function getElement(handleId: string): DomElementLike | null {
  return getElementByHandle(handleId) as DomElementLike | null;
}

function getWindowFor(elem: DomElementLike): DomWindowLike {
  return (elem.ownerDocument && elem.ownerDocument.defaultView) ||
    (globalThis as unknown as DomWindowLike);
}

function closestForm(node: DomElementLike | null): DomElementLike | null {
  let current = node;
  while (current && current.nodeType === 1) {
    if (String(current.tagName).toLowerCase() === "form") {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function setChecked(control: DomElementLike, value: boolean): void {
  control.checked = value;
  if (value) {
    control.setAttribute("checked", "");
  } else {
    control.removeAttribute("checked");
  }
}

function escapeMultipartFieldName(name: string): string {
  return name.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");
}

function encodeMultipartFormEntries(entries: [string, string][]): { body: string; contentType: string } {
  const boundary = "----PhantomCurlFormBoundary" + Math.random().toString(16).slice(2);
  const chunks: string[] = [];
  for (const [name, value] of entries) {
    chunks.push(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${escapeMultipartFieldName(name)}"\r\n\r\n` +
        `${value}\r\n`,
    );
  }
  chunks.push(`--${boundary}--\r\n`);
  return {
    body: chunks.join(""),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function collectFormEntries(form: DomElementLike, submitter: DomElementLike | null): [string, string][] {
  const entries: [string, string][] = [];

  for (const control of form.querySelectorAll("[name]")) {
    if (control.hasAttribute("disabled")) {
      continue;
    }

    const controlTag = String(control.tagName).toLowerCase();
    const controlType = String(control.getAttribute("type") || "").toLowerCase();
    if (
      (controlTag === "button" || controlType === "submit" || controlType === "image") &&
      control !== submitter
    ) {
      continue;
    }
    if (controlType === "button" || controlType === "reset" || controlType === "file") {
      continue;
    }

    const isCheckable = controlType === "checkbox" || controlType === "radio";
    const isChecked = Boolean(control.checked) || control.hasAttribute("checked");
    if (isCheckable && !isChecked) {
      continue;
    }

    const controlName = control.getAttribute("name");
    if (controlName !== null) {
      const rawValue = control.value !== undefined && control.value !== ""
        ? String(control.value)
        : (isCheckable && !control.hasAttribute("value") ? "on" : String(control.value || ""));
      entries.push([controlName, rawValue]);
    }
  }

  return entries;
}

export function getElementText(handleId: string): string {
  const elem = getElement(handleId);
  return elem?.textContent ?? "";
}

export function getElementInnerHtml(handleId: string): string {
  const elem = getElement(handleId);
  return elem?.innerHTML ?? "";
}

export function getElementOuterHtml(handleId: string): string {
  const elem = getElement(handleId);
  return elem?.outerHTML ?? "";
}

export function getElementAttrs(handleId: string): Record<string, string | null> {
  const elem = getElement(handleId);
  if (!elem) {
    return {};
  }
  return Object.fromEntries(
    elem.getAttributeNames().map((name) => [name, elem.getAttribute(name)]),
  );
}

export function getElementAttribute(handleId: string, name: string): string | null {
  const elem = getElement(handleId);
  if (!elem || typeof elem.getAttribute !== "function") {
    return null;
  }
  return elem.hasAttribute(name) ? elem.getAttribute(name) : null;
}

export function dispatchElementEvent(
  handleId: string,
  eventType: string,
  bubbles = true,
  cancelable = true,
): boolean {
  const elem = getElement(handleId);
  if (!elem) {
    return false;
  }

  const win = getWindowFor(elem);
  const EventCtor = win.Event || globalThis.Event;
  if (EventCtor) {
    const event = new EventCtor(eventType, { bubbles, cancelable });
    return elem.dispatchEvent(event);
  }
  if (elem.ownerDocument && typeof elem.ownerDocument.createEvent === "function") {
    const event = elem.ownerDocument.createEvent("Event");
    event.initEvent(eventType, bubbles, cancelable);
    return elem.dispatchEvent(event);
  }
  return false;
}

function runInlineAttributeHandler(
  target: DomElementLike,
  attrName: string,
  event: Event,
): boolean {
  const code = target.getAttribute(attrName);
  if (!code || !code.trim()) {
    return true;
  }
  try {
    const fn = new Function("event", code);
    const result = fn.call(target, event);
    if (result === false) {
      event.preventDefault();
      return false;
    }
  } catch {
    // Allow subsequent handlers/errors to surface normally without crashing dispatch.
  }
  return !event.defaultPrevented;
}

export function clickElement(handleId: string): void {
  const elem = getElement(handleId);
  if (!elem) {
    return;
  }

  const win = getWindowFor(elem);
  const EventCtor = win.MouseEvent || win.Event || globalThis.Event;
  if (!EventCtor) {
    return;
  }

  const event = new EventCtor("click", { bubbles: true, cancelable: true });
  const wasHandled = elem.dispatchEvent(event);

  // Execute inline HTML `onclick="..."` attributes bubbling from target to ancestors.
  let inlineTarget: DomElementLike | null = elem;
  while (inlineTarget && inlineTarget.nodeType === 1) {
    runInlineAttributeHandler(inlineTarget, "onclick", event);
    inlineTarget = inlineTarget.parentElement;
  }

  if (!wasHandled || event.defaultPrevented) {
    return;
  }

  const elementTag = String(elem.tagName).toLowerCase();
  const elementType = String(elem.getAttribute("type") || "").toLowerCase();
  if (elementTag === "input" && (elementType === "checkbox" || elementType === "radio")) {
    const wasChecked = Boolean(elem.checked) || elem.hasAttribute("checked");
    if (elementType === "checkbox") {
      setChecked(elem, !wasChecked);
    } else if (!wasChecked) {
      const groupName = elem.getAttribute("name");
      const form = closestForm(elem);
      if (groupName && elem.ownerDocument) {
        for (const candidate of elem.ownerDocument.querySelectorAll("input")) {
          const candidateType = String(candidate.getAttribute("type") || "").toLowerCase();
          if (
            candidate !== elem &&
            candidateType === "radio" &&
            candidate.getAttribute("name") === groupName &&
            closestForm(candidate) === form
          ) {
            setChecked(candidate, false);
          }
        }
      }
      setChecked(elem, true);
    }

    if (Boolean(elem.checked) !== wasChecked) {
      elem.dispatchEvent(new EventCtor("input", { bubbles: true }));
      elem.dispatchEvent(new EventCtor("change", { bubbles: true }));
    }
  }

  const locationObj = (globalThis as Record<string, unknown>).location as { href: string };

  let anchor: DomElementLike | null = elem;
  while (anchor && anchor.nodeType === 1) {
    if (String(anchor.tagName).toLowerCase() === "a") {
      break;
    }
    anchor = anchor.parentElement;
  }

  if (anchor) {
    if (!anchor.hasAttribute("href") || anchor.hasAttribute("download")) {
      return;
    }
    const target = anchor.getAttribute("target");
    if (target && target.toLowerCase() !== "_self") {
      return;
    }
    const hrefAttr = anchor.getAttribute("href") || "";
    try {
      const current = new URL(locationObj.href);
      const next = new URL(hrefAttr, locationObj.href);
      const sameDoc =
        current.origin === next.origin &&
        current.pathname === next.pathname &&
        current.search === next.search;
      if (sameDoc && hrefAttr.includes("#")) {
        (locationObj as unknown as { hash: string }).hash = next.hash;
        return;
      }
    } catch {
      // Fall through to standard location.href assignment.
    }
    locationObj.href = hrefAttr;
    return;
  }

  let submitter: DomElementLike | null = elem;
  while (submitter && submitter.nodeType === 1) {
    const tagName = String(submitter.tagName).toLowerCase();
    const type = String(submitter.getAttribute("type") || "").toLowerCase();
    const isSubmitButton = tagName === "button" && (type === "" || type === "submit");
    const isSubmitInput = tagName === "input" && (type === "submit" || type === "image");
    if (isSubmitButton || isSubmitInput) {
      break;
    }
    submitter = submitter.parentElement;
  }

  if (!submitter) {
    return;
  }

  const form = closestForm(submitter);
  if (!form) {
    return;
  }

  submitForm(form, submitter);
}

function submitForm(
  form: DomElementLike,
  submitter: DomElementLike | null,
  dispatchSubmitEvent = true,
): void {
  const win = getWindowFor(form);
  const EventCtor = win.Event || globalThis.Event;
  if (!EventCtor) {
    return;
  }

  if (dispatchSubmitEvent) {
    const submitEvent = new EventCtor("submit", { bubbles: true, cancelable: true });
    const wasSubmitted = form.dispatchEvent(submitEvent);
    runInlineAttributeHandler(form, "onsubmit", submitEvent);
    if (!wasSubmitted || submitEvent.defaultPrevented) {
      return;
    }
  }

  const formTarget = submitter?.getAttribute("formtarget") || form.getAttribute("target");
  if (formTarget && formTarget.toLowerCase() !== "_self") {
    return;
  }

  const method = String(
    submitter?.getAttribute("formmethod") || form.getAttribute("method") || "get",
  ).toLowerCase().trim();
  if (method !== "get" && method !== "post") {
    return;
  }

  const locationObj = (globalThis as Record<string, unknown>).location as { href: string };
  const formAction =
    submitter?.getAttribute("formaction") || form.getAttribute("action") || locationObj.href;
  const targetUrl = new URL(formAction, locationObj.href);
  const entries = collectFormEntries(form, submitter);

  if (method === "get") {
    const parameters = new URLSearchParams();
    for (const [name, value] of entries) {
      parameters.append(name, value);
    }
    targetUrl.search = parameters.toString() ? "?" + parameters.toString() : "";
    locationObj.href = targetUrl.href;
    return;
  }

  const enctype = String(
    submitter?.getAttribute("formenctype") || form.getAttribute("enctype") ||
      "application/x-www-form-urlencoded",
  ).toLowerCase().trim();

  let body: string;
  let contentType: string;
  if (enctype === "multipart/form-data") {
    const encoded = encodeMultipartFormEntries(entries);
    body = encoded.body;
    contentType = encoded.contentType;
  } else if (enctype === "text/plain") {
    body = entries.map(([name, value]) => `${name}=${value}`).join("\r\n") +
      (entries.length > 0 ? "\r\n" : "");
    contentType = "text/plain; charset=utf-8";
  } else {
    const parameters = new URLSearchParams();
    for (const [name, value] of entries) {
      parameters.append(name, value);
    }
    body = parameters.toString();
    contentType = "application/x-www-form-urlencoded";
  }

  queueNavigation({
    url: targetUrl.href,
    method: "POST",
    body,
    contentType,
  });
}

function setControlValue(elem: DomElementLike, value: string): void {
  const proto = Object.getPrototypeOf(elem);
  const valueSetter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : undefined;
  if (valueSetter) {
    valueSetter.call(elem, value);
  } else {
    elem.value = value;
  }
}

interface ParsedKeyDescriptor {
  key: string;
  code: string;
  keyCode: number;
  charCode: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  sendKeypress: boolean;
}

const SPECIAL_KEYS: Record<string, { key: string; code: string; keyCode: number; charCode?: number; keypress?: boolean }> = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, charCode: 13, keypress: true },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  space: { key: " ", code: "Space", keyCode: 32, charCode: 32, keypress: true },
  " ": { key: " ", code: "Space", keyCode: 32, charCode: 32, keypress: true },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  insert: { key: "Insert", code: "Insert", keyCode: 45 },
};

for (let fn = 1; fn <= 12; fn++) {
  SPECIAL_KEYS[`f${fn}`] = { key: `F${fn}`, code: `F${fn}`, keyCode: 111 + fn };
}

function parseKeySpec(rawSpec: string): ParsedKeyDescriptor {
  let ctrlKey = false;
  let shiftKey = false;
  let altKey = false;
  let metaKey = false;

  let mainKey = rawSpec;
  if (rawSpec.length > 1 && rawSpec.includes("+")) {
    const tokens: string[] = [];
    let current = "";
    for (let i = 0; i < rawSpec.length; i++) {
      if (rawSpec[i] === "+" && current.length > 0 && i < rawSpec.length - 1) {
        tokens.push(current);
        current = "";
      } else {
        current += rawSpec[i];
      }
    }
    if (current.length > 0) {
      tokens.push(current);
    }

    mainKey = tokens.pop() ?? rawSpec;
    for (const mod of tokens) {
      switch (mod.trim().toLowerCase()) {
        case "control":
        case "ctrl":
          ctrlKey = true;
          break;
        case "shift":
          shiftKey = true;
          break;
        case "alt":
          altKey = true;
          break;
        case "meta":
        case "command":
        case "cmd":
          metaKey = true;
          break;
      }
    }
  }

  const special = SPECIAL_KEYS[mainKey.toLowerCase()];
  if (special) {
    return {
      key: special.key,
      code: special.code,
      keyCode: special.keyCode,
      charCode: special.charCode ?? 0,
      ctrlKey,
      shiftKey,
      altKey,
      metaKey,
      sendKeypress: Boolean(special.keypress) && !ctrlKey && !altKey && !metaKey,
    };
  }

  if (mainKey.length === 1) {
    const ch = mainKey;
    const upper = ch.toUpperCase();
    let code = "";
    if (ch >= "a" && ch <= "z") {
      code = `Key${upper}`;
    } else if (ch >= "A" && ch <= "Z") {
      code = `Key${upper}`;
      shiftKey = true;
    } else if (ch >= "0" && ch <= "9") {
      code = `Digit${ch}`;
    }
    return {
      key: ch,
      code,
      keyCode: upper.charCodeAt(0),
      charCode: ch.charCodeAt(0),
      ctrlKey,
      shiftKey,
      altKey,
      metaKey,
      sendKeypress: !ctrlKey && !altKey && !metaKey,
    };
  }

  return {
    key: mainKey,
    code: mainKey,
    keyCode: 0,
    charCode: 0,
    ctrlKey,
    shiftKey,
    altKey,
    metaKey,
    sendKeypress: false,
  };
}

function findDefaultFormSubmitter(form: DomElementLike): DomElementLike | null {
  for (const candidate of form.querySelectorAll("button, input")) {
    if (candidate.hasAttribute("disabled")) {
      continue;
    }
    const tag = String(candidate.tagName).toLowerCase();
    const type = String(candidate.getAttribute("type") || "").toLowerCase();
    if ((tag === "button" && (type === "" || type === "submit")) || (tag === "input" && (type === "submit" || type === "image"))) {
      return candidate;
    }
  }
  return null;
}

function isEditableTextControl(elem: DomElementLike): boolean {
  const tag = String(elem.tagName).toLowerCase();
  if (tag === "textarea") {
    return true;
  }
  if (tag !== "input") {
    return false;
  }
  const type = String(elem.getAttribute("type") || "text").toLowerCase();
  return !new Set(["button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden"]).has(type);
}

export function pressElement(handleId: string, rawKey: string): void {
  const elem = getElement(handleId);
  if (!elem) {
    return;
  }

  const win = getWindowFor(elem);
  const KeyboardEventCtor =
    win.KeyboardEvent ||
    ((globalThis as Record<string, unknown>).KeyboardEvent as DomWindowLike["KeyboardEvent"]) ||
    win.Event ||
    globalThis.Event;
  if (!KeyboardEventCtor) {
    return;
  }

  const parsed = parseKeySpec(rawKey);
  const baseInit: KeyboardEventInitLike = {
    bubbles: true,
    cancelable: true,
    key: parsed.key,
    code: parsed.code,
    keyCode: parsed.keyCode,
    which: parsed.keyCode,
    charCode: 0,
    ctrlKey: parsed.ctrlKey,
    shiftKey: parsed.shiftKey,
    altKey: parsed.altKey,
    metaKey: parsed.metaKey,
  };

  const keydownEvent = new KeyboardEventCtor("keydown", baseInit);
  const keydownAllowed = elem.dispatchEvent(keydownEvent);
  let defaultCancelled = !keydownAllowed || keydownEvent.defaultPrevented;

  if (!defaultCancelled && parsed.sendKeypress) {
    const keypressEvent = new KeyboardEventCtor("keypress", {
      ...baseInit,
      charCode: parsed.charCode,
      which: parsed.charCode || parsed.keyCode,
    });
    const keypressAllowed = elem.dispatchEvent(keypressEvent);
    if (!keypressAllowed || keypressEvent.defaultPrevented) {
      defaultCancelled = true;
    }
  }

  if (!defaultCancelled) {
    const tag = String(elem.tagName).toLowerCase();
    const type = String(elem.getAttribute("type") || "").toLowerCase();
    const hasCommandModifier = parsed.ctrlKey || parsed.altKey || parsed.metaKey;

    const isActivatableButton =
      tag === "button" ||
      (tag === "input" && (type === "submit" || type === "button" || type === "reset" || type === "image"));
    const isLink = tag === "a" && elem.hasAttribute("href");

    if (!hasCommandModifier && ((isActivatableButton && (parsed.key === "Enter" || parsed.key === " ")) || (isLink && parsed.key === "Enter"))) {
      clickElement(handleId);
    } else if (!hasCommandModifier && parsed.key === "Enter" && tag === "textarea") {
      setControlValue(elem, `${String(elem.value ?? "")}\n`);
      const EventCtor = win.Event || globalThis.Event;
      if (EventCtor) {
        elem.dispatchEvent(new EventCtor("input", { bubbles: true, cancelable: true }));
      }
    } else if (!hasCommandModifier && parsed.key === "Enter" && (tag === "input" || tag === "select")) {
      const form = closestForm(elem);
      if (form) {
        submitForm(form, findDefaultFormSubmitter(form));
      }
    } else if (!hasCommandModifier && isEditableTextControl(elem)) {
      const currentVal = String(elem.value ?? "");
      if (parsed.key === "Backspace") {
        if (currentVal.length > 0) {
          setControlValue(elem, currentVal.slice(0, -1));
          const EventCtor = win.Event || globalThis.Event;
          if (EventCtor) {
            elem.dispatchEvent(new EventCtor("input", { bubbles: true, cancelable: true }));
          }
        }
      } else if (parsed.key.length === 1) {
        setControlValue(elem, currentVal + parsed.key);
        const EventCtor = win.Event || globalThis.Event;
        if (EventCtor) {
          elem.dispatchEvent(new EventCtor("input", { bubbles: true, cancelable: true }));
        }
      }
    }
  }

  const keyupEvent = new KeyboardEventCtor("keyup", baseInit);
  elem.dispatchEvent(keyupEvent);
}

export function typeElement(handleId: string, text: string): void {
  const elem = getElement(handleId);
  if (!elem) {
    return;
  }

  setControlValue(elem, text);

  const win = getWindowFor(elem);
  const EventCtor = win.Event || globalThis.Event;

  const dispatchEventByName = (eventName: string): void => {
    try {
      if (EventCtor) {
        const evt = new EventCtor(eventName, { bubbles: true, cancelable: true });
        elem.dispatchEvent(evt);
      } else if (elem.ownerDocument && typeof elem.ownerDocument.createEvent === "function") {
        const evt = elem.ownerDocument.createEvent("Event");
        evt.initEvent(eventName, true, true);
        elem.dispatchEvent(evt);
      }
    } catch {
      // Ignore synthetic event errors in partial DOM implementations
    }
  };

  dispatchEventByName("input");
  dispatchEventByName("change");
  dispatchEventByName("blur");
}

const NativeFormData = globalThis.FormData;

class PhantomFormData extends NativeFormData {
  constructor(form?: unknown, submitter?: unknown) {
    if (
      form !== undefined &&
      form !== null &&
      typeof form === "object" &&
      typeof (form as DomElementLike).querySelectorAll === "function" &&
      String((form as DomElementLike).tagName || "").toLowerCase() === "form"
    ) {
      super();
      const formEl = form as DomElementLike;
      const submitterEl =
        submitter !== undefined && submitter !== null && typeof submitter === "object"
          ? (submitter as DomElementLike)
          : null;
      for (const [name, value] of collectFormEntries(formEl, submitterEl)) {
        this.append(name, value);
      }
      return;
    }
    super(form as HTMLFormElement | undefined);
  }
}

export function installFormMethods(): void {
  const g = globalThis as Record<string, unknown>;
  g.FormData = PhantomFormData;
  const win = g.window as Record<string, unknown> | undefined;
  if (win) {
    win.FormData = PhantomFormData;
  }

  const prototypes = new Set<Record<string, unknown>>();
  const formCtor = (g.HTMLFormElement ?? win?.HTMLFormElement) as
    | { prototype?: Record<string, unknown> }
    | undefined;
  if (formCtor?.prototype) {
    prototypes.add(formCtor.prototype);
  }
  const doc = g.document as { createElement?: (tag: string) => unknown } | undefined;
  if (doc && typeof doc.createElement === "function") {
    const sampleForm = doc.createElement("form");
    const sampleProto = sampleForm && typeof sampleForm === "object"
      ? (Object.getPrototypeOf(sampleForm) as Record<string, unknown> | null)
      : null;
    if (sampleProto && sampleProto !== Object.prototype) {
      prototypes.add(sampleProto);
    }
  }
  for (const proto of prototypes) {
    proto.submit = function (this: DomElementLike): void {
      submitForm(this, null, false);
    };
    proto.requestSubmit = function (this: DomElementLike, submitter?: DomElementLike | null): void {
      submitForm(this, submitter ?? null, true);
    };
  }
}
