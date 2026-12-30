<div align="center">

# 🕵️‍♂️ PhantomCurl

**Browser TLS impersonation (`curl_cffi`) + a sandboxed Deno (V8) & Linkedom runtime — without shipping 500 MB Chromium.**

[![PyPI version](https://img.shields.io/pypi/v/phantom-curl.svg?color=6d28d9)](https://pypi.org/project/phantom-curl/)
[![Python versions](https://img.shields.io/pypi/pyversions/phantom-curl.svg)](https://pypi.org/project/phantom-curl/)
[![OS](https://img.shields.io/badge/OS-Linux%20%7C%20macOS%20%7C%20Windows-blue.svg)](https://github.com/Vislyy/phantom-curl/actions/workflows/ci.yml)
[![CI](https://github.com/Vislyy/phantom-curl/actions/workflows/ci.yml/badge.svg)](https://github.com/Vislyy/phantom-curl/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-MkDocs%20Material-06b6d4.svg)](https://vislyy.github.io/phantom-curl/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/Vislyy/phantom-curl/blob/main/LICENSE)

[Documentation](https://vislyy.github.io/phantom-curl/) ·
[Getting Started](https://vislyy.github.io/phantom-curl/getting-started/) ·
[Async Guide](https://vislyy.github.io/phantom-curl/async-guide/) ·
[Browser APIs](https://vislyy.github.io/phantom-curl/browser-apis/) ·
[API Reference](https://vislyy.github.io/phantom-curl/api-reference/) ·
[Changelog](https://github.com/Vislyy/phantom-curl/blob/main/CHANGELOG.md)

</div>

---

## Why PhantomCurl?

Most scraping stacks force an awkward binary choice:
- **HTTP clients (`requests`, `httpx`, `curl_cffi`)** are tiny and fast, but cannot execute JavaScript or interact with a live DOM.
- **Full browsers (`Playwright`, `Selenium`)** execute everything, but consume **400–800 MB RAM across 10+ processes** and ship **>500 MB Chromium binaries**.

**PhantomCurl** fills the middle ground: real browser TLS/HTTP2 impersonation via **`curl_cffi`** paired with a **sandboxed Deno (V8) subprocess (~65–125 MB RAM, 1 process)** and **Linkedom**, available in both **synchronous** and native **`asyncio`** APIs.

| Capability | `requests` / `curl_cffi` | **PhantomCurl** | Playwright / Selenium |
| --- | :---: | :---: | :---: |
| Browser TLS / HTTP2 fingerprint | `curl_cffi` only | ✅ `curl_cffi` | ✅ Real browser |
| Executes classic JS & native V8 ES modules | ❌ | ✅ Deno V8 | ✅ Real browser |
| Interactive DOM (`click`, `type`, `press`, forms) | ❌ | ✅ Linkedom | ✅ Real browser |
| Native `asyncio` parallel tabs | HTTP only | ✅ `AsyncPage` | ✅ |
| RAM per page / tab | ~15–30 MB | **~65–125 MB (1 proc)** | ~400–800 MB (10+ procs) |
| Bundled binary size | ~10 MB | **~50 MB (`deno` wheel)** | >500 MB (Chromium) |
| Full pixel layout / WebGL / CAPTCHA solving | ❌ | ❌ | ✅ |

---

## Benchmarks

Local reproducible run of **`python benchmarks/compare.py`** (12 JS-rendered pages, each executing inline JS + `fetch('/api/items')` + rendering 20 DOM cards = **240 cards total**, Windows 10, Python 3.12):

| Engine | Total (12 pages) | Avg / page | JS Cards Rendered | RAM / tab | Subprocesses |
| --- | ---: | ---: | ---: | ---: | ---: |
| `curl_cffi` (HTTP only) | `0.01s` | `0.4 ms` | `0 / 240` ❌ | — | `0` |
| **PhantomCurl Sync** (1 warm `Page`) | **`1.78s`** | **`148.4 ms`** | **`240 / 240` ✅** | **`69.1 MB`** | **`1`** |
| **PhantomCurl Async** (4 warm `AsyncPage` tabs) | **`0.80s`** | **`66.3 ms`** | **`240 / 240` ✅** | **`64.1 MB`** | **`4`** |

> Warm isolate reuse: first page cold Deno startup took **358 ms**; subsequent navigations on the same `Page` swapped to a pre-warmed V8 Web Worker in **118 ms avg** (including HTTP + `fetch()` + DOM parsing).

---

## Installation

Install from PyPI — the `deno` package bundles the Deno 2.x binary for Linux, macOS, and Windows automatically (Python **3.10+**):

```bash
pip install phantom-curl
```

---

## Quick Start

### Async (`asyncio` — Parallel JS Tabs)

```python
import asyncio
from phantom_curl import AsyncPhantomClient, OriginPolicy, StealthConfig

async def main() -> None:
    async with AsyncPhantomClient(
        StealthConfig(impersonate="chrome"),
        origin_policy=OriginPolicy(allow_all_origins=True),
    ) as client:
        page1, page2 = client.new_page(), client.new_page()
        await asyncio.gather(
            page1.goto("https://quotes.toscrape.com/js/"),
            page2.goto("https://svelte.dev/"),
        )
        print(await page1.title(), "|", await page2.title())

asyncio.run(main())
```

### Sync (`PhantomClient` + `Page` + `Element`)

```python
from phantom_curl import OriginPolicy, PhantomClient, RetryConfig, StealthConfig

with PhantomClient(
    StealthConfig(impersonate="chrome"),
    retry_config=RetryConfig(max_attempts=3, backoff_factor=0.2),
    origin_policy=OriginPolicy(allowed_origins={"https://api.example.com"}),
) as client:
    with client.new_page() as page:
        page.goto("https://quotes.toscrape.com/js/")

        quotes = [el.text for el in page.query_selector_all(".quote .text")]
        print(f"Extracted {len(quotes)} JS-rendered quotes")

        # Export cookies (including HttpOnly) + origin-scoped localStorage as JSON
        state_json = client.export_storage_state().to_json()
```

---

## Key Features

- **TLS Impersonation & Session Portability:** `curl_cffi` browser profiles (`chrome`, `safari`), exponential-backoff `RetryConfig` (with `Retry-After` and race-free per-request overrides), HTTP/SOCKS proxies, shared `HttpOnly`-aware cookie jar, and JSON `StorageState` export/import.
- **Full `asyncio` Architecture:** `AsyncPhantomClient`, `AsyncPage`, and `AsyncElement` powered by `curl_cffi.requests.AsyncSession`, `asyncio.create_subprocess_exec` (zero blocking OS threads), concurrent in-page `fetch()` batches via `asyncio.gather()`, and a threadless `asyncio.start_server` module proxy.
- **Hardened Deno (V8) Sandbox:** Runs with `--no-prompt`, `--no-lock`, scoped `--allow-read`, V8 `--max-old-space-size`, **no `--allow-net`**, and `globalThis.Deno` deleted inside each Web Worker. Reuses one Deno supervisor across navigations via warm V8 Worker swaps.
- **Native V8 ES Modules & Import Maps:** Supports `<script defer>`, classic inline/external scripts, native V8 `<script type="module">` (live bindings, cycles, `top-level await`, dynamic `import()`), and `<script type="importmap">` — all routed through `curl_cffi` and `OriginPolicy`.
- **Interactive DOM, Keyboard & Forms:** `click()`, `type()`, `press("Enter" | "Control+A" | ...)`, `dispatch_event()`, `GET`/`POST` form submission (`urlencoded`, `multipart/form-data`, `text/plain`), `form.submit()`/`requestSubmit()`, inline `onclick`/`onsubmit`, and `StaleElementError` protection.
- **Modern Web APIs & Debugging:** `fetch(url | URL | Request)` + `FormData(form)` + `arrayBuffer()`/`blob()` + RFC 9110 per-hop redirects + `AbortController`, `XMLHttpRequest`, live `IntersectionObserver`, `MutationObserver`, `requestAnimationFrame`/`requestIdleCallback`, `history` SPA routing, `wait_for_selector()`, `wait_for_function()`, `console_messages`, and `save_html(inject_base=True)`.

---

## Examples

Ready-to-run scripts live in [`examples/`](https://github.com/Vislyy/phantom-curl/tree/main/examples):

| Script | What it demonstrates |
| --- | --- |
| [`01_http_and_retries.py`](https://github.com/Vislyy/phantom-curl/blob/main/examples/01_http_and_retries.py) | TLS impersonation, retries, per-request overrides, and shared session cookies |
| [`02_js_page_scraping.py`](https://github.com/Vislyy/phantom-curl/blob/main/examples/02_js_page_scraping.py) | Scraping a JS-rendered page with `Page`, `query_selector_all`, and console/error inspection |
| [`03_async_parallel_tabs.py`](https://github.com/Vislyy/phantom-curl/blob/main/examples/03_async_parallel_tabs.py) | High-throughput `asyncio.Queue` worker pool reusing warm `AsyncPage` tabs |
| [`04_forms_keyboard_and_storage.py`](https://github.com/Vislyy/phantom-curl/blob/main/examples/04_forms_keyboard_and_storage.py) | `type()`, `press("Enter")`, `wait_for_selector()`, and `StorageState` JSON export/restore |

---

## Architecture

```mermaid
flowchart TD
    Py["Python App<br/>PhantomClient / AsyncPhantomClient"]
    Net["Network Layer<br/>curl_cffi (TLS + Cookies + Retries)"]
    Page["Page & Bridge Layer<br/>HTML, Scripts, Timers, Forms, Storage"]
    Deno["Sandboxed Deno (V8) Subprocess<br/>Warm Web Worker + Linkedom DOM"]

    Py --> Net
    Py --> Page
    Page <-->|"JSON-RPC over stdin/stdout"| Deno
    Deno -.->|"fetch() / XHR / ES-module proxy (127.0.0.1)"| Net
```

Explore the full documentation at **[https://vislyy.github.io/phantom-curl/](https://vislyy.github.io/phantom-curl/)**:
- [Getting Started](https://vislyy.github.io/phantom-curl/getting-started/) · [Synchronous Guide](https://vislyy.github.io/phantom-curl/guides/sync/) · [Asynchronous Guide](https://vislyy.github.io/phantom-curl/async-guide/)
- [Browser & Web APIs Matrix](https://vislyy.github.io/phantom-curl/browser-apis/) · [API Reference](https://vislyy.github.io/phantom-curl/api-reference/) · [System Architecture](https://vislyy.github.io/phantom-curl/architecture/) · [Troubleshooting](https://vislyy.github.io/phantom-curl/troubleshooting/)

---

## Honest Scope & Limitations

PhantomCurl is currently in **Alpha (`0.4.x`)** and deliberately targets a fast, documented browser subset rather than full Chromium parity:
- **No visual layout or pixel rendering** (`getComputedStyle` evaluates inline styles and tag defaults only; no screenshots).
- **No Shadow DOM, `WebSocket`, or streaming `fetch()` bodies** yet.
- **No CAPTCHA solving or GPU/Canvas anti-bot bypass** (e.g. Cloudflare Turnstile, DataDome).
- **No browser CORS preflights** — `OriginPolicy` acts as an application-controlled allowlist instead.

See the exact per-API matrix in [Browser & Web APIs](https://vislyy.github.io/phantom-curl/browser-apis/).

---

## Contributing & License

Contributions, bug reports, and ideas are very welcome — see [CONTRIBUTING.md](https://github.com/Vislyy/phantom-curl/blob/main/CONTRIBUTING.md) and the [Learning Path](https://vislyy.github.io/phantom-curl/learning-path/).

Licensed under the **MIT License** — see [LICENSE](https://github.com/Vislyy/phantom-curl/blob/main/LICENSE).

<div align="center">
  <sub>If you find PhantomCurl useful, consider giving it a ⭐ on GitHub!</sub>
</div>
