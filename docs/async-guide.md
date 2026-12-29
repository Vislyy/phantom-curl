# Async Usage Guide (`asyncio`)

PhantomCurl provides a first-class `asyncio` stack (`AsyncPhantomClient`, `AsyncPage`, `AsyncElement`) built on `curl_cffi.requests.AsyncSession`, `asyncio.create_subprocess_exec`, and a threadless `asyncio.start_server` ES-module proxy.

---

## 1. Concurrent HTTP Requests

```python
import asyncio
from phantom_curl import AsyncPhantomClient, RetryConfig, StealthConfig

async def fetch_all(urls: list[str]) -> None:
    async with AsyncPhantomClient(
        StealthConfig(impersonate="chrome"),
        retry_config=RetryConfig(max_attempts=3, backoff_factor=0.2),
    ) as client:
        responses = await asyncio.gather(*(client.get(url) for url in urls))
        for resp in responses:
            print(resp.status_code, resp.url, len(resp.text))

asyncio.run(fetch_all(["https://example.com", "https://httpbin.org/get"]))
```

Per-request overrides (`max_attempts=5` or `retry_config=...`) never mutate `client.retry_config`, so concurrent `asyncio.gather()` calls stay isolated.

---

## 2. Parallel JS-Rendered Pages with Concurrency Limits

Each `AsyncPage` owns an isolated Deno subprocess (~50–75 MB RAM) while sharing cookies and `localStorage` with `AsyncPhantomClient`. Use an `asyncio.Semaphore` when scraping many URLs so you control peak CPU and RAM:

```python
import asyncio
from phantom_curl import AsyncPhantomClient, OriginPolicy, StealthConfig

async def scrape_page(
    sem: asyncio.Semaphore,
    client: AsyncPhantomClient,
    url: str,
) -> tuple[str, str]:
    async with sem:
        async with client.new_page() as page:
            await page.goto(url)
            await page.run_event_loop(timeout=1.0)
            return url, await page.title()

async def main() -> None:
    urls = [
        "https://quotes.toscrape.com/js/",
        "https://quotes.toscrape.com/js-delayed/",
        "https://svelte.dev/",
        "https://vuejs.org/",
    ]
    sem = asyncio.Semaphore(4)  # At most 4 concurrent Deno tabs
    async with AsyncPhantomClient(
        StealthConfig(impersonate="chrome"),
        origin_policy=OriginPolicy(allow_all_origins=True),
    ) as client:
        results = await asyncio.gather(*(scrape_page(sem, client, u) for u in urls))
        for url, title in results:
            print(f"{url} -> {title}")

asyncio.run(main())
```

---

## 3. Reusing One `AsyncPage` Across Navigations

If you scrape sequentially (or per-worker in a pool of N workers), **reuse the same `AsyncPage` across `goto()` calls**:

```python
async with client.new_page() as page:
    for url in urls:
        await page.goto(url)  # Reuses the live Deno supervisor + warm V8 Worker!
        print(await page.title())
```

Reusing `AsyncPage` swaps to a pre-warmed V8 Web Worker isolate (~5–15 ms) instead of spawning a fresh Deno OS process on every URL.

---

## 4. Interactive Workflows (`type`, `press`, `click`, `wait_for_selector`)

```python
async with AsyncPhantomClient() as client:
    async with client.new_page() as page:
        await page.goto("https://example.com/search")
        search_box = await page.query_selector("input[name='q']")
        if search_box is not None:
            await search_box.type("phantom curl")
            await search_box.press("Enter")

        result = await page.wait_for_selector(".results-list", timeout=5.0)
        print(await result.text())
```

---

## 5. Persisting Sessions (`StorageState`)

`cookies`, `export_storage_state()`, and `import_storage_state()` operate purely on in-memory session state, so they are synchronous even on `AsyncPhantomClient`:

```python
async with AsyncPhantomClient() as client:
    async with client.new_page() as page:
        await page.goto("https://example.com/login")
        # ... login ...
    saved_json = client.export_storage_state().to_json()

# Later, in a new process or client:
from phantom_curl import StorageState

async with AsyncPhantomClient() as restored:
    restored.import_storage_state(StorageState.from_json(saved_json))
    resp = await restored.get("https://example.com/account")
```
