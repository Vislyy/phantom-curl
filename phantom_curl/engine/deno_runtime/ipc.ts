/**
 * IPC Protocol Handler
 *
 * Routes incoming Python JSON requests (`eval`, `initDOM`, `call`) to the
 * corresponding runtime handler. All internal bridge functions live strictly
 * inside the private `rpcHandlers` map — nothing `__phantom_*` is exposed on
 * `globalThis`.
 */

import {
  clearConsoleMessages,
  takeConsoleMessages,
} from "./browser_apis.ts";
import {
  configureNavigatorLanguages,
  getDocumentScripts,
  hasDocument,
  initDOM,
  installBrowserEnvironment,
  isExecutingClassicScript,
  querySelectorAllHandles,
  querySelectorHandle,
  serializeDocument,
  setCurrentScript,
} from "./dom.ts";
import { evalClassicScript } from "./script_scope.ts";
import {
  clickElement,
  dispatchElementEvent,
  getElementAttribute,
  getElementAttrs,
  getElementInnerHtml,
  getElementOuterHtml,
  getElementText,
  installFormMethods,
  pressElement,
  typeElement,
} from "./elements.ts";
import {
  fireDomContentLoaded,
  fireWindowLoad,
  initializeFormControlDefaults,
  installCookieBridge,
  installDocumentLifecycle,
  installHistoryBridge,
  installNavigationBridge,
  replaceDocumentCookie,
  takeCookieWrites,
  takePendingNavigations,
} from "./navigation.ts";
import {
  type CompletedNetworkResult,
  completeFetch,
  completeXhr,
  installFetchBridge,
  installXhrBridge,
  takeFetches,
  takeXhrs,
} from "./network.ts";
import {
  installLocalStorage,
  installSessionStorage,
  takeLocalStorageOperations,
  takeSessionStorageOperations,
} from "./storage.ts";
import {
  installTimerBridge,
  nextTimerDelay,
  runTimer,
  takeDueTimers,
} from "./timers.ts";

// Baseline browser environment (`navigator`, `screen`, viewport).
installBrowserEnvironment();

type RpcHandler = (...args: unknown[]) => unknown;

interface PageInitOptions {
  cookieString?: string;
  localStorageEntries?: [string, string][];
  sessionStorageEntries?: [string, string][];
}

function initPageBridges(options: PageInitOptions = {}): void {
  clearConsoleMessages();
  installCookieBridge(options.cookieString ?? "");
  installNavigationBridge();
  installHistoryBridge();
  initializeFormControlDefaults();
  installFormMethods();
  installDocumentLifecycle();
  installLocalStorage(options.localStorageEntries ?? []);
  installFetchBridge();
  installXhrBridge();
  installTimerBridge();
  installSessionStorage(options.sessionStorageEntries ?? []);
}

function pollPageState(): Record<string, unknown> {
  const docLoaded = hasDocument();
  return {
    localStorageOps: takeLocalStorageOperations(),
    sessionStorageOps: takeSessionStorageOperations(),
    cookieWrites: takeCookieWrites(),
    fetches: takeFetches(),
    xhrs: takeXhrs(),
    dueTimers: takeDueTimers(),
    nextTimerDelay: nextTimerDelay(),
    navigations: takePendingNavigations(),
    consoleMessages: takeConsoleMessages(),
    hasDocument: docLoaded,
    scripts: docLoaded ? getDocumentScripts() : [],
  };
}

