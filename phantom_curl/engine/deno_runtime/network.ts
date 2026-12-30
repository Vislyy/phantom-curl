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
  url: string;
  redirected: boolean;
  headers: Headers;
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
}

type XhrEventHandler = ((this: PhantomXMLHttpRequest, event: XhrEvent) => void) | null;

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
    const encodeBytes = (): Uint8Array => new TextEncoder().encode(body);
    return {
      ok: Boolean(result.ok),
      status: result.status ?? 0,
      statusText: "",
      url: result.url ?? "",
      redirected: Boolean(result.redirected),
      headers: responseHeaders,
      text: () => Promise.resolve(body),
      json: () => {
        try {
          return Promise.resolve(JSON.parse(body));
        } catch (error) {
          return Promise.reject(error);
        }
      },
      bytes: () => Promise.resolve(encodeBytes()),
      arrayBuffer: () => {
        const bytes = encodeBytes();
        return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      },
      blob: () => Promise.resolve(new Blob([body], { type: contentType })),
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

  readyState: number = PhantomXMLHttpRequest.UNSENT;
  status = 0;
  statusText = "";
  responseText = "";
  response = "";
  responseURL = "";
  responseType = "";
  onreadystatechange: XhrEventHandler = null;
  onload: XhrEventHandler = null;
  onerror: XhrEventHandler = null;
  onabort: XhrEventHandler = null;

  _method: string | null = null;
  _url: string | null = null;
  _requestHeaders: Record<string, string> = Object.create(null);
  _responseHeaders: Record<string, string> = Object.create(null);
  _sent = false;
  _requestId: number | null = null;

  _dispatch(type: "readystatechange" | "load" | "error" | "abort"): void {
    const handler = this[`on${type}`];
    if (typeof handler === "function") {
      handler.call(this, { type, target: this, currentTarget: this });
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
    this.response = "";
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
    if (body !== undefined && body !== null && typeof body !== "string") {
      throw new TypeError("PhantomCurl XMLHttpRequest currently supports string request bodies only");
    }

    const id = ++nextXhrId;
    const headers: Record<string, string> = Object.create(null);
    for (const name of Object.keys(this._requestHeaders)) {
      headers[name] = this._requestHeaders[name];
    }
    if (typeof body === "string" && !hasHeaderCaseInsensitive(headers, "content-type")) {
      headers["content-type"] = "text/plain;charset=UTF-8";
    }

    this._sent = true;
    this._requestId = id;
    xhrInstances[id] = this;
    pendingXhrs.push({
      id,
      url: this._url ?? "",
      method: this._method ?? "GET",
      headers,
      body: body === undefined ? null : body,
    });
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
    xhr.response = "";
    xhr._setReadyState(PhantomXMLHttpRequest.DONE);
    xhr._dispatch("error");
    return;
  }

  xhr.status = result.status ?? 0;
  xhr.statusText = "";
  xhr.responseURL = result.url ?? "";
  xhr._responseHeaders = result.headers ?? Object.create(null);
  xhr._setReadyState(PhantomXMLHttpRequest.HEADERS_RECEIVED);
  xhr.responseText = result.text ?? "";
  xhr.response = result.text ?? "";
  xhr._setReadyState(PhantomXMLHttpRequest.LOADING);
  xhr._setReadyState(PhantomXMLHttpRequest.DONE);
  xhr._dispatch("load");
}
