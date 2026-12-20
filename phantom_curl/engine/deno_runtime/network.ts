/**
 * Network Bridges for PhantomCurl Deno Runtime
 *
 * Queues `fetch()` and `XMLHttpRequest` calls in Deno so Python's
 * `FetchInterceptor` performs the real TLS-impersonated HTTP request through
 * `curl_cffi` and delivers the result back into JavaScript.
 */

interface QueuedRequest {
  id: number;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

interface CompletedNetworkResult {
  error?: string;
  ok?: boolean;
  status?: number;
  url?: string;
  headers?: Record<string, string>;
  text?: string;
}

interface FetchResponseFacade {
  ok: boolean;
  status: number;
  url: string;
  headers: Headers;
  text: () => Promise<string>;
  json: () => Promise<unknown>;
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

function serializeFetchHeaders(headers: unknown): Record<string, string> {
  if (!(headers instanceof Headers)) {
    return (headers ?? {}) as Record<string, string>;
  }

  const serialized: Record<string, string> = Object.create(null);
  for (const [name, value] of headers) {
    serialized[name] = value;
  }
  return serialized;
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
  g.fetch = function fetch(input: unknown, init?: Record<string, unknown>): Promise<FetchResponseFacade> {
    return new Promise((resolve, reject) => {
      if (typeof input !== "string") {
        reject(new TypeError("PhantomCurl fetch requires a string URL"));
        return;
      }

      const options = init === undefined ? {} : init;
      if (options === null || typeof options !== "object") {
        reject(new TypeError("PhantomCurl fetch options must be an object"));
        return;
      }

      const rawSignal = options.signal;
      const signal = rawSignal === undefined || rawSignal === null ? null : rawSignal;
      if (signal !== null && !(signal instanceof AbortSignal)) {
        reject(new TypeError("PhantomCurl fetch signal must be an AbortSignal"));
        return;
      }
      if (signal !== null && signal.aborted) {
        reject(signal.reason);
        return;
      }

      const id = ++nextFetchId;
      const method = options.method === undefined ? "GET" : String(options.method);
      const rawHeaders = options.headers === undefined ? {} : options.headers;
      const headers = serializeFetchHeaders(rawHeaders);
      const rawBody = options.body === undefined ? null : options.body;
      const serializedFormData = rawBody instanceof FormData
        ? serializeFormData(rawBody, headers)
        : null;
      const body = serializedFormData === null ? rawBody : serializedFormData.body;
      const requestHeaders = serializedFormData === null ? headers : serializedFormData.headers;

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
        url: input,
        method,
        headers: requestHeaders,
        body,
      });

      if (signal !== null) {
        signal.addEventListener("abort", abortHandler, { once: true });
      }
    });
  };
}

export function takeFetches(): string {
  const pending = pendingFetches;
  pendingFetches = [];
  return JSON.stringify(pending);
}

export function completeFetch(id: number, resultJson: string): void {
  const resolver = fetchResolvers[id];
  delete fetchResolvers[id];
  if (!resolver) {
    return;
  }
  cleanupFetchAbort(resolver);

  const result = JSON.parse(resultJson) as CompletedNetworkResult;
  if (result.error) {
    resolver.reject(new TypeError(result.error));
    return;
  }

  const body = result.text ?? "";
  resolver.resolve({
    ok: Boolean(result.ok),
    status: result.status ?? 0,
    url: result.url ?? "",
    headers: new Headers(result.headers ?? {}),
    text: () => Promise.resolve(body),
    json: () => {
      try {
        return Promise.resolve(JSON.parse(body));
      } catch (error) {
        return Promise.reject(error);
      }
    },
  });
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

export function takeXhrs(): string {
  const pending = pendingXhrs;
  pendingXhrs = [];
  return JSON.stringify(pending);
}

export function completeXhr(id: number, resultJson: string): void {
  const xhr = xhrInstances[id];
  delete xhrInstances[id];
  if (!xhr) {
    return;
  }

  xhr._requestId = null;
  xhr._sent = false;
  const result = JSON.parse(resultJson) as CompletedNetworkResult;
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

/**
 * Register fetch and XHR bridge hooks on `globalThis` for Python orchestration.
 */
export function registerNetworkBridge(): void {
  const g = globalThis as Record<string, unknown>;
  g.__phantom_install_fetch = installFetchBridge;
  g.__phantom_take_fetches = takeFetches;
  g.__phantom_complete_fetch = completeFetch;
  g.__phantom_install_xhr = installXhrBridge;
  g.__phantom_take_xhrs = takeXhrs;
  g.__phantom_complete_xhr = completeXhr;
}
