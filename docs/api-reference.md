# PhantomCurl API Reference

This guide documents the public synchronous and asynchronous APIs exported from `phantom_curl`.

```python
from phantom_curl import (
    PhantomClient,
    AsyncPhantomClient,
    Page,
    AsyncPage,
    Element,
    AsyncElement,
    StealthConfig,
    RetryConfig,
    OriginPolicy,
    ProxyConfig,
    StorageState,
    Response,
    Cookie,
    ConsoleMessage,
)
```

---

## Configuration Models

All configuration models are immutable (`@dataclass(frozen=True, slots=True)`). Use `dataclasses.replace()` to derive variants without mutating shared instances.

### `StealthConfig`
Controls TLS impersonation and baseline browser identity.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `impersonate` | `str` | `"chrome"` | `curl_cffi` TLS/HTTP2 browser profile (e.g. `"chrome"`, `"safari"`). |
| `languages` | `tuple[str, ...]` | `("en-US", "en")` | Exposed via `navigator.languages` and `navigator.language`. |
| `extra_headers` | `Mapping[str, str]` | `{}` | Default HTTP headers added to every request in the session. |

### `RetryConfig`
Controls automatic retries for transient network errors and selected HTTP status codes.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `max_attempts` | `int` | `1` | Total attempts (`1` disables retries). |
| `backoff_factor` | `float` | `0.25` | Exponential delay base: `backoff_factor * 2^(retry - 1)`. |
| `retry_status_codes` | `FrozenSet[int]` | `{408, 429, 500, 502, 503, 504}` | Status codes eligible for retry. |
| `allowed_methods` | `FrozenSet[str]` | `{"GET", "HEAD", "OPTIONS", "PUT", "DELETE"}` | HTTP methods eligible for status retries. |

### `OriginPolicy`
Controls which origins page JavaScript (`fetch()`, `XMLHttpRequest`, and ES modules) may contact. Same-origin requests are always permitted.

```python
OriginPolicy()                                          # same-origin only (default)
OriginPolicy(allowed_origins={"https://api.site.com"})  # explicit allowlist
OriginPolicy(allow_all_origins=True)                    # allow any HTTP(S) origin
```

### `ProxyConfig`
Structured proxy configuration (strings like `"http://user:pass@127.0.0.1:8080"` are also accepted anywhere `proxy=` or `proxies=` is supported).

---

## `PhantomClient` & `AsyncPhantomClient`

Both clients share the same constructor and HTTP methods, with `AsyncPhantomClient` exposing `async def` request/close methods and `async with`.

```python
# Synchronous
with PhantomClient(
    stealth_config=StealthConfig(impersonate="chrome"),
    retry_config=RetryConfig(max_attempts=3),
    origin_policy=OriginPolicy(allow_all_origins=True),
) as client:
    resp = client.get("https://example.com", params={"q": "1"}, max_attempts=2)
    page = client.new_page("https://example.com")

# Asynchronous
async with AsyncPhantomClient(
    stealth_config=StealthConfig(impersonate="chrome"),
    retry_config=RetryConfig(max_attempts=3),
    origin_policy=OriginPolicy(allow_all_origins=True),
) as client:
    resp = await client.get("https://example.com", params={"q": "1"})
    async with client.new_page() as page:
        await page.goto("https://example.com")
```

### HTTP Methods
- `get(url, params=None, headers=None, cookies=None, timeout=30.0, allow_redirects=True, verify=True, proxy=None, proxies=None, max_attempts=None, retry_config=None)`
- `head(...)`, `options(...)` (default `allow_redirects=True`)
- `post(url, data=None, json=None, ..., allow_redirects=False)`
- `put(...)`, `patch(...)`, `delete(...)` (default `allow_redirects=False`)
- `AsyncPhantomClient.request(method, url, *, ...)` — generic HTTP method entry point.

### Session & Storage State
- `client.cookies` — live mutable view of session cookies (`dict`-like indexing, `.set()`, `.delete()`, `.to_cookies()`).
- `client.export_storage_state() -> StorageState` — JSON-serializable snapshot (`state.to_json()`, `StorageState.from_json(raw)`).
- `client.import_storage_state(state, *, clear_existing=True)` — restore or merge cookies and origin-scoped `localStorage`.
- `client.new_page()` — creates a `Page` (or `AsyncPage`) sharing the client's cookies and `localStorage`; automatically closed when the client closes.

