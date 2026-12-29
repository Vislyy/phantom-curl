# Changelog

All notable changes to **PhantomCurl** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2026-12-29

### Added
- **Keyboard Interactions & `KeyboardEvent`:** Added `Element.press(key)` and `AsyncElement.press(key)` dispatching `KeyboardEvent` (`keydown` -> optional `keypress` -> default action -> `keyup`) with modifier combos (`"Control+A"`, `"Shift+Tab"`, etc.), implicit `GET`/`POST` form submission on `Enter` in `<input>`, click activation on `Enter`/`Space` for `<button>`/`<a href>`, `<textarea>` newlines, and `Backspace`/character input.
- **Live Viewport `IntersectionObserver`:** Upgraded `IntersectionObserver` from a no-op stub to deliver batched asynchronous `IntersectionObserverEntry` notifications (`isIntersecting`, `intersectionRatio`, `boundingClientRect`, `intersectionRect`, `rootBounds`, `time`) with `unobserve()`, `disconnect()`, and `takeRecords()` support.
- **`<script type="importmap">` Support:** `ModuleProxyServer` and `AsyncModuleProxyServer` now parse `<script type="importmap">` JSON and rewrite exact bare specifiers and trailing-slash prefix mappings through the local loopback proxy under `OriginPolicy`.
- **Expanded Fetch & Form Ergonomics:**
  - `fetch()` now accepts `string`, `URL`, and `Request` inputs (with relative URL resolution in `new Request('/path')`) plus `URLSearchParams` bodies.
  - Fetch responses now expose `arrayBuffer()`, `blob()`, `bytes()`, and `clone()`.
  - `new FormData(formElement)` collects enabled controls from HTML `<form>` elements.
  - Added programmatic `HTMLFormElement.prototype.submit()` and `requestSubmit(submitter?)`, plus inline HTML `onclick="..."` and `onsubmit="..."` attribute handlers (including `return false` cancellation).
- **Script Scheduling & SPA Polyfills:**
  - External `<script defer>` scripts now execute after non-deferred scripts in document order before `DOMContentLoaded`.
  - Added `requestIdleCallback`/`cancelIdleCallback`, `document.elementFromPoint()`/`elementsFromPoint()`, Navigation Timing mark normalization in `performance.measure()` (Next.js compatibility), and exposed Linkedom's `Event`/`CustomEvent`/`customElements` on `globalThis` with writable static `HTMLElement.observedAttributes`.
- **Full MkDocs Material Documentation Site:** Added `mkdocs.yml`, `.github/workflows/docs.yml` (GitHub Pages auto-deploy), and comprehensive guides (`docs/index.md`, `getting-started.md`, `guides/sync.md`, `async-guide.md`, `browser-apis.md`, `api-reference.md`, `troubleshooting.md`).

### Fixed
- Guarded `_execute_script()`, `_execute_pending_scripts()`, `_finish_document_loading()`, and `_drain_runtime()` in both `Page` and `AsyncPage` with `is_alive` checks so timed-out scripts no longer raise secondary errors against a terminated Deno subprocess.
- Avoided shared object references between `boundingClientRect` and `intersectionRect` in `IntersectionObserverEntry` serialization.

## [0.3.0] - 2026-12-29

### Added
- **Full `asyncio` API (`AsyncPhantomClient`, `AsyncPage`, `AsyncElement`):** Added native asynchronous counterparts for concurrent HTTP requests and parallel virtual browser tabs via `asyncio.gather()`, exported from the top-level `phantom_curl` package.
- **Asynchronous Network Layer (`AsyncNetworkSession` & `_BaseNetworkSession`):** Backed by `curl_cffi.requests.AsyncSession` with shared cookie jar, `HttpOnly` tracking, exponential-backoff retries (`asyncio.sleep`), proxy normalization, and `StorageState` export/import.
- **Non-blocking Deno Subprocess IPC (`AsyncDenoContext` & `deno_ipc`):** Uses `asyncio.create_subprocess_exec`, `asyncio.Lock` request serialization, background `asyncio.Task` stderr draining, a 32 MiB `StreamReader` line limit for large DOM snapshots, and clean `TimeoutError` / `CancelledError` subprocess termination.
- **Pure-`asyncio` Page Bridges:** Added `AsyncFetchInterceptor` (executing queued `fetch()`/`XHR` batches concurrently via `asyncio.gather()` with RFC 9110 per-hop redirects and `OriginPolicy`), `AsyncModuleProxyServer` (threadless loopback HTTP/1.1 proxy on `asyncio.start_server`), `AsyncModuleLoader`, and `AsyncDOMBuilder`.
- **Shared Sans-I/O Utilities:** Extracted `_BaseNetworkSession`, `deno_ipc.py`, `_BaseFetchInterceptor`, `_BaseModuleProxy`, and `utils/html_utils.py` (`prepare_saved_html`) so sync and async stacks share identical protocol, security, and HTML snapshot behavior.
- **Async Test Suite:** Added `pytest-asyncio` dev dependency and 25 new async tests across `test_async_session.py`, `test_async_client.py`, `test_async_deno_context.py`, and `test_async_page.py`.

