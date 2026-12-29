# 🕵️‍♂️ PhantomCurl

[![PyPI version](https://img.shields.io/pypi/v/phantom-curl.svg)](https://pypi.org/project/phantom-curl/)
[![Python versions](https://img.shields.io/pypi/pyversions/phantom-curl.svg)](https://pypi.org/project/phantom-curl/)
[![CI](https://github.com/Vislyy/phantom-curl/actions/workflows/ci.yml/badge.svg)](https://github.com/Vislyy/phantom-curl/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-MkDocs%20Material-526CFE.svg)](https://vislyy.github.io/phantom-curl/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/Vislyy/phantom-curl/blob/main/LICENSE)

**PhantomCurl** is a Python library for HTTP requests with TLS impersonation and a lightweight HTML/JavaScript environment powered by `curl_cffi`, **Deno**, and **Linkedom**.

No Selenium, Playwright, or full browser binary. It can parse a page, run classic scripts and native V8 ES modules inside a sandboxed Deno subprocess, and inspect or modify its DOM from Python. It deliberately implements a documented browser-like subset rather than claiming to replace a full browser.

> [!WARNING]
> **Project status: educational and experimental.** PhantomCurl is a learning project and is not feature-complete or ready for production use. Its JavaScript, DOM, networking, and browser API support intentionally cover only documented subsets; complex websites may fail or behave differently from a real browser.

## 🎯 Why PhantomCurl?

- **The `requests`/`httpx` problem:** They can't execute JS. Many sites render content or compute tokens in JavaScript.
- **The Selenium/Playwright problem:** Full browsers eat ~500+ MB of RAM across 10+ processes and ship >500 MB binaries.
- **The PhantomCurl solution:** A sandboxed **Deno** (V8) subprocess (~50 MB RAM, single process) paired with **Linkedom** for DOM manipulation and **`curl_cffi`** for browser-like TLS impersonation.

## ✨ Key Features

- 🚀 **TLS impersonation:** `curl_cffi` browser profiles such as Chrome and Safari.
- ⚡ **Sync & `asyncio` APIs:** use `PhantomClient`/`Page`/`Element` for synchronous scripts or `AsyncPhantomClient`/`AsyncPage`/`AsyncElement` with `asyncio.gather()` for concurrent HTTP requests and parallel Deno-backed tabs on a single event loop.
- 🧠 **Sandboxed Deno (V8) JavaScript runtime:** runs classic scripts and **native V8 ES modules** in an isolated subprocess with zero filesystem/network/env permissions (`--no-prompt`, `globalThis.Deno` hidden) and typed JSON-RPC between Python and TypeScript bridges.
- 📦 **Native ES modules via local proxy:** `<script type="module">` scripts execute natively in V8 (supporting live bindings, cycles, re-exports, async generators, `top-level await`, and dynamic `import()`) while all actual module HTTP fetches are routed through Python's `curl_cffi` session and `OriginPolicy` via `--allow-import=127.0.0.1:<port>` (without granting `--allow-net`).
- 🏗️ **DOM interaction:** Linkedom supports selectors, attributes, clicks, text input, `document.write()`, and live DOM changes.
- 🍪 **Shared session cookies:** requests, pages, `document.cookie`, and page `fetch()` use the same cookie jar.
- 🌐 **Page fetch:** Promise-based `fetch()` supports common HTTP methods, request/response `Headers`, string-field `FormData`, `redirect` modes (`"follow"`, `"manual"`, `"error"`) with per-hop `OriginPolicy` enforcement and `response.redirected`, queued-request cancellation with `AbortController`, and an explicit cross-origin allowlist.
- 📮 **Page XHR:** asynchronous `XMLHttpRequest` supports textual requests and responses, headers, redirects (`responseURL`), ready-state callbacks, load/error/abort handlers, and the same cross-origin policy as `fetch()`.
- 💾 **Origin-scoped local storage:** `localStorage` persists across new pages for the same origin and is included in `StorageState` exports.
- 🗃️ **Page-scoped session storage:** `sessionStorage` persists across navigations of one `Page`, but is isolated from other pages and exports.
- 🔗 **Native & Baseline Web APIs:** `URL`, `URLSearchParams`, `Headers`, `FormData`, `AbortController`, `AbortSignal`, `performance` (with Navigation Timing `performance.measure()` support), `requestAnimationFrame`/`cancelAnimationFrame`, `requestIdleCallback`/`cancelIdleCallback`, `matchMedia`, `getComputedStyle`, `IntersectionObserver` (async viewport notifications), `ResizeObserver`, `KeyboardEvent`, `CSS.escape`, `DOMParser`, `XMLSerializer`, `MutationObserver`, `document.elementFromPoint()`, and baseline `Image` / `screen` / `navigator` / scroll globals.
- 🧭 **SPA History API:** `history.pushState()`, `replaceState()`, `back()`, `forward()`, and `go()` update same-origin client-side routes without fetching a new document.
- 🖱️ **DOM events, keyboard & forms:** Python can `click()`, `type()`, `press()` (e.g. `Enter`, `Escape`, `Control+A`), and `dispatch_event()`; registered JavaScript handlers run in the page context, and both submit buttons and `Enter` in inputs submit `GET` and `POST` (`urlencoded`, `multipart/form-data`, `text/plain`) forms.
- ⏳ **Page tasks & waiting:** Promise microtasks and deterministic timers are drained by the page runtime; `page.wait_for_selector()` and `page.wait_for_function()` advance the event loop timer-by-timer without waiting for later unrelated timers, while `page.console_messages` captures page `console.*` output.
- 📄 **Document lifecycle:** page scripts can use `document.readyState`, `DOMContentLoaded`, and `window.load`.
- 🔁 **Retry policy:** retry transient network failures and selected HTTP status codes with exponential backoff.
- 📦 **Portable session state:** export cookies and origin-scoped local storage to JSON and restore them in another client.
- 🔒 **Execution limits:** each `DenoContext` enforces an execution `time_limit` and V8 `memory_limit` (`--max-old-space-size`).

## Current limitations

- This is not a browser replacement. Layout/rendering, full stylesheet CSS cascade computation, CORS preflights, streaming fetch bodies, complete browser-fingerprint spoofing, and CAPTCHA solving are not implemented (`getComputedStyle` evaluates inline styles and tag defaults only).
- `localStorage` supports `getItem()`, `setItem()`, `removeItem()`, `clear()`, `key()`, and `length`. It does not support named-property access such as `localStorage.theme`, `StorageEvent`, or synchronizing writes into pages that were already created.
- `sessionStorage` has the same supported methods, but belongs to one `Page` and its origins. It survives `page.goto()` in that page, is isolated from other `Page` objects, and is not included in `StorageState`.
- `Image` creates a detached `<img>` element, but it does not load, decode, or render image files and it does not dispatch image `load` or `error` events.
- `history` stores JSON-serializable state only and its entries live only for the current document. It supports same-origin route updates and `popstate` from `back()`/`forward()`/`go()`, but not browser session history across documents, `go(0)` reloads, scroll restoration, or hash-change events.
- The document lifecycle follows the supported script-loading model only: `readyState` changes from `loading` to `interactive` and `complete` while `DOMContentLoaded` and `load` are dispatched. Parser-blocking/deferred/async script distinctions, subresource loading, and load-event timing based on images or stylesheets are not modeled.
- `fetch()` is same-origin by default. `OriginPolicy` can allow specific target origins or all HTTP(S) origins, but it is not browser CORS: PhantomCurl performs neither preflights nor `Access-Control-Allow-*` checks. Cross-origin requests still use the session's normal domain-based cookie jar; browser `credentials` modes are not implemented. Fetch supports string URLs, plain-object or `Headers` headers, string-field `FormData` serialized as `multipart/form-data`, and `redirect` modes (`"follow"`, `"manual"`, `"error"`) with per-hop `OriginPolicy` checks, HTTP 301/302/303 vs 307/308 method/body rules, cross-origin `Authorization` stripping, and a 20-redirect limit. Responses expose `redirected` and a `Headers` snapshot while hiding `Set-Cookie`; `Request` inputs are not implemented yet. `AbortController` can cancel a queued fetch before Python begins its HTTP request, but cannot interrupt an already running blocking request.
- `XMLHttpRequest` supports asynchronous text requests only: `open()`, `setRequestHeader()`, `send()`, `abort()`, response-header getters, redirect following (`responseURL`), ready states, and the `onreadystatechange`, `onload`, `onerror`, and `onabort` properties. It uses the same URL validation and `OriginPolicy` as `fetch()`. Synchronous XHR, `addEventListener()`, upload progress, binary/document response types, timeouts, credentials modes, and interrupting an already running request are unsupported.
- ES modules execute natively in Deno (V8) through a page-scoped local loopback `ModuleProxyServer` (`127.0.0.1:<port>`), reconfigured on each navigation while Deno resets to a fresh Web Worker isolate. Same-origin and explicitly allowed cross-origin modules are fetched via Python's `NetworkSession` (`curl_cffi`) with `OriginPolicy` checks and without following redirects; modules importing explicit absolute third-party URLs directly inside source files remain restricted by Deno's `--allow-import` boundary.
- Event listeners run synchronously when JavaScript or `Element` triggers an event. `Element.click()`, `type()`, and `dispatch_event()` automatically drain queued fetches, Promise jobs, and zero-delay timers. Supported scripts inserted during that work are then discovered and executed. Call `page.wait_for_selector()`, `page.wait_for_function()`, or `page.run_event_loop(timeout)` for timers scheduled in the future; queued `location.href`, `location.assign()`, and `location.replace()` navigations are followed automatically once the current page operation finishes. `Element.click()` follows a normal `<a href>` or supported `GET`/`POST` form (`application/x-www-form-urlencoded`, `multipart/form-data`, `text/plain`) unless an event handler cancels it. File inputs, HTML constraint validation, multiple-select controls, programmatic `form.submit()`, download links, and links targeting another context remain unsupported.

## ⚡ Quick Start

```python
from phantom_curl import OriginPolicy, PhantomClient, RetryConfig, StealthConfig

with PhantomClient(
    StealthConfig(impersonate="chrome"),
    retry_config=RetryConfig(max_attempts=3, backoff_factor=0.2),
    origin_policy=OriginPolicy(allowed_origins={"https://api.example.com"}),
) as client:
    # Make a regular HTTP request
    response = client.get("https://example.com")
    print(response.status_code)

    # Create a virtual page with the same network session and cookies.
    page = client.new_page("https://example.com")
    heading = page.query_selector("h1")
    print(heading.text if heading else "No heading")

    # localStorage changes share the same origin-scoped session state.
    page.eval("localStorage.setItem('visited', 'yes')")

    # Persist cookies and localStorage; writing the JSON is the application's job.
    state_json = client.export_storage_state().to_json()
```

### Async Quick Start (`asyncio`)

```python
import asyncio
from phantom_curl import AsyncPhantomClient, StealthConfig

async def main() -> None:
    async with AsyncPhantomClient(StealthConfig(impersonate="chrome")) as client:
        # Run multiple JS-enabled tabs concurrently on a single event loop.
        page1, page2 = client.new_page(), client.new_page()
        await asyncio.gather(
            page1.goto("https://example.com"),
            page2.goto("https://httpbin.org/html"),
        )
        print(await page1.title(), await page2.title())

asyncio.run(main())
```

## 📦 Installation

Install from PyPI (the `deno` PyPI package bundles the Deno binary automatically):

```bash
pip install phantom-curl
```

Or install the latest development version directly from GitHub:

```bash
pip install "git+https://github.com/Vislyy/phantom-curl.git"
```

## 🏗️ Architecture

PhantomCurl currently consists of three implemented layers, each available in both synchronous and native `asyncio` variants sharing Sans-I/O protocol helpers:
1. **Network Layer:** `NetworkSession` / `AsyncNetworkSession` over `curl_cffi` to execute requests with the required TLS fingerprint and shared cookie/storage state.
2. **Environment Layer:** `DenoContext` / `AsyncDenoContext` running a sandboxed **Deno** subprocess + **Linkedom** DOM paired with modular TypeScript bridges (`phantom_curl/engine/deno_runtime/`) accessed over newline-delimited JSON-RPC (`eval`, `initDOM`, `call`, `reset`).
3. **Page & Bridge Layer:** `Page`/`Element` and `AsyncPage`/`AsyncElement` orchestrating HTML loading, classic scripts, native V8 ES modules (`ModuleProxyServer` / `AsyncModuleProxyServer`), `fetch()`/`XHR`, cookies, storage, timers, and snapshots through the shared network session.

## 📚 Documentation

Full documentation site: **[https://vislyy.github.io/phantom-curl/](https://vislyy.github.io/phantom-curl/)**

- [Getting Started](https://github.com/Vislyy/phantom-curl/blob/main/docs/getting-started.md) — installation and core configuration models.
- [Synchronous Guide](https://github.com/Vislyy/phantom-curl/blob/main/docs/guides/sync.md) — `PhantomClient`, `Page`, `Element`, forms, `press()`, and waiting helpers.
- [Async Usage Guide](https://github.com/Vislyy/phantom-curl/blob/main/docs/async-guide.md) — parallel requests, `asyncio.Semaphore` tab pools, warm page reuse, and `StorageState`.
- [Browser & Web APIs](https://github.com/Vislyy/phantom-curl/blob/main/docs/browser-apis.md) — exact compatibility matrix and Deno sandbox guarantees.
- [API Reference](https://github.com/Vislyy/phantom-curl/blob/main/docs/api-reference.md) — full sync & async reference, models, and exceptions.
- [Architecture](https://github.com/Vislyy/phantom-curl/blob/main/docs/architecture.md) — Deno V8 sandbox, IPC, ES-module proxy, and Sans-I/O internals.
- [Troubleshooting & FAQ](https://github.com/Vislyy/phantom-curl/blob/main/docs/troubleshooting.md) — common errors, `OriginPolicy`, Windows event loop, and RAM tuning.

## Learning path

Want to contribute features yourself? Start with the [learning path](https://github.com/Vislyy/phantom-curl/blob/main/docs/learning-path.md): it gives scoped exercises, research topics, and testable completion criteria without handing you the implementation.

## 🤝 Contributing

We are open to suggestions! Read [CONTRIBUTING.md](https://github.com/Vislyy/phantom-curl/blob/main/CONTRIBUTING.md) to get started.

## 📜 License

This project is licensed under the MIT License - see the [LICENSE](https://github.com/Vislyy/phantom-curl/blob/main/LICENSE) file for details.