---

## `Page` & `AsyncPage`

| Operation | `Page` (sync) | `AsyncPage` (`asyncio`) |
| --- | --- | --- |
| Navigate | `page.goto(url)` | `await page.goto(url)` |
| Serialized HTML | `page.html` / `page.content()` | `await page.html()` / `await page.content()` |
| Document title | `page.title` | `await page.title()` |
| Body text | `page.text` | `await page.text()` |
| Query one / all | `page.query_selector(sel)` / `query_selector_all(sel)` | `await page.query_selector(sel)` / `await page.query_selector_all(sel)` |
| Evaluate JS | `page.evaluate(code)` / `page.eval(code)` | `await page.evaluate(code)` / `await page.eval(code)` |
| Wait for selector | `page.wait_for_selector(sel, timeout=5.0)` | `await page.wait_for_selector(sel, timeout=5.0)` |
| Wait for JS truthy | `page.wait_for_function(expr, timeout=5.0)` | `await page.wait_for_function(expr, timeout=5.0)` |
| Drain timers | `page.run_event_loop(timeout=0.0)` | `await page.run_event_loop(timeout=0.0)` |
| Save HTML snapshot | `page.save_html(path, inject_base=True)` | `await page.save_html(path, inject_base=True)` |
| Close runtime | `page.close()` / `with page:` | `await page.close()` / `async with page:` |

**Synchronous metadata available on both `Page` and `AsyncPage`:**
- `page.url`, `page.origin`, `page.referrer`
- `page.response`, `page.status_code`, `page.ok`, `page.is_loaded`
- `page.script_errors: list[Exception]`
- `page.console_messages: list[ConsoleMessage]` (`msg.log_level`, `msg.text`)

---

## `Element` & `AsyncElement`

DOM node proxies validated against the page's navigation generation (using a stale element after navigation raises `StaleElementError`).

| Operation | `Element` (sync) | `AsyncElement` (`asyncio`) |
| --- | --- | --- |
| Text content | `el.text` | `await el.text()` |
| Inner / outer HTML | `el.inner_html` / `el.html` | `await el.inner_html()` / `await el.html()` |
| Attributes | `el.attrs` / `el.get_attribute(name)` | `await el.attrs()` / `await el.get_attribute(name)` |
| Click | `el.click()` | `await el.click()` |
| Type into input | `el.type(text)` | `await el.type(text)` |
| Press key / shortcut | `el.press("Enter")` / `el.press("Control+A")` | `await el.press("Enter")` |
| Custom DOM event | `el.dispatch_event(type, bubbles=True, cancelable=True)` | `await el.dispatch_event(...)` |

### Supported `press(key)` behavior
- Dispatches `KeyboardEvent` (`keydown` → optional `keypress` → default action → `keyup`) with `key`, `code`, `keyCode`, `which`, and modifier flags (`ctrlKey`, `shiftKey`, `altKey`, `metaKey`).
- Supports named keys (`Enter`, `Escape`, `Tab`, `Backspace`, `Delete`, `Space`, `ArrowUp`/`Down`/`Left`/`Right`, `Home`, `End`, `PageUp`, `PageDown`, `Insert`, `F1`–`F12`), printable characters, and modifier combos (`Control+A`, `Shift+Tab`, etc.).
- Default actions (unless cancelled with `event.preventDefault()`):
  - `Enter` inside an `<input>`/`<select>` submits the enclosing `GET` or `POST` `<form>`.
  - `Enter` or `Space` on `<button>` / submit `<input>`, or `Enter` on `<a href>`, triggers a click.
  - `Enter` in `<textarea>` appends a newline; printable keys and `Backspace` update text control values and dispatch `input`.

---

## Exceptions

All library exceptions inherit from `PhantomError`:
- `NetworkError`, `RequestTimeoutError`, `ConnectionRejectedError`, `HTTPError`
- `EngineInitError`, `JSRuntimeError`, `DOMBuildError`, `InterceptorError`
- `StaleElementError`, `WaitTimeoutError`
