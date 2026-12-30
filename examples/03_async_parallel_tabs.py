"""Example 3: Concurrent JS-rendered scraping with AsyncPhantomClient and warm AsyncPage reuse."""

import asyncio
import time

from phantom_curl import AsyncPhantomClient, OriginPolicy, StealthConfig

URLS = [
    "https://quotes.toscrape.com/js/",
    "https://quotes.toscrape.com/js-delayed/",
    "https://svelte.dev/",
    "https://vuejs.org/",
]


async def worker(
    queue: asyncio.Queue[str],
    client: AsyncPhantomClient,
    results: list[tuple[str, int, str, int]],
) -> None:
    async with client.new_page() as page:
        while not queue.empty():
            url = queue.get_nowait()
            try:
                resp = await page.goto(url)
                await page.run_event_loop(timeout=1.0)
                title = (await page.title()).strip()
                results.append((url, resp.status_code, title, len(page.script_errors)))
            finally:
                queue.task_done()


async def main() -> None:
    t0 = time.perf_counter()
    queue: asyncio.Queue[str] = asyncio.Queue()
    for url in URLS:
        queue.put_nowait(url)

    results: list[tuple[str, int, str, int]] = []
    async with AsyncPhantomClient(
        StealthConfig(impersonate="chrome"),
        origin_policy=OriginPolicy(allow_all_origins=True),
    ) as client:
        # 2 parallel Deno tabs pulling from the queue and reusing warm isolates
        await asyncio.gather(*(worker(queue, client, results) for _ in range(2)))

    for url, status, title, err_count in results:
        print(f"[{status}] {url} -> {title!r} (script_errors={err_count})")
    print(f"Done in {time.perf_counter() - t0:.2f}s")


if __name__ == "__main__":
    asyncio.run(main())
