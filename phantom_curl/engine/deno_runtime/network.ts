/**
 * Network Bridges for PhantomCurl Deno Runtime
 *
 * Queues `fetch()` and `XMLHttpRequest` calls in Deno so Python's
 * `FetchInterceptor` performs the real TLS-impersonated HTTP request through
 * `curl_cffi` and delivers the result back into JavaScript.
 */

export interface QueuedRequest {
  id: number;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  redirect?: string;
}

export interface CompletedNetworkResult {
  error?: string;
  ok?: boolean;
  status?: number;
  url?: string;
  redirected?: boolean;
  headers?: Record<string, string>;
  text?: string;
}

interface FetchResponseFacade {
  ok: boolean;
  status: number;
  statusText: string;
  type: string;
  url: string;
  redirected: boolean;
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
  bodyUsed: boolean;
  text: () => Promise<string>;
  json: () => Promise<unknown>;
  arrayBuffer: () => Promise<ArrayBuffer>;
  bytes: () => Promise<Uint8Array>;
  blob: () => Promise<Blob>;
  clone: () => FetchResponseFacade;
}

interface FetchResolver {
  resolve: (response: FetchResponseFacade) => void;
  reject: (reason?: unknown) => void;
  signal: AbortSignal | null;
  abortHandler: (() => void) | null;
}

interface XhrEvent {
  type: string;
  target: PhantomXMLHttpRequest;
  currentTarget: PhantomXMLHttpRequest;
  lengthComputable?: boolean;
  loaded?: number;
  total?: number;
}

type XhrEventHandler = ((this: PhantomXMLHttpRequest, event: XhrEvent) => void) | null;
type XhrEventListener = ((event: XhrEvent) => void) | { handleEvent(event: XhrEvent): void };

interface XhrListenerRecord {
  listener: XhrEventListener;
  once: boolean;
}

class PhantomXMLHttpRequestUpload {
  onprogress: ((event: unknown) => void) | null = null;
  onload: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onabort: ((event: unknown) => void) | null = null;
  onloadstart: ((event: unknown) => void) | null = null;
  onloadend: ((event: unknown) => void) | null = null;
  ontimeout: ((event: unknown) => void) | null = null;
  addEventListener(_type: string, _listener: unknown, _options?: unknown): void {}
  removeEventListener(_type: string, _listener: unknown, _options?: unknown): void {}
  dispatchEvent(_event: unknown): boolean {
    return true;
  }
}

// --- Fetch state ---
let pendingFetches: QueuedRequest[] = [];
let fetchResolvers: Record<number, FetchResolver> = Object.create(null);
let nextFetchId = 0;

// --- XHR state ---
let pendingXhrs: QueuedRequest[] = [];
let xhrInstances: Record<number, PhantomXMLHttpRequest> = Object.create(null);
let nextXhrId = 0;

const NativeRequest = globalThis.Request;

class PhantomRequest extends NativeRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    if (typeof input === "string") {
      const baseHref = ((globalThis as Record<string, unknown>).location as { href?: string } | undefined)?.href;
      if (baseHref && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(input)) {
        try {
          super(new URL(input, baseHref).href, init);
          return;
        } catch {
          // Fall through to native Request error handling.
        }
      }
    }
    super(input, init);
  }
}

function serializeFetchHeaders(headers: unknown): Record<string, string> {
  if (headers instanceof Headers) {
    const serialized: Record<string, string> = Object.create(null);
    for (const [name, value] of headers) {
      serialized[name] = value;
    }
    return serialized;
  }
  if (Array.isArray(headers)) {
    const serialized: Record<string, string> = Object.create(null);
    for (const entry of headers) {
      if (Array.isArray(entry) && entry.length >= 2) {
        serialized[String(entry[0])] = String(entry[1]);
      }
    }
    return serialized;
  }
  return (headers ?? {}) as Record<string, string>;
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, name: string): boolean {
  const targetName = String(name).toLowerCase();
  return Object.keys(headers).some((headerName) => headerName.toLowerCase() === targetName);
}

function escapeFormDataName(name: string): string {
  return String(name).replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");
}