const rpcHandlers: Record<string, RpcHandler> = {
  // Batch page setup & runtime polling (single-roundtrip helpers)
  "page.init": (options) => initPageBridges((options ?? {}) as PageInitOptions),
  "page.pollState": () => pollPageState(),

  // Native V8 ES Modules
  "module.import": async (url) => {
    await import(String(url));
  },

  // Timers
  "timers.install": () => installTimerBridge(),
  "timers.takeDue": () => takeDueTimers(),
  "timers.run": (id) => runTimer(Number(id)),
  "timers.nextDelay": () => nextTimerDelay(),

  // DOM
  "dom.configureNavigatorLanguages": (languages) =>
    configureNavigatorLanguages(languages as string[]),
  "dom.hasDocument": () => hasDocument(),
  "dom.serialize": () => serializeDocument(),
  "dom.getScripts": () => getDocumentScripts(),
  "dom.querySelector": (selector) => querySelectorHandle(String(selector)),
  "dom.querySelectorAll": (selector) => querySelectorAllHandles(String(selector)),
  "dom.setCurrentScript": (nodeId, isClassic) =>
    setCurrentScript(
      nodeId === null || nodeId === undefined ? null : String(nodeId),
      Boolean(isClassic),
    ),

  // Elements
  "element.text": (handleId) => getElementText(String(handleId)),
  "element.innerHtml": (handleId) => getElementInnerHtml(String(handleId)),
  "element.outerHtml": (handleId) => getElementOuterHtml(String(handleId)),
  "element.attrs": (handleId) => getElementAttrs(String(handleId)),
  "element.getAttribute": (handleId, name) => getElementAttribute(String(handleId), String(name)),
  "element.click": (handleId) => clickElement(String(handleId)),
  "element.type": (handleId, text) => typeElement(String(handleId), String(text)),
  "element.press": (handleId, key) => pressElement(String(handleId), String(key)),
  "element.dispatchEvent": (handleId, eventType, bubbles = true, cancelable = true) =>
    dispatchElementEvent(String(handleId), String(eventType), Boolean(bubbles), Boolean(cancelable)),

  // Network
  "network.installFetch": () => installFetchBridge(),
  "network.takeFetches": () => takeFetches(),
  "network.completeFetch": (id, result) =>
    completeFetch(
      Number(id),
      (typeof result === "string" ? JSON.parse(result) : result) as CompletedNetworkResult,
    ),
  "network.installXhr": () => installXhrBridge(),
  "network.takeXhrs": () => takeXhrs(),
  "network.completeXhr": (id, result) =>
    completeXhr(
      Number(id),
      (typeof result === "string" ? JSON.parse(result) : result) as CompletedNetworkResult,
    ),

  // Navigation, history, cookies, lifecycle, forms
  "navigation.install": () => installNavigationBridge(),
  "navigation.takePending": () => takePendingNavigations(),
  "history.install": () => installHistoryBridge(),
  "forms.initDefaults": () => initializeFormControlDefaults(),
  "lifecycle.install": () => installDocumentLifecycle(),
  "lifecycle.fireDomContentLoaded": () => fireDomContentLoaded(),
  "lifecycle.fireWindowLoad": () => fireWindowLoad(),
  "cookies.install": (cookieString) => installCookieBridge(String(cookieString)),
  "cookies.takeWrites": () => takeCookieWrites(),
  "cookies.replace": (cookieString) => replaceDocumentCookie(String(cookieString)),

  // Storage
  "storage.installLocal": (entries) => installLocalStorage(entries as [string, string][]),
  "storage.takeLocalOps": () => takeLocalStorageOperations(),
  "storage.installSession": (entries) => installSessionStorage(entries as [string, string][]),
  "storage.takeSessionOps": () => takeSessionStorageOperations(),

  // Console
  "console.takeMessages": () => takeConsoleMessages(),
};

interface EvalRequest {
  type: "eval";
  code: string;
  id: number;
}

interface InitDOMRequest {
  type: "initDOM";
  html: string;
  url: string;
  referrer?: string | null;
  id: number;
}

interface CallRequest {
  type: "call";
  method: string;
  args?: unknown[];
  id: number;
}

interface ResultResponse {
  type: "result";
  value: unknown;
  id: number;
}

interface ErrorResponse {
  type: "error";
  message: string;
  stack?: string;
  id: number;
}

type Request = EvalRequest | InitDOMRequest | CallRequest;
type Response = ResultResponse | ErrorResponse;

export function handleRequest(request: Request): Promise<Response> | Response {
  switch (request.type) {
    case "eval":
      return handleEval(request);
    case "initDOM":
      return handleInitDOM(request);
    case "call":
      return handleCall(request);
    default: {
      const unknownRequest = request as { type?: unknown; id?: number };
      return {
        type: "error",
        message: `Unknown request type: ${String(unknownRequest.type)}`,
        id: unknownRequest.id ?? 0,
      };
    }
  }
}

function handleEval(request: EvalRequest): ResultResponse | ErrorResponse {
  try {
    const result = isExecutingClassicScript()
      ? evalClassicScript(request.code)
      : (0, eval)(request.code);
    return {
      type: "result",
      value: serializeValue(result),
      id: request.id,
    };
  } catch (error) {
    return {
      type: "error",
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      id: request.id,
    };
  }
}

function handleInitDOM(request: InitDOMRequest): ResultResponse | ErrorResponse {
  try {
    initDOM(request.html, request.url, request.referrer);
    return {
      type: "result",
      value: null,
      id: request.id,
    };
  } catch (error) {
    return {
      type: "error",
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      id: request.id,
    };
  }
}

async function handleCall(request: CallRequest): Promise<ResultResponse | ErrorResponse> {
  const handler = Object.prototype.hasOwnProperty.call(rpcHandlers, request.method)
    ? rpcHandlers[request.method]
    : undefined;

  if (!handler) {
    return {
      type: "error",
      message: `Unknown RPC method: ${request.method}`,
      id: request.id,
    };
  }

  try {
    const args = Array.isArray(request.args) ? request.args : [];
    const result = await handler(...args);
    return {
      type: "result",
      value: serializeValue(result),
      id: request.id,
    };
  } catch (error) {
    return {
      type: "error",
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      id: request.id,
    };
  }
}

function serializeValue(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) {
    return null;
  }

  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    return value.map((item) => serializeValue(item, seen));
  }

  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      if (seen.has(value)) {
        return "[Circular]";
      }
      seen.add(value);
      const result: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(value)) {
        result[key] = serializeValue(val, seen);
      }
      return result;
    }
  }

  try {
    return String(value);
  } catch {
    return "[Object]";
  }
}
