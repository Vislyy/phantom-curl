# Getting Started

## Requirements

- **Python 3.10+** (tested on Python 3.10–3.12 across Windows, Linux, and macOS).
- **No manual browser or Deno installation required:** installing `phantom-curl` automatically pulls `curl_cffi`, `deno` (which bundles the Deno 2.x binary for your platform), and `language-tags`.

---

## Installation

Install the latest release from PyPI:

```bash
pip install phantom-curl
```

Or install the latest development branch from GitHub:

```bash
pip install "git+https://github.com/Vislyy/phantom-curl.git"
```

Verify your installation:

```bash
python -c "import phantom_curl; print(phantom_curl.__all__)"
```

---

## Step 1: Raw TLS-Impersonated HTTP Requests

When you don't need JavaScript execution, use `PhantomClient` (or `AsyncPhantomClient`) directly like `requests` or `httpx`:

=== "Sync"

    ```python
    from phantom_curl import PhantomClient, StealthConfig

    with PhantomClient(StealthConfig(impersonate="chrome")) as client:
        resp = client.get("https://httpbin.org/get", params={"hello": "world"})
        print(resp.status_code, resp.json()["args"])

        post_resp = client.post("https://httpbin.org/post", json={"items": [1, 2, 3]})
        print(post_resp.json()["json"])
    ```

=== "Async"

    ```python
    import asyncio
    from phantom_curl import AsyncPhantomClient, StealthConfig

    async def main() -> None:
        async with AsyncPhantomClient(StealthConfig(impersonate="chrome")) as client:
            r1, r2 = await asyncio.gather(
                client.get("https://httpbin.org/get", params={"page": "1"}),
                client.post("https://httpbin.org/post", json={"ok": True}),
            )
            print(r1.status_code, r2.status_code)

    asyncio.run(main())
    ```

---

## Step 2: Loading a JavaScript-Rendered Page

A `Page` (or `AsyncPage`) shares the client's cookies and `localStorage`, executes inline, external, `<script defer>`, and native V8 `<script type="module">` scripts, and lets you query and interact with the live DOM:

```python
from phantom_curl import OriginPolicy, PhantomClient, StealthConfig

with PhantomClient(
    StealthConfig(impersonate="chrome"),
    origin_policy=OriginPolicy(allow_all_origins=True),
) as client:
    with client.new_page() as page:
        page.goto("https://quotes.toscrape.com/js/")

        # Query live DOM nodes rendered by JavaScript
        first_quote = page.query_selector(".quote .text")
        print(first_quote.text if first_quote else "Not found")

        # Inspect any JS errors or console output captured during load
        print("Script errors:", page.script_errors)
        print("Console logs:", page.console_messages)
```

---

## Step 3: Core Configuration Models

All configuration objects are **frozen immutable dataclasses** (`@dataclass(frozen=True, slots=True)`). You can safely share them across clients and derive modified copies with `dataclasses.replace()`.

### `StealthConfig`

Controls TLS impersonation, browser language preferences (`navigator.languages`), and default HTTP headers:

```python
from phantom_curl import StealthConfig

stealth = StealthConfig(
    impersonate="chrome",
    languages=("en-US", "en", "uk"),
    extra_headers={"Accept-Language": "en-US,en;q=0.9"},
)
```

### `RetryConfig`

Controls automatic retries on transient connection errors, timeouts, and retryable HTTP status codes (`408`, `429`, `500`, `502`, `503`, `504`). Retries default to `max_attempts=1` (disabled) so opting in is explicit:

```python
from phantom_curl import PhantomClient, RetryConfig

retry = RetryConfig(
    max_attempts=3,
    backoff_factor=0.5,  # delays: 0.5s, 1.0s (or server Retry-After header)
)

with PhantomClient(retry_config=retry) as client:
    # Override attempt count for a single request without mutating client.retry_config
    resp = client.get("https://example.com/flaky", max_attempts=5)
```

### `OriginPolicy`

By default, page JavaScript (`fetch()`, `XMLHttpRequest`, and ES modules) is restricted to **same-origin requests only** for security. Many modern websites load APIs or scripts from subdomains or CDNs — configure `OriginPolicy` accordingly:

```python
from phantom_curl import OriginPolicy

# 1. Strict default: only the page's own origin
strict = OriginPolicy()

# 2. Explicit allowlist (recommended for production scraping)
scoped = OriginPolicy(allowed_origins={"https://api.example.com", "https://cdn.example.com"})

# 3. Allow any HTTP(S) origin (convenient for exploratory scraping)
permissive = OriginPolicy(allow_all_origins=True)
```

!!! tip "OriginPolicy only applies to page JavaScript"
    Direct HTTP requests made via `client.get()` / `client.post()` are controlled by your own Python code and are **not** restricted by `OriginPolicy`.

### `ProxyConfig`

Pass either a structured `ProxyConfig` or a plain proxy URL string:

```python
from phantom_curl import PhantomClient, ProxyConfig

proxy = ProxyConfig(host="127.0.0.1", port=8080, username="user", password="secret", scheme="http")

with PhantomClient() as client:
    client.get("https://example.com", proxy=proxy)
    # Or directly as a string (supports http, https, socks4, socks5, socks5h)
    client.get("https://example.com", proxy="socks5://127.0.0.1:1080")
```
