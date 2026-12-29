# PhantomCurl Learning Path

This document deliberately gives you goals and acceptance criteria instead of
ready-made implementations. Work on one task at a time, write tests first, and
ask for a review when your solution is ready. Completed milestones remain here
as a record of the supported behavior, not as unfinished work.

## 1. Per-request retry overrides (implemented)

`RetryConfig` applies to the whole `PhantomClient`, while one request can
replace it with `retry_config` or adjust only `max_attempts`. Neither override
mutates the client's default policy.

Research topics: immutable dataclasses, `dataclasses.replace`, HTTP method
idempotency, and the `Retry-After` response header.

Done means:

- a `POST` is not retried by default;
- a caller can opt in to retrying it explicitly;
- a server-provided `Retry-After` value takes precedence over exponential
  backoff when it is valid;
- local tests cover every rule without contacting the internet.

## 2. Session state beyond cookies (implemented)

`StorageState` saves cookies and origin-scoped local-storage data.
`localStorage` is exposed to page JavaScript with `getItem()`, `setItem()`,
`removeItem()`, `clear()`, `key()`, and `length`. Writes persist through the
shared session and are visible to new pages of the same origin.

`sessionStorage` implements the same API, but lives in a single `Page`. It
survives navigation in that page, remains isolated from other pages, and is
not serialized into `StorageState`.

Research topics: origin definition, JSON schema design, backward-compatible
serialization, and validation of untrusted JSON.

Done means:

- old cookie-only JSON remains valid;
- storage for `https://example.test` never appears for `https://other.test`;
- malformed JSON produces a useful `ValueError`, not a partial import;
- a round-trip test proves no data is lost;
- a write in one page is visible to a newly created page of the same origin.
- a `sessionStorage` write survives navigation in one page but is absent in a
  newly created page.

## 3. A minimal `fetch` bridge (implemented)

The current bridge is Promise-based and same-origin by default. It supports
common HTTP methods, string bodies, JSON/text responses, cookies, Referer,
plain-object headers, the implemented `Headers` subset, response-header
snapshots, and the string-field `FormData` subset. `FormData` is encoded as
`multipart/form-data`, but does not yet support `Blob`, `File`, or
construction from an HTML form. `OriginPolicy` can permit named target origins
or all HTTP(S) origins. This is not CORS: there are no preflights or
`Access-Control-Allow-*` checks, and cross-origin fetches retain the shared
session's ordinary cookie behavior. `AbortController` can cancel a fetch while
it is still in the JavaScript queue, but cannot interrupt an already running
blocking HTTP request. Redirect modes (`"follow"`, `"manual"`, `"error"`) are
handled hop-by-hop with `OriginPolicy` checks, 301/302/303 vs 307/308 method
and body rules, and `response.redirected`. The bridge deliberately does not
implement CORS, streams, or `Request`.

Research topics: JSON-RPC across a Python/Deno process boundary, URL joining,
and Promise microtasks / deterministic timer queues.

For a detailed walkthrough of the `Headers` bridge, see
[Headers and the fetch bridge](learning/headers-fetch-bridge.md). For the
equivalent walkthrough of multipart form data, see
[FormData and multipart fetch](learning/form-data-fetch.md). For cancellation
of a queued fetch, see
[AbortController and queued fetch cancellation](learning/abort-controller-fetch.md).

Done means:

- a page script can call `fetch('/api/value')` and read a text or JSON result;
- its request shares the page's cookies and sends a referer;
- a cross-origin request fails by default but succeeds for an origin explicitly
  allowed by `OriginPolicy`;
- a local HTTP-server test proves the behavior.

## 4. ESM loading & import maps (implemented via native Deno/V8 + local proxy)

`ModuleLoader` / `AsyncModuleLoader` run `<script type="module">` natively in
Deno (V8) through a page-scoped loopback proxy (`ModuleProxyServer` on
`ThreadingHTTPServer` or `AsyncModuleProxyServer` on `asyncio.start_server`,
with `--allow-import=127.0.0.1:<port>` and no `--allow-net`), enforcing
`OriginPolicy`, resolving `<script type="importmap">` bare and trailing-slash
prefix specifiers, and routing all module HTTP requests through `curl_cffi`.

Research topics: ES module linking and live bindings, static versus dynamic
imports, V8 module caching, relative URL resolution, import cycles, and Deno
permission boundaries.

Done means:

