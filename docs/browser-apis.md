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
| Host runtime globals | `globalThis.Deno`, `globalThis.process`, `setImmediate`, and `clearImmediate` are deleted inside each Web Worker before any page script runs. |
| Execution limits | Configurable `time_limit` (default `5.0s` per RPC) and V8 `--max-old-space-size` (default `64 MB`). |
| Private bridge state | All internal IPC handlers and element registries live in private TypeScript module closures — nothing `__phantom_*` leaks onto `globalThis`. |

---

## JavaScript & Script Execution

| Feature | Status | Details |
| --- | --- | --- |
| Classic inline & external `<script>` | Supported | Executed in document order; top-level `const`/`let`/`class` (and strict-mode `var`/`function`) persist across subsequent classic scripts, timers, and ES modules; external scripts fetched via `curl_cffi` with `Referer`; `load`/`error` events dispatched on `<script>` elements. |
| Dynamically inserted inline `<script>` | Supported | Classic inline `<script>` elements inserted via `appendChild`/`insertBefore`/`append`/`DocumentFragment` execute synchronously once (matching browser behavior) without double execution. |
| `<script defer src="...">` | Supported | External deferred classic scripts execute after non-deferred scripts in document order before `DOMContentLoaded`. |
| Native V8 ES Modules (`<script type="module">`) | Supported | Executed natively by V8 via `ModuleProxyServer` / `AsyncModuleProxyServer` — live bindings, cyclic graphs, re-exports, `top-level await`, dynamic `import()`, and async generators work natively. |
| `<script type="importmap">` | Supported | Exact bare specifiers (`"@app/core"`) and trailing-slash prefix mappings (`"@mods/"`) resolved and proxied through `OriginPolicy`. |
| `document.currentScript`, `document.write()`, `HTMLScriptElement.supports()` | Supported | `currentScript` points to the active classic `<script>` node; `document.write()`/`writeln()` insert relative to `currentScript` (or `body`); `HTMLScriptElement.supports("classic" \| "module" \| "importmap")`. |
| `window` / `document.defaultView` / `globalThis` parity | Supported | Bidirectional bridge between `window`, `self`, `top`, `parent`, `frames`, `document.defaultView`, and `globalThis`; bare `addEventListener` routes to `window`; `reportError()` dispatches `ErrorEvent` cleanly without crashing the worker. |
| Non-JS `<script type="application/json">` | Ignored | Safely skipped without errors (like real browsers). |
| `async` script parallel download races | Not modeled | External scripts execute deterministically in discovery order. |

---

## Networking (`fetch` & `XMLHttpRequest`)

| Feature | Status | Details |
| --- | --- | --- |
| `fetch(url \| URL \| Request, init?)` | Supported | Supports `GET`, `HEAD`, `OPTIONS`, `POST`, `PUT`, `PATCH`, `DELETE`, string / `URLSearchParams` / `FormData` bodies, plain-object / tuple / `Headers` headers, and relative URLs in `new Request('/path')`. |
| `fetch` response methods & `ReadableStream` | Supported | `response.body` (`ReadableStream<Uint8Array>` with `getReader()`), `bodyUsed`, `text()`, `json()`, `arrayBuffer()`, `blob()`, `bytes()`, `clone()`, `headers`, `redirected`, `url`, `status`, `statusText`, `ok`. |
| `fetch` redirect modes | Supported | `"follow"`, `"manual"`, `"error"` handled hop-by-hop with per-hop `OriginPolicy` enforcement, RFC 9110 `301`/`302`/`303` vs `307`/`308` method/body transitions, cross-origin `Authorization`/`Cookie` stripping, and a 20-hop limit. |
| `FormData` | Supported | String-field `FormData` serialized as `multipart/form-data`, plus `new FormData(formElement)` collecting enabled HTML form controls. |
| `AbortController` / `AbortSignal` | Partial | Cancels queued fetches before Python starts the HTTP request; cannot abort an already in-flight request. |
| `XMLHttpRequest` | Supported | Async requests with `addEventListener`/`removeEventListener`/`dispatchEvent` (`{ once }`, `{ handleEvent }`), `xhr.upload` stub, `responseType` (`""`, `"text"`, `"json"`, `"arraybuffer"`, `"blob"`), `FormData`/`URLSearchParams`/`ArrayBuffer`/`Uint8Array`/`Blob` request bodies, `timeout`, `withCredentials`, `overrideMimeType`, `loadstart`/`progress`/`load`/`loadend`/`error`/`abort`. |
| Concurrent page fetches (`AsyncPage`) | Supported | Queued batches (e.g. `Promise.all([fetch(...), fetch(...)])`) execute concurrently via `asyncio.gather()`. |
| Browser CORS preflights / binary file uploads | Unsupported | `OriginPolicy` is an explicit allowlist, not browser CORS. |