function serializeFormData(
  formData: FormData,
  headers: Record<string, string>,
): { body: string; headers: Record<string, string> } {
  const boundary = "----PhantomCurlFormBoundary" + Math.random().toString(16).slice(2);
  const chunks: string[] = [];
  for (const [name, value] of formData) {
    chunks.push(
      "--" + boundary + "\r\n" +
        'Content-Disposition: form-data; name="' + escapeFormDataName(name) + '"\r\n\r\n' +
        String(value) + "\r\n",
    );
  }
  chunks.push("--" + boundary + "--\r\n");

  const formHeaders: Record<string, string> = Object.create(null);
  for (const headerName of Object.keys(headers)) {
    formHeaders[headerName] = headers[headerName];
  }
  if (!hasHeaderCaseInsensitive(formHeaders, "Content-Type")) {
    formHeaders["content-type"] = "multipart/form-data; boundary=" + boundary;
  }

  return { body: chunks.join(""), headers: formHeaders };
}

function cleanupFetchAbort(resolver: FetchResolver): void {
  if (resolver.signal && resolver.abortHandler) {
    resolver.signal.removeEventListener("abort", resolver.abortHandler);
  }
}

export function installFetchBridge(): void {
  pendingFetches = [];
  fetchResolvers = Object.create(null);
  nextFetchId = 0;

  const g = globalThis as Record<string, unknown>;
  g.Request = PhantomRequest;
  const win = g.window as Record<string, unknown> | undefined;
  if (win) {
    win.Request = PhantomRequest;
  }

  g.fetch = function fetch(input: unknown, init?: Record<string, unknown>): Promise<FetchResponseFacade> {
    return new Promise((resolve, reject) => {
      let url: string;
      let requestMethod: string | undefined;
      let requestHeadersSource: unknown = undefined;
      let requestRedirect: string | undefined;
      let requestSignal: unknown = undefined;
      let requestObj: Request | null = null;

      if (typeof input === "string") {
        url = input;
      } else if (input instanceof URL) {
        url = input.href;
      } else if (input instanceof NativeRequest) {
        requestObj = input;
        url = input.url;
        requestMethod = input.method;
        requestHeadersSource = input.headers;
        requestRedirect = input.redirect;
        requestSignal = input.signal;
      } else {
        reject(new TypeError("PhantomCurl fetch requires a string, URL, or Request input"));
        return;
      }

      const options = init === undefined ? {} : init;
      if (options === null || typeof options !== "object") {
        reject(new TypeError("PhantomCurl fetch options must be an object"));
        return;
      }

      const rawSignal = options.signal !== undefined ? options.signal : requestSignal;
      const signal = rawSignal === undefined || rawSignal === null ? null : rawSignal;
      if (signal !== null && !(signal instanceof AbortSignal)) {
        reject(new TypeError("PhantomCurl fetch signal must be an AbortSignal"));
        return;
      }
      if (signal !== null && signal.aborted) {
        reject(signal.reason);
        return;
      }

      const method = options.method !== undefined ? String(options.method) : (requestMethod ?? "GET");
      const redirect = options.redirect !== undefined ? String(options.redirect) : (requestRedirect ?? "follow");
      if (redirect !== "follow" && redirect !== "manual" && redirect !== "error") {
        reject(new TypeError(`Unsupported fetch redirect mode: ${redirect}`));
        return;
      }
      const rawHeaders = options.headers !== undefined ? options.headers : (requestHeadersSource ?? {});
      const headers = serializeFetchHeaders(rawHeaders);

      const enqueueRequest = (rawBody: unknown): void => {
        const id = ++nextFetchId;
        let body: unknown = rawBody;
        let requestHeaders: Record<string, string> = headers;

        if (rawBody instanceof FormData) {
          const serializedFormData = serializeFormData(rawBody, headers);
          body = serializedFormData.body;
          requestHeaders = serializedFormData.headers;
        } else if (rawBody instanceof URLSearchParams) {
          body = rawBody.toString();
          requestHeaders = { ...headers };
          if (!hasHeaderCaseInsensitive(requestHeaders, "Content-Type")) {
            requestHeaders["content-type"] = "application/x-www-form-urlencoded;charset=UTF-8";
          }
        }

        const abortHandler = (): void => {
          const pendingIndex = pendingFetches.findIndex((request) => request.id === id);
          if (pendingIndex !== -1) {
            pendingFetches.splice(pendingIndex, 1);
          }
          delete fetchResolvers[id];
          reject(signal?.reason);
        };

        fetchResolvers[id] = {
          resolve,
          reject,
          signal,
          abortHandler: signal === null ? null : abortHandler,
        };

        pendingFetches.push({
          id,
          url,
          method,
          headers: requestHeaders,
          body,
          redirect,
        });

        if (signal !== null) {
          signal.addEventListener("abort", abortHandler, { once: true });
        }
      };

      if (options.body !== undefined) {
        enqueueRequest(options.body);
      } else if (requestObj !== null && requestObj.body !== null && method.toUpperCase() !== "GET" && method.toUpperCase() !== "HEAD") {
        requestObj.clone().text().then(
          (textBody) => enqueueRequest(textBody),
          (err) => reject(err),
        );
      } else {
        enqueueRequest(null);
      }
    });
  };
}

