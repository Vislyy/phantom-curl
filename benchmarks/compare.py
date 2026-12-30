"""
Reproducible local benchmark for PhantomCurl (Sync & Async) vs raw curl_cffi
(and Playwright Chromium when installed).

Spins up a deterministic local HTTP server serving realistic JS-rendered pages
(inline script + JSON fetch() + DOM card rendering) so results are repeatable
across machines without internet variance.

Run from repository root:
    python benchmarks/compare.py
"""

from __future__ import annotations

import asyncio
import ctypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import platform
import subprocess
import sys
import threading
import time
from typing import Iterator

from curl_cffi import requests as curl_requests

from phantom_curl import AsyncPhantomClient, PhantomClient, StealthConfig

NUM_PAGES = 12
ASYNC_WORKERS = 4


class _BenchmarkHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: object) -> None:
        pass

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        if self.path.startswith("/api/items/"):
            page_id = self.path.rsplit("/", 1)[-1]
            payload = {
                "page": page_id,
                "items": [{"id": i, "title": f"Item {page_id}-{i}", "price": 100 + i} for i in range(20)],
            }
            self._send(200, json.dumps(payload).encode("utf-8"), "application/json")
            return

        if self.path.startswith("/page/"):
            page_id = self.path.rsplit("/", 1)[-1]
            html = f"""<!DOCTYPE html>
<html>
<head><title>Catalog Page {page_id}</title></head>
<body>
  <h1>Catalog {page_id}</h1>
  <ul id="items"></ul>
  <script>
    fetch('/api/items/{page_id}')
      .then((r) => r.json())
      .then((data) => {{
        const list = document.getElementById('items');
        for (const item of data.items) {{
          const li = document.createElement('li');
          li.className = 'card';
          li.textContent = item.title + ' ($' + item.price + ')';
          list.appendChild(li);
        }}
      }});
  </script>
</body>
</html>"""
            self._send(200, html.encode("utf-8"), "text/html; charset=utf-8")
            return

        self._send(404, b"Not Found", "text/plain")


def _get_rss_mb(pid: int) -> float:
    """Return Resident Set Size (MB) for ``pid`` across Windows, Linux, and macOS."""
    system = platform.system()
    if system == "Windows":
        class _PMC(ctypes.Structure):
            _fields_ = [
                ("cb", ctypes.c_ulong),
                ("PageFaultCount", ctypes.c_ulong),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        handle = ctypes.windll.kernel32.OpenProcess(0x0410, False, pid)
        if not handle:
            return 0.0
        try:
            pmc = _PMC()
            pmc.cb = ctypes.sizeof(pmc)
            ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(pmc), pmc.cb)
            return pmc.WorkingSetSize / (1024 * 1024)
        finally:
            ctypes.windll.kernel32.CloseHandle(handle)

    if system == "Linux":
        try:
            with open(f"/proc/{pid}/status", encoding="utf-8") as fh:
                for line in fh:
                    if line.startswith("VmRSS:"):
                        return int(line.split()[1]) / 1024.0
        except OSError:
            return 0.0

    try:
        out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True).strip()
        return int(out) / 1024.0 if out else 0.0
    except Exception:
        return 0.0


def _start_server() -> tuple[ThreadingHTTPServer, str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _BenchmarkHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}"


def _bench_curl_cffi(urls: list[str]) -> dict[str, object]:
    t0 = time.perf_counter()
    rendered_cards = 0
    with curl_requests.Session(impersonate="chrome") as session:
        for url in urls:
            resp = session.get(url)
            if "card" in resp.text:
                rendered_cards += resp.text.count("class='card'")
    elapsed = time.perf_counter() - t0
    return {
        "name": "curl_cffi (HTTP only)",
        "total_s": elapsed,
        "per_page_ms": (elapsed / len(urls)) * 1000.0,
        "js_rendered": False,
        "cards": rendered_cards,
        "runtime_ram_mb": 0.0,
        "processes": 0,
    }


