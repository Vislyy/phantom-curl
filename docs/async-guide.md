# Asynchronous Guide (`asyncio`)

PhantomCurl provides a native `asyncio` stack — `AsyncPhantomClient`, `AsyncPage`, and `AsyncElement` — built on:

- `curl_cffi.requests.AsyncSession` (non-blocking TLS-impersonated HTTP),
- `asyncio.create_subprocess_exec` with `asyncio.Lock` pipe serialization and a 32 MiB `StreamReader` line buffer (zero blocking OS threads),
- a threadless `asyncio.start_server` loopback proxy (`AsyncModuleProxyServer`) for native V8 ES modules.

---

## 1. Concurrent HTTP Requests (`asyncio.gather`)

```python
import asyncio
from phantom_curl import AsyncPhantomClient, RetryConfig, StealthConfig

async def fetch_all(urls: list[str]) -> None:
    async with AsyncPhantomClient(
        StealthConfig(impersonate="chrome"),
        retry_config=RetryConfig(max_attempts=3, backoff_factor=0.2),
    ) as client:
        responses = await asyncio.gather(
            *(client.get(url) for url in urls)
        )
        for resp in responses:
            print(resp.status_code, resp.url, len(resp.text))

asyncio.run(fetch_all(["https://example.com", "https://httpbin.org/get"]))
```

!!! note "Race-free per-request overrides"
    Passing `max_attempts=5` or a custom `retry_config=...` to one `client.get(...)` call creates an isolated copy via `dataclasses.replace()` and never mutates `client.retry_config`, so sibling coroutines inside `asyncio.gather()` are never affected.

---

## 2. Parallel JS-Rendered Pages with Bounded Concurrency

Use an `asyncio.Semaphore` to cap how many Deno subprocesses run concurrently:

```python
import asyncio
from phantom_curl import AsyncPhantomClient, OriginPolicy, StealthConfig

async def scrape_page(
    sem: asyncio.Semaphore,
    client: AsyncPhantomClient,
    url: str,
) -> tuple[str, str, int]:
    async with sem:
        async with client.new_page() as page:
            await page.goto(url)
            await page.run_event_loop(timeout=1.0)
            return url, await page.title(), len(page.script_errors)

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
        for url, title, errs in results:
            print(f"{url} -> {title!r} (errors={errs})")

asyncio.run(main())
```

---

## 3. High-Throughput Worker Pool (Warm `AsyncPage` Reuse)

For scraping dozens or hundreds of JS pages, **keep a small fixed pool of `AsyncPage` workers** pulling URLs from an `asyncio.Queue`. Each worker reuses its Deno supervisor process and swaps to a pre-warmed V8 Web Worker in ~5–15 ms per navigation:

```python
import asyncio
from phantom_curl import AsyncPhantomClient, OriginPolicy, StealthConfig

async def worker(
    worker_id: int,
    queue: asyncio.Queue[str],
    client: AsyncPhantomClient,
    results: list[tuple[str, str]],
) -> None:
    async with client.new_page() as page:
        while not queue.empty():
            url = queue.get_nowait()
            try:
                await page.goto(url)  # Reuses live Deno process + warm V8 isolate!
                results.append((url, await page.title()))
            finally:
                queue.task_done()

async def scrape_many(urls: list[str], concurrency: int = 4) -> list[tuple[str, str]]:
    queue: asyncio.Queue[str] = asyncio.Queue()
    for url in urls:
        queue.put_nowait(url)

    results: list[tuple[str, str]] = []
    async with AsyncPhantomClient(
        StealthConfig(impersonate="chrome"),
        origin_policy=OriginPolicy(allow_all_origins=True),
    ) as client:
        tasks = [
            asyncio.create_task(worker(i, queue, client, results))
            for i in range(min(concurrency, len(urls)))
        ]
        await asyncio.gather(*tasks)
    return results
```

---

## 4. Interactive Async Workflows

All DOM reads and mutations on `AsyncPage` and `AsyncElement` are `async` methods (mirroring Playwright's `async_api`), while pure in-memory metadata (`page.url`, `page.status_code`, `page.ok`, `page.console_messages`, `page.script_errors`) remains synchronous:

```python
async with AsyncPhantomClient() as client:
    async with client.new_page() as page:
        await page.goto("https://example.com/search")

        box = await page.query_selector("input[name='q']")
        if box is not None:
            await box.type("phantom curl")
            await box.press("Enter")  # Submits GET/POST form automatically

        results = await page.wait_for_selector(".results-list", timeout=5.0)
        print(await results.text())
        await page.save_html("results_snapshot.html")
```

---

## 5. Concurrent `fetch()` Inside a Single `AsyncPage`

When a loaded webpage queues multiple `fetch()` or `XMLHttpRequest` calls in the same tick (for example `Promise.all([fetch('/api/a'), fetch('/api/b'), fetch('/api/c')])`), `AsyncPage` executes the entire batch concurrently via `asyncio.gather()`, rather than sequentially.

---

## 6. Task Cancellation & Clean Shutdown

- Cancelling an `asyncio.Task` that is awaiting `ctx.eval(...)` or `page.goto(...)` immediately terminates any stuck Deno subprocess so no orphan OS processes remain behind.
- Closing `AsyncPhantomClient` (via `async with` or `await client.close()`) automatically closes every live `AsyncPage` created from that client.

---

## 7. Persisting Sessions (`StorageState`)

`client.cookies`, `client.export_storage_state()`, and `client.import_storage_state()` operate purely on in-memory session state, so they are synchronous even on `AsyncPhantomClient`:

```python
from phantom_curl import AsyncPhantomClient, StorageState

async with AsyncPhantomClient() as client:
    async with client.new_page() as page:
        await page.goto("https://example.com/login")
        # ... sign in ...
    saved_json = client.export_storage_state().to_json()

# Restore in a new client later:
async with AsyncPhantomClient() as restored:
    restored.import_storage_state(StorageState.from_json(saved_json))
    resp = await restored.get("https://example.com/account")
```