export function takeFetches(): QueuedRequest[] {
  const pending = pendingFetches;
  pendingFetches = [];
  return pending;
}

export function completeFetch(id: number, result: CompletedNetworkResult): void {
  const resolver = fetchResolvers[id];
  delete fetchResolvers[id];
  if (!resolver) {
    return;
  }
  cleanupFetchAbort(resolver);

  if (result.error) {
    resolver.reject(new TypeError(result.error));
    return;
  }

  const body = result.text ?? "";
  const buildResponse = (): FetchResponseFacade => {
    const responseHeaders = new Headers(result.headers ?? {});
    const contentType = responseHeaders.get("content-type") ?? "";
    const encodeBytes = (): Uint8Array<ArrayBuffer> => new TextEncoder().encode(body);
    let used = false;
    const markUsed = (): void => {
      used = true;
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = encodeBytes();
        if (bytes.byteLength > 0) {
          controller.enqueue(bytes);
        }
        controller.close();
      },
    });
    return {
      ok: Boolean(result.ok),
      status: result.status ?? 0,
      statusText: (result.status ?? 0) === 200 ? "OK" : "",
      type: "basic",
      url: result.url ?? "",
      redirected: Boolean(result.redirected),
      headers: responseHeaders,
      body: stream,
      get bodyUsed(): boolean {
        return used;
      },
      text: () => {
        markUsed();
        return Promise.resolve(body);
      },
      json: () => {
        markUsed();
        try {
          return Promise.resolve(JSON.parse(body));
        } catch (error) {
          return Promise.reject(error);
        }
      },
      bytes: () => {
        markUsed();
        return Promise.resolve(encodeBytes());
      },
      arrayBuffer: () => {
        markUsed();
        const bytes = encodeBytes();
        return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      },
      blob: () => {
        markUsed();
        return Promise.resolve(new Blob([body], { type: contentType }));
      },
      clone: () => buildResponse(),
    };
  };
  resolver.resolve(buildResponse());
}

class PhantomXMLHttpRequest {
  static readonly UNSENT = 0;
  static readonly OPENED = 1;
  static readonly HEADERS_RECEIVED = 2;
  static readonly LOADING = 3;
  static readonly DONE = 4;

  readonly UNSENT = PhantomXMLHttpRequest.UNSENT;
  readonly OPENED = PhantomXMLHttpRequest.OPENED;
  readonly HEADERS_RECEIVED = PhantomXMLHttpRequest.HEADERS_RECEIVED;
  readonly LOADING = PhantomXMLHttpRequest.LOADING;
  readonly DONE = PhantomXMLHttpRequest.DONE;
  readonly upload = new PhantomXMLHttpRequestUpload();

  readyState: number = PhantomXMLHttpRequest.UNSENT;
  status = 0;
  statusText = "";
  responseText = "";
  response: unknown = "";
  responseURL = "";
  responseType = "";
  withCredentials = false;
  timeout = 0;
  onreadystatechange: XhrEventHandler = null;
  onloadstart: XhrEventHandler = null;
  onprogress: XhrEventHandler = null;
  onload: XhrEventHandler = null;
  onerror: XhrEventHandler = null;
  onabort: XhrEventHandler = null;
  onloadend: XhrEventHandler = null;
  ontimeout: XhrEventHandler = null;

  _method: string | null = null;
  _url: string | null = null;
  _requestHeaders: Record<string, string> = Object.create(null);
  _responseHeaders: Record<string, string> = Object.create(null);
  _sent = false;
  _requestId: number | null = null;
  _listeners: Map<string, XhrListenerRecord[]> = new Map();

  addEventListener(
    type: string,
    listener: XhrEventListener | null | undefined,
    options?: boolean | { once?: boolean; capture?: boolean },
  ): void {
    if (!listener || (typeof listener !== "function" && typeof listener.handleEvent !== "function")) {
      return;
    }
    const eventType = String(type);
    const once = typeof options === "object" && options !== null ? Boolean(options.once) : false;
    let list = this._listeners.get(eventType);
    if (!list) {
      list = [];
      this._listeners.set(eventType, list);
    }
    if (!list.some((item) => item.listener === listener)) {
      list.push({ listener, once });
    }
  }