---

## DOM, Events, Traversal, Keyboard & Forms

| Feature | Status | Details |
| --- | --- | --- |
| Selectors, collections & DOM mutation | Supported | Linkedom `querySelector`/`querySelectorAll`/`matches`/`closest` (with safe fallback for unsupported interactive pseudo-classes like `:target`, `:focus`, `:hover`, `:popover-open`), `getElementsByTagName("*")`, `getElementsByName()`, live `document.scripts`/`forms`/`images`/`links`/`anchors`/`embeds`, `document.domain`, `document.baseURI`, `document.implementation.createHTMLDocument()`, `Document.parseHTMLUnsafe()`, `Element.setHTMLUnsafe()`, constructable `new Text()`/`new Comment()`/`new DocumentFragment()`, and full Linkedom `HTML*Element`/`SVG*Element`/`ShadowRoot`/`Attr`/`NodeList`/`DOMTokenList` constructors. |
| Traversal, `Range` & XPath | Supported | Spec-compliant `document.createNodeIterator()` and `document.createTreeWalker()` honoring `whatToShow` and `filter` (`function` or `{ acceptNode }` with `FILTER_ACCEPT`/`FILTER_REJECT`/`FILTER_SKIP`), `document.createRange()` (`createContextualFragment`, `extractContents`, `deleteContents`, `selectNode*`), `XPathEvaluator`, `XPathResult`, and `document.evaluate()`. |
| W3C Events & `EventTarget` | Supported | `EventTarget`, `Event` (`initEvent`), `CustomEvent` (`initCustomEvent`), `UIEvent`, `MouseEvent`, `PointerEvent`, `WheelEvent`, `KeyboardEvent`, `FocusEvent`, `InputEvent`, `SubmitEvent`, `HashChangeEvent`, `PopStateEvent`, `PageTransitionEvent`, `StorageEvent`, `MessageEvent`, `ErrorEvent`, `PromiseRejectionEvent`, `AnimationEvent`, `TransitionEvent`, `ClipboardEvent`, `DragEvent`, `TouchEvent`, `document.createEvent()`, and working `window.on*` IDL handlers (`onload`, `onhashchange`, `onmessage`, `onpopstate`, etc.). |
| Inline `onclick` / `onsubmit` attributes | Supported | Executed with `this` bound to the element and `event` in scope; returning `false` calls `event.preventDefault()`. |
| `Element.press(key)` / `AsyncElement.press(key)` | Supported | `keydown` -> optional `keypress` -> default action (form submit on `Enter` in `<input>`, click on `Enter`/`Space` for `<button>`/`<a>`, newline in `<textarea>`, text/Backspace editing) -> `keyup`. |
| Forms, Tables & Controls | Supported | `GET`/`POST` submission (`submit()`, `requestSubmit()`), `form.elements`, `form.length`, `form.reset()`, `control.form`, `control.labels`, constraint validation (`validity`, `checkValidity()`, `reportValidity()`, `setCustomValidity()`), `input.valueAsNumber`/`valueAsDate`/`indeterminate`/`stepUp`/`stepDown`, `select.selectedIndex`/`selectedOptions`, and `HTMLTableElement`/`HTMLTableRowElement` (`rows`, `tBodies`, `insertRow`, `deleteRow`, `cells`, `insertCell`, `deleteCell`, `rowIndex`). |
| Geometry, Layout, Popover & Media Shims | Supported | `DOMRect`/`DOMRectReadOnly`, `DOMPoint`/`DOMPointReadOnly`, `DOMQuad`, `DOMMatrix`, `Path2D`, `getBoundingClientRect()`, `getClientRects()`, `offset*`/`client*`/`scroll*`, `checkVisibility()`, `focus()`/`blur()` + `document.activeElement`, `Element.animate()`, `inert`, Popover API (`popover`, `showPopover`, `hidePopover`, `togglePopover`), `HTMLImageElement` (`complete`, `naturalWidth`/`Height`, `decode()`), `HTMLDialogElement` (`showModal`/`close`), `HTMLMediaElement` (`play`/`pause`/`canPlayType`), `SVGElement` (`getBBox`/`getComputedTextLength`/`getScreenCTM`), `HTMLCanvasElement` (`2d`/`webgl` stubs, `toDataURL`, `toBlob`), and same-origin/`srcdoc` `<iframe>` (`contentDocument`/`contentWindow`/`postMessage`). |
| `HTMLElement` & `customElements` | Partial | `customElements` exposed, `attachShadow` available, and static `HTMLElement.observedAttributes` writable; full CSS Shadow DOM style scoping is not implemented. |
| Visual painting / CSS cascade / cross-origin `<iframe>` loading | Unsupported | No visual rendering engine; `getComputedStyle()` evaluates inline styles and HTML tag defaults only; remote cross-origin `<iframe>` documents are not fetched. |

