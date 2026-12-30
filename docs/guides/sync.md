# Synchronous Guide

This guide covers everyday patterns with `PhantomClient`, `Page`, and `Element`.

---

## 1. HTTP Methods & Redirect Defaults

`PhantomClient` exposes all standard HTTP verbs with safe redirect defaults:

- **Read methods (`get`, `head`, `options`):** `allow_redirects=True` by default, accept `params=...`.
- **Write methods (`post`, `put`, `patch`, `delete`):** `allow_redirects=False` by default (preventing accidental silent redirects on login or form endpoints), accept `data=...` and `json=...` (for `post`/`put`/`patch`).

```python
from phantom_curl import PhantomClient

with PhantomClient() as client:
    r_get = client.get("https://httpbin.org/get", params={"sort": "asc"})
    r_post = client.post("https://httpbin.org/post", json={"query": "laptop"}, allow_redirects=True)
    r_del = client.delete("https://httpbin.org/delete")
```

---

## 2. Cookies & Portable `StorageState`

`PhantomClient` and every `Page` it creates share a single cookie jar and origin-scoped `localStorage`.

### Live Cookie Access

```python
with PhantomClient() as client:
    client.get("https://httpbin.org/cookies/set/session_id/abc123")
    print(client.cookies["session_id"])  # "abc123"

    # Set a cookie manually before opening a page
    client.cookies.set("theme", "dark", domain="httpbin.org", path="/")
```

`HttpOnly` cookies are tracked accurately: they are sent on HTTP requests and `fetch()` calls, preserved in `StorageState`, and hidden from JavaScript's `document.cookie` and `response.headers`.

### Saving & Restoring Sessions

Export cookies and `localStorage` as a JSON string and restore them later in another process:

```python
from pathlib import Path
from phantom_curl import PhantomClient, StorageState

# 1. Capture session state
with PhantomClient() as client:
    page = client.new_page("https://example.com")
    page.eval("localStorage.setItem('token', 'xyz')")
    Path("session.json").write_text(client.export_storage_state().to_json(), encoding="utf-8")

# 2. Restore in a brand-new client
saved = StorageState.from_json(Path("session.json").read_text(encoding="utf-8"))
with PhantomClient() as client:
    client.import_storage_state(saved)  # clear_existing=False to merge instead of replacing
    page = client.new_page("https://example.com")
    print(page.eval("localStorage.getItem('token')"))  # "xyz"
```

---

## 3. Page Lifecycle & Warm Isolate Reuse

Each `Page` lazily starts one sandboxed Deno supervisor process on its first navigation and keeps a pre-warmed standby V8 Web Worker inside that process.

!!! tip "Reuse one `Page` across sequential URLs"
    Calling `page.goto(next_url)` on an existing `Page` resets to a clean V8 Worker isolate (~5–15 ms) without spawning a new OS process.

```python
with PhantomClient() as client:
    with client.new_page() as page:
        for url in ["https://example.com", "https://quotes.toscrape.com/js/"]:
            resp = page.goto(url)
            print(resp.status_code, page.title)
```

When the `PhantomClient` exits its `with` block, it automatically closes every live `Page` created from it (tracked via a `weakref.WeakSet`, so closed pages are garbage-collected without leaking memory).

---

## 4. Querying & Interacting with `Element`

`page.query_selector(selector)` returns an `Element` proxy (or `None`), and `page.query_selector_all(selector)` returns a list of `Element` proxies in document order.

### Reading DOM State

```python
heading = page.query_selector("h1")
if heading is not None:
    print(heading.text)                  # JS textContent
    print(heading.inner_html)            # JS innerHTML
    print(heading.html)                  # JS outerHTML
    print(heading.attrs)                 # dict[str, str]
    print(heading.get_attribute("id"))   # Optional[str]
```

### Clicking, Typing, Keyboard `press()`, and Forms

```python
search_input = page.query_selector("input[name='q']")
assert search_input is not None

# 1. Type text (dispatches input, change, blur)
search_input.type("mechanical keyboard")

# 2. Press Enter to submit the enclosing GET or POST <form>
search_input.press("Enter")

# Or click a submit button / link / checkbox / radio directly
btn = page.query_selector("button[type='submit']")
if btn is not None:
    btn.click()
```

Supported interactions automatically drain immediate microtasks, `fetch()`/`XHR` calls, zero-delay timers, newly inserted `<script>` tags, and queued `location` / form navigations before returning.

### Stale Element Protection

Every `Element` records the page's navigation generation. If the page navigates to a new document, touching an old `Element` raises `StaleElementError` instead of silently operating on the wrong node:

```python
from phantom_curl import StaleElementError

link = page.query_selector("a.next")
link.click()  # navigates to a new page

try:
    print(link.text)
except StaleElementError as err:
    print(f"Element stale after navigating from {err.created_url} to {err.current_url}")
```

---

## 5. Waiting for Dynamic Content

Pages that render data after `setTimeout()`, `requestAnimationFrame()`, `requestIdleCallback()`, `IntersectionObserver`, or chained `fetch()` calls can be driven deterministically:

```python
from phantom_curl import WaitTimeoutError

# Wait for a selector to appear (steps timer-by-timer; no busy polling!)
try:
    card = page.wait_for_selector(".product-card", timeout=5.0)
    print(card.text)
except WaitTimeoutError:
    print("Product cards did not appear within 5s")

# Wait for an arbitrary JS expression to become truthy
count = page.wait_for_function("document.querySelectorAll('.item').length >= 10", timeout=5.0)

# Or advance pending timers up to a fixed budget
page.run_event_loop(timeout=1.0)
```

!!! note "Smart early timeout"
    Because PhantomCurl tracks every pending JS timer deterministically, `wait_for_selector()` and `wait_for_function()` fail immediately with `WaitTimeoutError` if no pending timers remain — instead of wasting the full timeout sleeping.

---

## 6. Debugging Pages

PhantomCurl gives you three built-in tools to see exactly what happened inside JavaScript:

```python
# 1. Inspect uncaught JS / script-loading errors (page load continues past single script errors)
for err in page.script_errors:
    print("JS ERROR:", err)

# 2. Inspect console.log / info / warn / error / debug output
for msg in page.console_messages:
    print(f"[console.{msg.log_level}] {msg.text}")

# 3. Save a browser-viewable HTML snapshot (injects/resolves <base href="..."> without mutating live DOM)
page.save_html("debug_snapshot.html", inject_base=True)
```
