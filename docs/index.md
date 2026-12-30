# PhantomCurl

**Browser-like TLS impersonation meets a lightweight, sandboxed V8 JavaScript & DOM runtime — without shipping Chromium.**

PhantomCurl combines **`curl_cffi`** (Chrome/Safari TLS & HTTP/2 fingerprints), **Deno (V8)** (a single sandboxed subprocess with warm Web Worker isolates), and **Linkedom** (fast DOM parsing and selectors) behind a clean synchronous and native **`asyncio`** Python API.

!!! warning "Experimental & Educational Status"
    PhantomCurl implements a well-defined, documented browser subset rather than full Chromium rendering. Layout/painting, full CSS cascade computation, CORS preflights, WebSockets, and CAPTCHA/GPU challenges are intentionally outside its current scope. See [Browser & Web APIs](browser-apis.md) for the exact compatibility matrix.

---

## Why PhantomCurl?

| Capability | `requests` / `httpx` / `curl_cffi` | **PhantomCurl** | Playwright / Selenium |
| --- | --- | --- | --- |
| Browser TLS / HTTP2 fingerprint | `curl_cffi` only | Yes (`curl_cffi`) | Yes (real browser) |
| Executes classic JS & native V8 ES modules | No | **Yes (Deno V8)** | Yes |
| Interactive DOM (`click`, `type`, `press`, forms) | No | **Yes (Linkedom)** | Yes |
| RAM per page / tab | ~15–30 MB | **~70–125 MB (1 process)** | ~400–800 MB (10+ processes) |
| Binary download size | ~10 MB | **~50 MB (`deno` wheel)** | >500 MB (Chromium) |
| Native `asyncio` parallel tabs | HTTP only | **Yes (`AsyncPage` + `asyncio.gather`)** | Yes |
| Full pixel rendering / GPU / WebGL | No | No | Yes |

---

## Quick Start

=== "Async (`asyncio`)"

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
            print(await page1.title())
            print(await page2.title())

    asyncio.run(main())
    ```

=== "Sync"

    ```python
    from phantom_curl import OriginPolicy, PhantomClient, RetryConfig, StealthConfig

    with PhantomClient(
        StealthConfig(impersonate="chrome"),
        retry_config=RetryConfig(max_attempts=3, backoff_factor=0.2),
        origin_policy=OriginPolicy(allowed_origins={"https://api.example.com"}),
    ) as client:
        page = client.new_page()
        page.goto("https://quotes.toscrape.com/js/")

        quotes = [el.text for el in page.query_selector_all(".quote .text")]
        print(f"Loaded {len(quotes)} JS-rendered quotes")

        # Export cookies + origin-scoped localStorage as JSON
        state_json = client.export_storage_state().to_json()
    ```

---

## Benchmarks

Local reproducible run (`python benchmarks/compare.py`, 12 JS-rendered pages with inline scripts + `fetch()` + 20 DOM cards each = **240 cards total**):

| Engine | Total (12 pages) | Avg / page | JS Cards | RAM / tab | Subprocesses |
| --- | ---: | ---: | ---: | ---: | ---: |
| `curl_cffi` (HTTP only) | `0.01s` | `0.4 ms` | `0 / 240` | — | `0` |
| **PhantomCurl Sync** (1 warm `Page`) | **`1.78s`** | **`148.4 ms`** | **`240 / 240`** | **`69.1 MB`** | **`1`** |
| **PhantomCurl Async** (4 warm tabs) | **`0.80s`** | **`66.3 ms`** | **`240 / 240`** | **`64.1 MB`** | **`4`** |

---

## How It Works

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

1. **All network traffic stays in Python (`curl_cffi`):** Deno runs **without `--allow-net`**, without filesystem write access, and with `globalThis.Deno` removed inside each Web Worker. Every `fetch()`, `XMLHttpRequest`, external `<script>`, and ES module import is routed through your configured TLS profile, proxies, cookies, and `OriginPolicy`.
2. **Warm Web Worker reuse:** Calling `goto()` repeatedly on the same `Page` or `AsyncPage` swaps to a pre-warmed V8 isolate inside the same OS process (~5–15 ms) instead of spawning a fresh Deno process every time.
3. **Full Sync & Async parity:** Every layer — network session, Deno subprocess IPC, fetch/XHR interceptor, ES-module loopback proxy, DOM builder, page, and element proxy — exists in both synchronous and native `asyncio` variants sharing Sans-I/O protocol logic.

---

## Where to Go Next

- **[Getting Started](getting-started.md)** — installation, configuration models, and your first requests.
- **[Synchronous Guide](guides/sync.md)** — forms, keyboard `press()`, waiting helpers, cookies, and `save_html()`.
- **[Asynchronous Guide](async-guide.md)** — concurrent scraping with `asyncio.gather()`, `Semaphore` tab pools, and cancellation.
- **[Browser & Web APIs](browser-apis.md)** — exact compatibility table for JS/DOM features and sandbox rules.
- **[API Reference](api-reference.md)** — every public class, method, parameter, and exception.