---

## Observers, Timers, Storage & Browser Globals

| API | Status | Details |
| --- | --- | --- |
| `setTimeout` / `setInterval` / `queueMicrotask` | Supported | Deterministic timer queue driven by `run_event_loop()`, `wait_for_selector()`, and `wait_for_function()`. |
| `requestAnimationFrame` / `requestIdleCallback` | Supported | Backed by deterministic timers (`16ms` for rAF, `0ms` with `{ didTimeout: false, timeRemaining: () => 50 }` for rIC). |
| `IntersectionObserver` & `ResizeObserver` | Supported | Both deliver batched async entries during `run_event_loop()` (`IntersectionObserver` reports visible elements as intersecting and `hidden`/`display: none` as non-intersecting; `ResizeObserver` reports `contentRect`, `borderBoxSize`, `contentBoxSize`). |
| `MutationObserver` & `PerformanceObserver` | Supported | Linkedom `MutationObserver`; spec-shaped `PerformanceObserver` (`supportedEntryTypes`, `observe`, `disconnect`, `takeRecords`). |
| `localStorage` & `sessionStorage` | Supported | `getItem`, `setItem`, `removeItem`, `clear`, `key`, `length`. `localStorage` is origin-scoped on the client/session and included in `StorageState`; `sessionStorage` is page-scoped and excluded from `StorageState`. |
| `IndexedDB` | Supported | In-memory W3C implementation (`indexedDB.open`/`deleteDatabase`/`databases`, `IDBDatabase`, `IDBTransaction`, `IDBObjectStore`, `IDBIndex`, `IDBKeyRange`, `IDBCursor`, `IDBVersionChangeEvent`) scoped per page. |
| `CacheStorage` (`caches`), `cookieStore`, `navigator.locks`, `navigator.storage` | Supported | In-memory `caches`/`Cache`, `cookieStore` bridged live to `document.cookie`, executing `navigator.locks.request()`, and `navigator.storage.estimate()`. |
| `document.cookie` | Supported | Synchronized bidirectionally with the shared `curl_cffi` cookie jar; `HttpOnly` cookies are hidden from JS; invalid domain writes are ignored per RFC 6265. |
| `location` & `history` | Supported | `location.href`/`assign`/`replace`/`reload` queue document navigations (max depth 10); `location.hash` updates dispatch `HashChangeEvent` without full reload; `history.pushState`/`replaceState`/`back`/`forward`/`go`/`scrollRestoration` update SPA routes and dispatch `PopStateEvent`. |
| `performance` | Supported | `performance.now()`, `performance.timing`, `performance.navigation`, `performance.getEntriesByType("navigation")`, and `performance.measure()` supporting Navigation Timing mark names (e.g. `"navigationStart"` for Next.js). |
| Messaging, Stylesheets, Fonts & `navigator` | Supported | `window.postMessage`, in-page `BroadcastChannel`, `CSSStyleSheet` (`insertRule`/`deleteRule`/`replaceSync`/`replace`), `document.styleSheets`/`adoptedStyleSheets`/`fonts.ready`, `CSS.escape`/`supports`/`registerProperty`, `matchMedia`, `visualViewport`, `screen.orientation`, `speechSynthesis`, `navigator.sendBeacon`/`clipboard`/`permissions`/`mediaDevices`/`serviceWorker`/`userAgentData`/`plugins`/`mimeTypes`/`connection`/`getBattery`/`geolocation`/`wakeLock`/`credentials`, and `console.*` capture into `page.console_messages`. |
| `WebSocket` / real `Canvas` pixels | Unsupported | `WebSocket` is planned; `Canvas`/`WebGL` provide non-rendering API stubs rather than GPU pixel rasterization. |
