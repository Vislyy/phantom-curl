# Troubleshooting & FAQ

## 1. Page `fetch()` or ES module fails with "outside the page's same-origin boundary"

**Cause:** By default, `OriginPolicy()` only allows page JavaScript to fetch or import from the exact same origin (`scheme://host[:port]`) as the loaded page. Many websites load APIs or scripts from subdomains (`api.example.com`) or CDNs (`cdn.jsdelivr.net`, `github.githubassets.com`).

**Fix:** Configure `OriginPolicy` on your client:

```python
from phantom_curl import OriginPolicy, PhantomClient

# Recommended: allow only trusted subdomains / CDNs
client = PhantomClient(
    origin_policy=OriginPolicy(allowed_origins={"https://api.example.com", "https://cdn.example.com"})
)

# Or allow all HTTP(S) origins during exploration
client = PhantomClient(origin_policy=OriginPolicy(allow_all_origins=True))
```

---

## 2. `WaitTimeoutError` returns immediately (before `timeout` seconds elapse)

**Cause:** This is intentional! PhantomCurl tracks every pending JavaScript timer deterministically. If your selector/expression is still falsy **and** the page has zero pending timers left in the queue, nothing in the future can mutate the DOM — so PhantomCurl fails fast instead of wasting 5 seconds sleeping.

**What to check:**
1. Inspect `page.script_errors` — a JS error or blocked cross-origin `fetch()` may have prevented the content from rendering.
2. Inspect `page.console_messages` for application logs.
3. Save the current DOM with `page.save_html("debug.html")` and open it in a browser to see what actually rendered.

---

## 3. `StaleElementError: Element '...' is no longer attached to the current DOM`

**Cause:** You kept an `Element` / `AsyncElement` reference from before a navigation (`page.goto()`, clicking `<a href>`, submitting a `<form>`, or JS setting `location.href`). After navigation, the old DOM generation is invalidated.

**Fix:** Re-query the element on the new page with `page.query_selector(...)` after the navigation completes.

---

## 4. `CurlCffiWarning: Proactor event loop does not implement add_reader` on Windows

When using `AsyncPhantomClient` on Windows with Python's default `ProactorEventLoop`, `curl_cffi` prints a benign warning because it spins up a small internal selector thread for socket readiness.

- **Important:** Do **not** switch to `WindowsSelectorEventLoopPolicy` if you use `AsyncPage`! Python's `asyncio.create_subprocess_exec` (used by `AsyncDenoContext`) requires `ProactorEventLoop` on Windows.
- Everything works normally under `ProactorEventLoop`. If you want to silence the warning in your application or `pytest.ini`, filter `curl_cffi.aio`:

```python
import warnings
warnings.filterwarnings("ignore", message="Proactor event loop does not implement add_reader")
```

---

## 5. A heavy page times out with `JSRuntimeError: Deno ... timed out after 5.0s`

**Cause:** By default, each single `eval()` / `call()` RPC in `DenoContext` / `AsyncDenoContext` enforces a 5-second `time_limit` to protect your process from infinite JS loops (`while (true) {}`) or runaway framework hydration loops.

When a timeout occurs, the stuck Deno subprocess is terminated cleanly. Calling `page.goto(next_url)` automatically spawns a fresh Deno subprocess on the next navigation.

---

## 6. How much RAM does PhantomCurl use in parallel async scraping?

- Each active `AsyncPage` runs one Deno subprocess (~70–125 MB RSS depending on page size).
- **Best practice for high-volume scraping:** Create a fixed pool of N reusable `AsyncPage` tabs (e.g. `4–8` workers) instead of spawning 100 tabs simultaneously. Reusing an `AsyncPage` across `goto()` calls swaps its warm V8 Web Worker in ~5–15 ms while keeping RAM bounded and constant.

---

## 7. Does PhantomCurl bypass Cloudflare Turnstile / DataDome / CAPTCHAs?

**No.** PhantomCurl provides browser-like TLS impersonation (`curl_cffi`) and a lightweight JS/DOM runtime (Deno + Linkedom), which handles standard TLS fingerprinting and JS-rendered content. It does **not** solve CAPTCHAs, proof-of-work anti-bot challenges, or GPU/Canvas pixel-hash verification.