- `import './math.js'` resolves relative to the importing module;
- the same URL is evaluated once per page navigation;
- a missing module reports its URL and importer;
- tests cover a relative import and a cyclic import.

## 5. Browser URL APIs (implemented subset)

`URL` and `URLSearchParams` are installed as globals and on `window` before
page scripts execute. The current implementation resolves relative HTTP(S)
references, provides common URL fields and setters, and keeps `URL.search` and
`URL.searchParams` synchronized. It intentionally excludes object-URL helpers
and the rarest WHATWG URL parsing edge cases.

Research topics: the WHATWG URL Standard, `application/x-www-form-urlencoded`
encoding, the difference between URL paths and query strings, and iterable
JavaScript APIs.

Done means:

- a relative reference resolves against an absolute base;
- `window.URL` is the same constructor as global `URL`;
- `URLSearchParams` preserves duplicate keys and updates a parent URL query.

## 6. Async client & pages (implemented)

`AsyncPhantomClient`, `AsyncPage`, and `AsyncElement` mirror the synchronous
API on native `asyncio` (`curl_cffi.requests.AsyncSession`,
`asyncio.create_subprocess_exec`, `asyncio.Lock` pipe serialization, a 32 MiB
`StreamReader` line limit, and `asyncio.start_server` for threadless ES-module
proxying), sharing Sans-I/O protocol helpers with the sync stack.

Research topics: `curl_cffi.AsyncSession`, `asyncio` cancellation and
`CancelledError` cleanup, `StreamReader` limits, semaphores, and deterministic
asynchronous tests with `pytest-asyncio`.

Done means:

- concurrent requests and parallel `AsyncPage` tabs run via `asyncio.gather()`;
- cancelling an in-flight Deno RPC cleanly terminates a stuck subprocess;
- the async client has the same retry, proxy, cookie, and storage semantics as
  the sync one;
- tests use a local server and do not depend on timing guesses.

## 7. Keyboard events, `press()`, and viewport observers (implemented)

`Element.press(key)` and `AsyncElement.press(key)` dispatch `KeyboardEvent`
(`keydown` -> optional `keypress` -> default action such as form submit on
`Enter` or click on `<button>`/`<a>` -> `keyup`) with modifier combos such as
`"Control+A"` and `"Shift+Tab"`. `IntersectionObserver` delivers batched async
viewport entries for visible elements while honoring `unobserve()`,
`disconnect()`, and `takeRecords()`.

Research topics: W3C UI Events (`KeyboardEvent`), HTML implicit form
submission, `IntersectionObserver` async delivery semantics, and
`requestIdleCallback`.

Done means:

- `press("Enter")` inside an `<input>` submits `GET` and `POST` forms unless
  cancelled via `event.preventDefault()`;
- modifier shortcuts set `ctrlKey`/`shiftKey`/`altKey`/`metaKey` without
  mutating input text;
- `IntersectionObserver` callbacks run asynchronously and integrate with
  `wait_for_selector()`.

## 8. Fetch `Request` / `Response` & binary payloads (future)

Extend the JS `fetch()` bridge to accept `Request` objects, construct synthetic
`Response` instances, decode binary responses via `arrayBuffer()` and `blob()`,
and support `new FormData(formElement)`.

Research topics: WHATWG Fetch Standard `Request`/`Response` cloning, base64 vs
binary IPC encoding, and HTML form-associated controls.

Done means:

- `fetch(new Request('/api/value', { method: 'POST', body: '...' }))` works in
  both sync and async pages;
- `response.arrayBuffer()` and `response.blob()` return accurate byte lengths;
- `new FormData(form)` collects enabled controls using the same rules as form
  submission.

## 9. Script scheduling & DOM engine trade-offs (future)

Improve compatibility with heavy client-rendered SPAs by modeling `defer`/
`async` script ordering, inline `onclick`/`onsubmit` attributes, programmatic
`form.submit()`, and benchmarking Linkedom + incremental polyfills against
alternative DOM engines (e.g. Happy-DOM for Shadow DOM and CSS cascade).

Research topics: HTML parser script execution order, Shadow DOM encapsulation,
CSS specificity/cascade cost vs RAM budget, and reproducible cross-site
benchmarks.

Done means:

- `<script defer>` executes in document order before `DOMContentLoaded`;
- inline `onclick="..."` and `form.submit()` trigger the same bridges as
  `addEventListener` and button clicks;
- benchmark numbers document RAM, startup latency, and error counts across a
  repeatable suite of real websites.