  removeEventListener(type: string, listener: XhrEventListener | null | undefined): void {
    const list = this._listeners.get(String(type));
    if (!list || !listener) {
      return;
    }
    const idx = list.findIndex((item) => item.listener === listener);
    if (idx !== -1) {
      list.splice(idx, 1);
    }
  }

  dispatchEvent(event: XhrEvent): boolean {
    const type = String(event?.type ?? "");
    if (!type) {
      return true;
    }
    this._dispatch(type as "readystatechange" | "loadstart" | "progress" | "load" | "error" | "abort" | "loadend" | "timeout");
    return true;
  }

  overrideMimeType(_mime: string): void {}

  _dispatch(
    type: "readystatechange" | "loadstart" | "progress" | "load" | "error" | "abort" | "loadend" | "timeout",
    extra?: { lengthComputable?: boolean; loaded?: number; total?: number },
  ): void {
    const event: XhrEvent = { type, target: this, currentTarget: this, ...extra };
    const handler = this[`on${type}`];
    if (typeof handler === "function") {
      handler.call(this, event);
    }
    const list = this._listeners.get(type);
    if (list && list.length > 0) {
      for (const record of [...list]) {
        if (record.once) {
          this.removeEventListener(type, record.listener);
        }
        if (typeof record.listener === "function") {
          record.listener.call(this, event);
        } else {
          record.listener.handleEvent(event);
        }
      }
    }
  }

  _setReadyState(nextState: number): void {
    this.readyState = nextState;
    this._dispatch("readystatechange");
  }

  open(method: string, url: string, async?: boolean): void {
    if (async === false) {
      throw new TypeError("PhantomCurl XMLHttpRequest only supports asynchronous requests");
    }

    this._method = String(method);
    this._url = String(url);
    this.status = 0;
    this.statusText = "";
    this.responseText = "";
    this.response = this.responseType === "json" ? null : "";
    this.responseURL = "";
    this._requestHeaders = Object.create(null);
    this._responseHeaders = Object.create(null);
    this._sent = false;
    this._requestId = null;
    this._setReadyState(PhantomXMLHttpRequest.OPENED);
  }

  setRequestHeader(name: string, value: string): void {
    if (this.readyState !== PhantomXMLHttpRequest.OPENED || this._sent) {
      throw new Error("setRequestHeader() requires an opened, unsent XMLHttpRequest");
    }

    const requestedName = String(name);
    const existingName = Object.keys(this._requestHeaders).find(
      (headerName) => headerName.toLowerCase() === requestedName.toLowerCase(),
    );
    const headerName = existingName === undefined ? requestedName : existingName;
    const headerValue = String(value);
    this._requestHeaders[headerName] = existingName === undefined
      ? headerValue
      : this._requestHeaders[headerName] + ", " + headerValue;
  }

  send(body?: unknown): void {
    if (this.readyState !== PhantomXMLHttpRequest.OPENED || this._sent) {
      throw new Error("send() requires an opened, unsent XMLHttpRequest");
    }

    const headers: Record<string, string> = Object.create(null);
    for (const name of Object.keys(this._requestHeaders)) {
      headers[name] = this._requestHeaders[name];
    }

    const enqueue = (serializedBody: string | null, finalHeaders: Record<string, string>): void => {
      const id = ++nextXhrId;
      this._requestId = id;
      xhrInstances[id] = this;
      pendingXhrs.push({
        id,
        url: this._url ?? "",
        method: this._method ?? "GET",
        headers: finalHeaders,
        body: serializedBody,
      });
      this._dispatch("loadstart");
    };

    this._sent = true;

    if (body === undefined || body === null) {
      enqueue(null, headers);
      return;
    }

    if (typeof body === "string") {
      if (!hasHeaderCaseInsensitive(headers, "content-type")) {
        headers["content-type"] = "text/plain;charset=UTF-8";
      }
      enqueue(body, headers);
      return;
    }

    if (body instanceof FormData) {
      const serialized = serializeFormData(body, headers);
      enqueue(serialized.body, serialized.headers);
      return;
    }

    if (body instanceof URLSearchParams) {
      if (!hasHeaderCaseInsensitive(headers, "content-type")) {
        headers["content-type"] = "application/x-www-form-urlencoded;charset=UTF-8";
      }
      enqueue(body.toString(), headers);
      return;
    }

    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      const bytes = body instanceof ArrayBuffer
        ? new Uint8Array(body)
        : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      enqueue(new TextDecoder().decode(bytes), headers);
      return;
    }