def _bench_phantom_sync(urls: list[str]) -> dict[str, object]:
    t0 = time.perf_counter()
    cold_s = 0.0
    warm_times: list[float] = []
    total_cards = 0
    peak_deno_mb = 0.0

    with PhantomClient(StealthConfig(impersonate="chrome")) as client:
        with client.new_page() as page:
            for idx, url in enumerate(urls):
                p0 = time.perf_counter()
                page.goto(url)
                cards = page.query_selector_all("li.card")
                dt = time.perf_counter() - p0
                total_cards += len(cards)
                if idx == 0:
                    cold_s = dt
                else:
                    warm_times.append(dt)
                if page._context_instance and page._context_instance._process:
                    peak_deno_mb = max(peak_deno_mb, _get_rss_mb(page._context_instance._process.pid))

    elapsed = time.perf_counter() - t0
    warm_avg_ms = (sum(warm_times) / len(warm_times)) * 1000.0 if warm_times else 0.0
    return {
        "name": "PhantomCurl Sync (1 warm Page)",
        "total_s": elapsed,
        "cold_ms": cold_s * 1000.0,
        "warm_ms": warm_avg_ms,
        "per_page_ms": (elapsed / len(urls)) * 1000.0,
        "js_rendered": total_cards == len(urls) * 20,
        "cards": total_cards,
        "runtime_ram_mb": peak_deno_mb,
        "processes": 1,
    }


async def _bench_phantom_async(urls: list[str], workers: int) -> dict[str, object]:
    queue: asyncio.Queue[str] = asyncio.Queue()
    for url in urls:
        queue.put_nowait(url)

    counts: list[int] = []
    worker_ram: list[float] = []

    async def _worker(client: AsyncPhantomClient) -> None:
        local_peak = 0.0
        async with client.new_page() as page:
            while not queue.empty():
                url = queue.get_nowait()
                try:
                    await page.goto(url)
                    cards = await page.query_selector_all("li.card")
                    counts.append(len(cards))
                    if page._context_instance and page._context_instance._process:
                        local_peak = max(local_peak, _get_rss_mb(page._context_instance._process.pid))
                finally:
                    queue.task_done()
        worker_ram.append(local_peak)

    t0 = time.perf_counter()
    async with AsyncPhantomClient(StealthConfig(impersonate="chrome")) as client:
        await asyncio.gather(*(_worker(client) for _ in range(workers)))
    elapsed = time.perf_counter() - t0

    total_cards = sum(counts)
    avg_tab_ram = sum(worker_ram) / len(worker_ram) if worker_ram else 0.0
    return {
        "name": f"PhantomCurl Async ({workers} warm tabs)",
        "total_s": elapsed,
        "per_page_ms": (elapsed / len(urls)) * 1000.0,
        "js_rendered": total_cards == len(urls) * 20,
        "cards": total_cards,
        "runtime_ram_mb": avg_tab_ram,
        "processes": workers,
    }


def _iter_rows(results: list[dict[str, object]]) -> Iterator[str]:
    yield f"Benchmark: {NUM_PAGES} JS-rendered pages (inline script + JSON fetch + 20 DOM cards each)"
    yield f"Platform:  {platform.system()} {platform.release()} | Python {sys.version.split()[0]}"
    yield ""
    header = f"{'Engine':34} | {'Total':>7} | {'Avg/page':>9} | {'JS Cards':>8} | {'RAM/tab':>8} | {'Procs':>5}"
    yield header
    yield "-" * len(header)
    for row in results:
        ram_str = f"{row['runtime_ram_mb']:.1f} MB" if row["runtime_ram_mb"] else "N/A"
        yield (
            f"{str(row['name']):34} | "
            f"{float(row['total_s']):6.2f}s | "
            f"{float(row['per_page_ms']):7.1f}ms | "
            f"{int(row['cards']):>8d} | "
            f"{ram_str:>8} | "
            f"{int(row['processes']):>5d}"
        )


def main() -> None:
    server, base_url = _start_server()
    urls = [f"{base_url}/page/{i}" for i in range(1, NUM_PAGES + 1)]
    try:
        sync_res = _bench_phantom_sync(urls)
        results = [
            _bench_curl_cffi(urls),
            sync_res,
            asyncio.run(_bench_phantom_async(urls, workers=ASYNC_WORKERS)),
        ]
    finally:
        server.shutdown()
        server.server_close()

    for line in _iter_rows(results):
        print(line)
    print(
        f"\nSync warm-isolate detail: first page (cold Deno start) = {sync_res['cold_ms']:.1f} ms, "
        f"subsequent pages (warm worker swap) = {sync_res['warm_ms']:.1f} ms avg."
    )


if __name__ == "__main__":
    main()
