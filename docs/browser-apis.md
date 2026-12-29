# Browser & Web APIs

PhantomCurl deliberately implements a **documented, security-hardened browser subset** inside a sandboxed Deno (V8) Web Worker paired with Linkedom. This page is the exact reference for what works out of the box and what is intentionally out of scope.

---

## Security Sandbox Guarantees

Every `Page` / `AsyncPage` launches Deno with strict least-privilege flags:

| Boundary | Enforcement |
| --- | --- |
| Network (`--allow-net`) | **Disabled.** Page JS cannot bypass `curl_cffi`, proxies, or `OriginPolicy`. |
| ES-module imports (`--allow-import`) | Scoped **exclusively** to `127.0.0.1:<ephemeral_port>` (the page's local proxy). |
| Filesystem read (`--allow-read`) | Scoped **exclusively** to the bundled `deno_runtime/` directory. |
| Filesystem write / env / subprocess | **Disabled** (`--no-prompt`, `--no-lock`). |
| `globalThis.Deno` | Deleted inside each Web Worker before any page script runs. |
| Execution limits | Configurable `time_limit` (default `5.0s` per RPC) and V8 `--max-old-space-size` (default `64 MB`). |
| Private bridge state | All internal IPC handlers and element registries live in private TypeScript module closures — nothing `__phantom_*` leaks onto `globalThis`. |

---

## JavaScript & Script Execution

| Feature | Status | Details |
| --- | --- | --- |
| Classic inline & external `<script>` | Supported | Executed in document order; external scripts fetched via `curl_cffi` with `Referer`; `load`/`error` events dispatched on `<script>` elements. |
| `<script defer src="...">` | Supported | External deferred classic scripts execute after non-deferred scripts in document order before `DOMContentLoaded`. |
| Native V8 ES Modules (`<script type="module">`) | Supported | Executed natively by V8 via `ModuleProxyServer` / `AsyncModuleProxyServer` — live bindings, cyclic graphs, re-exports, `top-level await`, dynamic `import()`, and async generators work natively. |
| `<script type="importmap">` | Supported | Exact bare specifiers (`"@app/core"`) and trailing-slash prefix mappings (`"@mods/"`) resolved and proxied through `OriginPolicy`. |
| `document.currentScript` & `document.write()` | Supported | Points to the active classic `<script>` node; `document.write()`/`writeln()` insert relative to `currentScript` (or `body`). |
| Non-JS `<script type="application/json">` | Ignored | Safely skipped without errors (like real browsers). |
| `async` script parallel download races | Not modeled | External scripts execute deterministically in discovery order. |

---

## Networking (`fetch` & `XMLHttpRequest`)

| Feature | Status | Details |
| --- | --- | --- |
| `fetch(url \| URL \| Request, init?)` | Supported | Supports `GET`, `HEAD`, `OPTIONS`, `POST`, `PUT`, `PATCH`, `DELETE`, string / `URLSearchParams` / `FormData` bodies, plain-object / tuple / `Headers` headers, and relative URLs in `new Request('/path')`. |
| `fetch` response methods | Supported | `response.text()`, `response.json()`, `response.arrayBuffer()`, `response.blob()`, `response.bytes()`, `response.clone()`, `response.headers`, `response.redirected`, `response.url`, `response.status`, `response.ok`. |
| `fetch` redirect modes | Supported | `"follow"`, `"manual"`, `"error"` handled hop-by-hop with per-hop `OriginPolicy` enforcement, RFC 9110 `301`/`302`/`303` vs `307`/`308` method/body transitions, cross-origin `Authorization`/`Cookie` stripping, and a 20-hop limit. |
| `FormData` | Supported | String-field `FormData` serialized as `multipart/form-data`, plus `new FormData(formElement)` collecting enabled HTML form controls. |
| `AbortController` / `AbortSignal` | Partial | Cancels queued fetches before Python starts the HTTP request; cannot abort an already in-flight request. |
| `XMLHttpRequest` | Partial | Async text requests: `open()`, `setRequestHeader()`, `send()`, `abort()`, `getResponseHeader()`, `getAllResponseHeaders()`, `responseURL`, `readyState`, `onreadystatechange`/`onload`/`onerror`/`onabort`. |
| Concurrent page fetches (`AsyncPage`) | Supported | Queued batches (e.g. `Promise.all([fetch(...), fetch(...)])`) execute concurrently via `asyncio.gather()`. |
| Browser CORS preflights / streaming bodies | Unsupported | `OriginPolicy` is an explicit allowlist, not browser CORS. `ReadableStream` bodies and `File`/`Blob` uploads are not implemented. |

---

## DOM, Events, Keyboard & Forms

| Feature | Status | Details |
| --- | --- | --- |
| Selectors & DOM mutation | Supported | Linkedom `querySelector`, `querySelectorAll`, `getElementById`, `getElementsByTagName("*")` (patched for jQuery/Sizzle), `innerHTML`, `outerHTML`, `innerText` (read/write), `document.baseURI`, `document.implementation.createHTMLDocument()`. |
| Events & `KeyboardEvent` | Supported | Linkedom `Event`, `CustomEvent`, `MouseEvent`, and full `KeyboardEvent` (`key`, `code`, `keyCode`, `which`, `ctrlKey`/`shiftKey`/`altKey`/`metaKey`, `getModifierState()`). |
| Inline `onclick` / `onsubmit` attributes | Supported | Executed with `this` bound to the element and `event` in scope; returning `false` calls `event.preventDefault()`. |
| `Element.press(key)` / `AsyncElement.press(key)` | Supported | `keydown` -> optional `keypress` -> default action (form submit on `Enter` in `<input>`, click on `Enter`/`Space` for `<button>`/`<a>`, newline in `<textarea>`, text/Backspace editing) -> `keyup`. |
| Forms (`GET` & `POST`) | Supported | Submit buttons, `Enter` in inputs, `form.submit()`, and `form.requestSubmit()` supporting `application/x-www-form-urlencoded`, `multipart/form-data`, and `text/plain`. |
| `HTMLElement` & `customElements` | Partial | `customElements` exposed and static `HTMLElement.observedAttributes` writable; full Shadow DOM encapsulation is not implemented. |
| Layout / painting / CSS cascade | Unsupported | No visual rendering engine; `getComputedStyle()` evaluates inline styles and HTML tag defaults only. |

---

## Observers, Timers, Storage & Browser Globals

| API | Status | Details |
| --- | --- | --- |
| `setTimeout` / `setInterval` / `queueMicrotask` | Supported | Deterministic timer queue driven by `run_event_loop()`, `wait_for_selector()`, and `wait_for_function()`. |
| `requestAnimationFrame` / `requestIdleCallback` | Supported | Backed by deterministic timers (`16ms` for rAF, `0ms` with `{ didTimeout: false, timeRemaining: () => 50 }` for rIC). |
| `IntersectionObserver` | Supported | Delivers batched async `IntersectionObserverEntry` notifications for visible elements (`isIntersecting: true`, `intersectionRatio: 1`, `rootBounds` 1920×1080) and `false`/`0` for `hidden`/`display: none` elements; supports `unobserve()`, `disconnect()`, `takeRecords()`. |
| `MutationObserver` & `ResizeObserver` | Supported | Linkedom `MutationObserver`; spec-shaped `ResizeObserver` shim. |
| `localStorage` & `sessionStorage` | Supported | `getItem`, `setItem`, `removeItem`, `clear`, `key`, `length`. `localStorage` is origin-scoped on the client/session and included in `StorageState`; `sessionStorage` is page-scoped and excluded from `StorageState`. |
| `document.cookie` | Supported | Synchronized bidirectionally with the shared `curl_cffi` cookie jar; `HttpOnly` cookies are hidden from JS; invalid domain writes are ignored per RFC 6265. |
| `location` & `history` | Supported | `location.href`/`assign`/`replace`/`reload` queue document navigations (max depth 10); same-document `#hash` clicks update `location.hash`; `history.pushState`/`replaceState`/`back`/`forward`/`go` update SPA routes and dispatch `popstate`. |
| `performance` | Supported | `performance.now()`, `performance.timing`, `performance.navigation`, and `performance.measure()` supporting Navigation Timing mark names (e.g. `"navigationStart"` for Next.js). |
| Utilities & baseline globals | Supported | `URL`, `URLSearchParams`, `Headers`, `DOMParser`, `XMLSerializer`, `CSS.escape`/`CSS.supports`, `NodeFilter`, `matchMedia`, `getComputedStyle`, `document.elementFromPoint`/`elementsFromPoint`, `scrollTo`/`scrollBy`/`scrollX`/`scrollY`, `getSelection`, `Image`, `Audio`, `MediaStream`, `HTMLDialogElement`, `console.*` capture into `page.console_messages`. |
| `WebSocket` / `WebGL` / real `Canvas` pixels | Unsupported | Not implemented in the lightweight Deno/Linkedom runtime. |