    if (typeof Blob !== "undefined" && body instanceof Blob) {
      if (body.type && !hasHeaderCaseInsensitive(headers, "content-type")) {
        headers["content-type"] = body.type;
      }
      body.text().then(
        (text) => {
          if (this._sent) {
            enqueue(text, headers);
          }
        },
        () => {
          this._sent = false;
          this._setReadyState(PhantomXMLHttpRequest.DONE);
          this._dispatch("error");
          this._dispatch("loadend");
        },
      );
      return;
    }

    this._sent = false;
    throw new TypeError("PhantomCurl XMLHttpRequest received an unsupported request body type");
  }

  abort(): void {
    if (this._requestId !== null) {
      const requestId = this._requestId;
      const pendingIndex = pendingXhrs.findIndex((request) => request.id === requestId);
      if (pendingIndex !== -1) {
        pendingXhrs.splice(pendingIndex, 1);
      }
      delete xhrInstances[requestId];
    }

    this._requestId = null;
    this._sent = false;
    if (this.readyState !== PhantomXMLHttpRequest.UNSENT) {
      this._setReadyState(PhantomXMLHttpRequest.DONE);
      this._dispatch("abort");
      this._dispatch("loadend");
    }
  }

  getResponseHeader(name: string): string | null {
    if (this.readyState < PhantomXMLHttpRequest.HEADERS_RECEIVED) {
      return null;
    }

    const requestedName = String(name).toLowerCase();
    const actualName = Object.keys(this._responseHeaders).find(
      (headerName) => headerName.toLowerCase() === requestedName,
    );
    return actualName === undefined ? null : this._responseHeaders[actualName];
  }

  getAllResponseHeaders(): string | null {
    if (this.readyState < PhantomXMLHttpRequest.HEADERS_RECEIVED) {
      return null;
    }
    return Object.keys(this._responseHeaders)
      .map((name) => `${name}: ${this._responseHeaders[name]}`)
      .join("\r\n");
  }
}

export function installXhrBridge(): void {
  pendingXhrs = [];
  xhrInstances = Object.create(null);
  nextXhrId = 0;

  const g = globalThis as Record<string, unknown>;
  g.XMLHttpRequest = PhantomXMLHttpRequest;
  const win = g.window as Record<string, unknown> | undefined;
  if (win) {
    win.XMLHttpRequest = PhantomXMLHttpRequest;
  }
}

export function takeXhrs(): QueuedRequest[] {
  const pending = pendingXhrs;
  pendingXhrs = [];
  return pending;
}

export function completeXhr(id: number, result: CompletedNetworkResult): void {
  const xhr = xhrInstances[id];
  delete xhrInstances[id];
  if (!xhr) {
    return;
  }

  xhr._requestId = null;
  xhr._sent = false;
  if (result.error) {
    xhr.status = 0;
    xhr.statusText = "";
    xhr.responseText = "";
    xhr.response = xhr.responseType === "json" ? null : "";
    xhr._setReadyState(PhantomXMLHttpRequest.DONE);
    xhr._dispatch("error");
    xhr._dispatch("loadend");
    return;
  }

  const text = result.text ?? "";
  xhr.status = result.status ?? 0;
  xhr.statusText = xhr.status === 200 ? "OK" : "";
  xhr.responseURL = result.url ?? "";
  xhr._responseHeaders = result.headers ?? Object.create(null);
  xhr._setReadyState(PhantomXMLHttpRequest.HEADERS_RECEIVED);

  const responseType = String(xhr.responseType || "").toLowerCase();
  if (responseType === "" || responseType === "text") {
    xhr.responseText = text;
    xhr.response = text;
  } else if (responseType === "json") {
    xhr.responseText = text;
    try {
      xhr.response = text ? JSON.parse(text) : null;
    } catch {
      xhr.response = null;
    }
  } else if (responseType === "arraybuffer") {
    xhr.responseText = "";
    const bytes = new TextEncoder().encode(text);
    xhr.response = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  } else if (responseType === "blob") {
    xhr.responseText = "";
    const contentType = xhr.getResponseHeader("content-type") ?? "";
    xhr.response = new Blob([text], { type: contentType });
  } else {
    xhr.responseText = text;
    xhr.response = text;
  }

  const byteLen = new TextEncoder().encode(text).byteLength;
  xhr._setReadyState(PhantomXMLHttpRequest.LOADING);
  xhr._dispatch("progress", { lengthComputable: true, loaded: byteLen, total: byteLen });
  xhr._setReadyState(PhantomXMLHttpRequest.DONE);
  xhr._dispatch("load", { lengthComputable: true, loaded: byteLen, total: byteLen });
  xhr._dispatch("loadend", { lengthComputable: true, loaded: byteLen, total: byteLen });
}