## [0.2.0] - 2026-12-28

### Added
- **Sandboxed Deno (V8) + Linkedom Runtime:** Replaced the legacy QuickJS/PyMiniRacer engine with a hardened Deno subprocess (`--no-prompt`, `--no-lock`, scoped `--allow-read=<deno_runtime_dir>`, `--v8-flags=--max-old-space-size`, no `--allow-net`, `globalThis.Deno` hidden) communicating over newline-delimited JSON-RPC (`eval`, `initDOM`, `call`, `reset`).
- **Warm Web Worker Isolates & Batched IPC:** `runtime.ts` now runs as a lightweight supervisor managing isolated `worker.ts` V8 isolates with optional standby pre-warming (`--prewarm`) and batched `page.init` / `page.pollState` RPCs, reusing a single Deno OS process and `ModuleProxyServer` across navigations (~76 MB RAM, 1 process).
- **Native V8 ES Modules via `ModuleProxyServer`:** Replaced the regex-based `ModuleLoader` with native V8 `await import()` served through a loopback `127.0.0.1` proxy (`--allow-import=127.0.0.1:<port>`) backed by `curl_cffi` and `OriginPolicy`.
- **Playwright-style Wait Helpers:** Added `WaitTimeoutError`, `Page.wait_for_selector(selector, timeout=...)`, and `Page.wait_for_function(js_expression, timeout=...)` stepping timer-by-timer without blocking on later unrelated timers.
- **Page Console Capture:** Added `ConsoleMessage` and `Page.console_messages` to capture `console.log`, `info`, `warn`, `error`, and `debug` output from page scripts.
- **POST Form Submissions:** `Element.click()` now submits both `GET` and `POST` forms supporting `application/x-www-form-urlencoded`, `multipart/form-data`, and `text/plain` encodings with `Referer` and `Content-Type` headers.
- **`fetch()` and `XMLHttpRequest` Redirects:** Added hop-by-hop redirect handling (`"follow"`, `"manual"`, `"error"`) with `response.redirected`, `xhr.responseURL`, per-hop `OriginPolicy` enforcement, RFC 9110 `301`/`302`/`303` vs `307`/`308` method/body rules, cross-origin `Authorization`/`Cookie` header stripping, and a 20-redirect loop cap.
- **Baseline Browser Web APIs (`browser_apis.ts`):** Added deterministic `requestAnimationFrame`/`cancelAnimationFrame`, `matchMedia()`, `getComputedStyle()`, `IntersectionObserver`, `ResizeObserver`, `CSS.escape()`/`CSS.supports()`, `XMLSerializer`, `NodeFilter`, `MediaStream`, `Audio`, `HTMLDialogElement`, `performance.timing`/`performance.navigation`, viewport scroll APIs, `document.implementation.createHTMLDocument()`, `window.location.reload()`, Linkedom DOM globals on `globalThis`, `HTMLAnchorElement` URL properties (Axios compatibility), `Element.prototype.innerText` setter, and `document.baseURI` resolution.
- **HTML Snapshot Helper:** Added `Page.save_html(path, inject_base=True)` to write serialized HTML to disk with `<base href="...">` injection/resolution (without mutating the live DOM).
- **Document Serialization:** Preserved `<!DOCTYPE ...>` when serializing HTML documents and safely wrapped non-HTML (JSON/plain-text) and fragment responses in `<html><head></head><body>...</body></html>`.

### Fixed
- Prevented runtime `deno.lock` mutation during dynamic local-proxy ES module imports by launching Deno with `--no-lock`.
- Ignored rejected `document.cookie` domain writes from untrusted page scripts per RFC 6265 instead of aborting `Page.goto()`.
- Recorded uncaught `setTimeout` callback errors in `Page.script_errors` without crashing page loads while still propagating fatal subprocess timeouts.
- Fixed jQuery/Sizzle and Google Tag Manager compatibility by patching Linkedom's `getElementsByTagName("*")` and `[native code]` markers.
- Dispatched `load`/`error` events on dynamically inserted external `<script>` elements (enabling Webpack / Vue Router / `React.lazy` code-splitting).
- Treated same-document hash-only anchor clicks (`<a href="#...">`) as `location.hash` updates rather than full HTTP page reloads.
- Updated `pyproject.toml` dependency from nonexistent `deno-bin` to `deno>=2.0.0`, bumped `requires-python` to `>=3.10`, and pinned `[tool.ruff.lint]` rules for consistent CI checks.

## [0.1.0] - 2026-09-08

### Added
- Initial experimental release with `curl_cffi` TLS impersonation (`PhantomClient`, `NetworkSession`, `RetryConfig`, `OriginPolicy`, `StorageState`), `Page`, and `Element` DOM interactions.
