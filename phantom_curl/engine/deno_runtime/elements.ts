/**
 * Element Interaction Bridge for PhantomCurl Deno Runtime
 *
 * Implements DOM element inspection (`text`, `innerHTML`, `outerHTML`, `attrs`,
 * `getAttribute`) and user interactions (`click`, `type`, `dispatchEvent`)
 * operating on element handles registered in `globalThis.__phantom_elements`.
 */

interface LegacyEvent {
  initEvent(type: string, bubbles?: boolean, cancelable?: boolean): void;
}

interface DomWindowLike {
  Event?: new (type: string, init?: EventInit) => Event;
  MouseEvent?: new (type: string, init?: EventInit) => Event;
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
  const elements = (globalThis as Record<string, unknown>).__phantom_elements as
    | Record<string, DomElementLike>
    | undefined;
  return elements ? (elements[handleId] ?? null) : null;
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

export function getElementAttrs(handleId: string): string {
  const elem = getElement(handleId);
  if (!elem) {
    return "{}";
  }
  const attributes = Object.fromEntries(
    elem.getAttributeNames().map((name) => [name, elem.getAttribute(name)]),
  );
  return JSON.stringify(attributes);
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
    locationObj.href = anchor.getAttribute("href") || "";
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

  const submitEvent = new EventCtor("submit", { bubbles: true, cancelable: true });
  const wasSubmitted = form.dispatchEvent(submitEvent);
  if (!wasSubmitted || submitEvent.defaultPrevented) {
    return;
  }

  const formTarget = submitter.getAttribute("formtarget") || form.getAttribute("target");
  if (formTarget && formTarget.toLowerCase() !== "_self") {
    return;
  }

  const method = String(
    submitter.getAttribute("formmethod") || form.getAttribute("method") || "get",
  ).toLowerCase();
  if (method !== "get") {
    return;
  }

  const formAction =
    submitter.getAttribute("formaction") || form.getAttribute("action") || locationObj.href;
  const targetUrl = new URL(formAction, locationObj.href);
  const parameters = new URLSearchParams();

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
    const isChecked = Boolean(control.checked) || control.hasAttribute("checked");
    if ((controlType === "checkbox" || controlType === "radio") && !isChecked) {
      continue;
    }

    const controlName = control.getAttribute("name");
    if (controlName !== null) {
      parameters.append(controlName, String(control.value || ""));
    }
  }

  targetUrl.search = parameters.toString() ? "?" + parameters.toString() : "";
  locationObj.href = targetUrl.href;
}

export function typeElement(handleId: string, text: string): void {
  const elem = getElement(handleId);
  if (!elem) {
    return;
  }

  const proto = Object.getPrototypeOf(elem);
  const valueSetter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : undefined;
  if (valueSetter) {
    valueSetter.call(elem, text);
  } else {
    elem.value = text;
  }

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

/**
 * Register element inspection and interaction hooks on `globalThis`.
 */
export function registerElementsBridge(): void {
  const g = globalThis as Record<string, unknown>;
  g.__phantom_element_text = getElementText;
  g.__phantom_element_inner_html = getElementInnerHtml;
  g.__phantom_element_outer_html = getElementOuterHtml;
  g.__phantom_element_attrs = getElementAttrs;
  g.__phantom_element_get_attribute = getElementAttribute;
  g.__phantom_element_click = clickElement;
  g.__phantom_element_type = typeElement;
  g.__phantom_element_dispatch_event = dispatchElementEvent;
}
