# API Reference

All public symbols are exported directly from `phantom_curl`:

```python
from phantom_curl import (
    # Clients, pages, elements
    PhantomClient,
    AsyncPhantomClient,
    Page,
    AsyncPage,
    Element,
    AsyncElement,
    # Models
    StealthConfig,
    RetryConfig,
    OriginPolicy,
    ProxyConfig,
    RequestOptions,
    Response,
    Cookie,
    StorageState,
    ConsoleMessage,
    # Exceptions
    PhantomError,
    ConnectionRejectedError,
    RequestTimeoutError,
    HTTPError,
    DOMBuildError,
    JSRuntimeError,
    StaleElementError,
    WaitTimeoutError,
)
```

---

## Configuration Models

All configuration and response models are frozen dataclasses (`@dataclass(frozen=True, slots=True)`). Use `dataclasses.replace()` to derive variants safely.

### `StealthConfig`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `impersonate` | `str` | `"chrome"` | `curl_cffi` TLS/HTTP2 impersonation profile (e.g. `"chrome"`, `"safari"`). |
| `spoof_canvas` | `bool` | `True` | Reserved configuration flag for canvas spoofing. |
| `spoof_webgl` | `bool` | `True` | Reserved configuration flag for WebGL spoofing. |
| `spoof_navigator` | `bool` | `True` | Enables browser-like `navigator` properties inside the JS runtime. |
| `languages` | `tuple[str, ...]` | `("en-US", "en")` | Valid BCP-47 language tags exposed via `navigator.languages`. |
| `timezone` | `Optional[str]` | `None` | Optional timezone identifier. |
| `extra_headers` | `Mapping[str, str]` | `{}` | Default headers appended to every request (frozen as `MappingProxyType`). |

### `RetryConfig`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `max_attempts` | `int` | `1` | Total attempts (`>= 1`; `1` disables retries). |
| `backoff_factor` | `float` | `0.25` | Exponential delay base: `backoff_factor * 2^(retry - 1)`. |
| `retry_status_codes` | `FrozenSet[int]` | `{408, 429, 500, 502, 503, 504}` | HTTP status codes eligible for retry. |
| `allowed_methods` | `FrozenSet[str]` | `{"GET", "HEAD", "OPTIONS", "PUT", "DELETE"}` | HTTP methods eligible for status retries (`POST` is excluded by default). |

### `OriginPolicy`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `allowed_origins` | `FrozenSet[str]` | `frozenset()` | Explicit allowlist of `scheme://host[:port]` origins (cannot be combined with `allow_all_origins=True`). |
| `allow_all_origins` | `bool` | `False` | When `True`, permits page JS to contact any HTTP(S) origin. |

### `ProxyConfig`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `host` | `str` | *(required)* | Proxy hostname or IP address. |
| `port` | `int` | *(required)* | Proxy port (`1..65535`). |
| `username` | `Optional[str]` | `None` | Optional proxy username. |
| `password` | `Optional[str]` | `None` | Optional proxy password (requires `username`). |
| `scheme` | `str` | `"http"` | One of `"http"`, `"https"`, `"socks4"`, `"socks5"`, `"socks5h"`. |

Property: `proxy.url -> str` returns the formatted URL (with URL-encoded credentials).

### `Response`

| Member | Type | Description |
| --- | --- | --- |
| `url` | `str` | Final URL after any redirects. |
| `status_code` | `int` | HTTP status code. |
| `ok` | `bool` | `True` when `200 <= status_code < 300`. |
| `headers` | `Mapping[str, str]` | Case-insensitive read-only header mapping. |
| `cookies` | `tuple[Cookie, ...]` | Cookies returned by this response. |
| `text` | `str` | Decoded response body. |
| `content` | `bytes` | Raw response bytes. |
| `elapsed` | `float` | Elapsed request duration in seconds. |
| `json()` | `Any` | Parses `text` as JSON. |
| `raise_for_status()` | `None` | Raises `HTTPError` when `status_code >= 400`. |

### `Cookie`, `StorageState`, `ConsoleMessage`

- **`Cookie`:** `name`, `value`, `domain`, `path`, `expires`, `secure`, `http_only`, `same_site`.
- **`StorageState`:** `cookies: tuple[Cookie, ...]`, `origins: tuple[OriginStorage, ...]`. Serialization: `state.to_dict()`, `state.to_json()`, `StorageState.from_dict(data)`, `StorageState.from_json(raw)`.
- **`ConsoleMessage`:** `log_level: str` (`"log"`, `"info"`, `"warn"`, `"error"`, `"debug"`), `text: str`.

---

## `PhantomClient` & `AsyncPhantomClient`

### Constructor

```python
PhantomClient(
    stealth_config: Optional[StealthConfig] = None,
    retry_config: Optional[RetryConfig] = None,
    origin_policy: Optional[OriginPolicy] = None,
)

AsyncPhantomClient(
    stealth_config: Optional[StealthConfig] = None,
    retry_config: Optional[RetryConfig] = None,
    origin_policy: Optional[OriginPolicy] = None,
)
```

### HTTP Methods

All request methods accept `headers`, `cookies`, `timeout=30.0`, `allow_redirects`, `verify=True`, `proxy=None`, `proxies=None`, `max_attempts=None`, and `retry_config=None`.

| Method | Extra parameters | Default `allow_redirects` |
| --- | --- | --- |
| `get(url, ...)` / `head` / `options` | `params=None` | `True` |
| `post(url, ...)` / `put` / `patch` | `data=None, json=None` | `False` |
| `delete(url, ...)` | — | `False` |
| `AsyncPhantomClient.request(method, url, *, ...)` | `params=None, data=None, json=None` | `True` |

### Session & Page Management

| Member | `PhantomClient` | `AsyncPhantomClient` |
| --- | --- | --- |
| Context manager | `with client:` | `async with client:` |
| Close | `client.close()` | `await client.close()` |
| Create page | `client.new_page(url=None) -> Page` | `client.new_page() -> AsyncPage` |
| Live cookies | `client.cookies` (`SessionCookies`) | `client.cookies` (`SessionCookies`) |
| Export state | `client.export_storage_state() -> StorageState` | `client.export_storage_state() -> StorageState` |
| Import state | `client.import_storage_state(state, *, clear_existing=True)` | `client.import_storage_state(state, *, clear_existing=True)` |

---

## `Page` & `AsyncPage`

### Navigation, DOM, Waiting & Snapshots

| Operation | `Page` (sync) | `AsyncPage` (`asyncio`) |
| --- | --- | --- |
| Navigate | `page.goto(url) -> Response` | `await page.goto(url) -> Response` |
| Serialized HTML | `page.html` / `page.content() -> str` | `await page.html()` / `await page.content() -> str` |
| Document title | `page.title -> str` | `await page.title() -> str` |
| Body text | `page.text -> str` | `await page.text() -> str` |
| `<body>` / `<head>` | `page.body` / `page.head` | `await page.body()` / `await page.head()` |
| Query one | `page.query_selector(selector) -> Optional[Element]` | `await page.query_selector(selector) -> Optional[AsyncElement]` |
| Query all | `page.query_selector_all(selector) -> list[Element]` | `await page.query_selector_all(selector) -> list[AsyncElement]` |
| Evaluate JS | `page.evaluate(js)` / `page.eval(js)` | `await page.evaluate(js)` / `await page.eval(js)` |
| Wait for selector | `page.wait_for_selector(selector, timeout=5.0) -> Element` | `await page.wait_for_selector(selector, timeout=5.0) -> AsyncElement` |
| Wait for JS truthy | `page.wait_for_function(expr, timeout=5.0) -> Any` | `await page.wait_for_function(expr, timeout=5.0) -> Any` |
| Drain timers | `page.run_event_loop(timeout=0.0)` | `await page.run_event_loop(timeout=0.0)` |
| Save HTML snapshot | `page.save_html(path, *, inject_base=True, encoding="utf-8") -> Path` | `await page.save_html(path, *, inject_base=True, encoding="utf-8") -> Path` |
| Close runtime | `page.close()` / `with page:` | `await page.close()` / `async with page:` |

### Synchronous Metadata (Same on `Page` & `AsyncPage`)

- `page.url: Optional[str]` — final URL of the loaded document.
- `page.origin: str` — normalized document origin (`"https://host[:port]"` or `"null"`).
- `page.referrer: str` — previous page URL sent as `Referer`.
- `page.response: Optional[Response]` — raw HTTP `Response` of the last navigation.
- `page.status_code: Optional[int]`, `page.ok: Optional[bool]`, `page.is_loaded: bool`.
- `page.script_errors: list[Exception]` — errors recorded from page scripts and timers.
- `page.console_messages: list[ConsoleMessage]` — `console.*` entries captured since the last navigation.

---

## `Element` & `AsyncElement`

| Operation | `Element` (sync) | `AsyncElement` (`asyncio`) |
| --- | --- | --- |
| Text (`textContent`) | `el.text -> str` | `await el.text() -> str` |
| Inner HTML | `el.inner_html -> str` | `await el.inner_html() -> str` |
| Outer HTML | `el.html -> str` | `await el.html() -> str` |
| All attributes | `el.attrs -> dict[str, str]` | `await el.attrs() -> dict[str, str]` |
| Single attribute | `el.get_attribute(name) -> Optional[str]` | `await el.get_attribute(name) -> Optional[str]` |
| Click | `el.click()` | `await el.click()` |
| Type text | `el.type(text)` | `await el.type(text)` |
| Press key / shortcut | `el.press(key)` | `await el.press(key)` |
| Dispatch custom event | `el.dispatch_event(event_type, *, bubbles=True, cancelable=True) -> bool` | `await el.dispatch_event(event_type, *, bubbles=True, cancelable=True) -> bool` |
| Metadata (sync) | `el.selector`, `el.created_url` | `el.selector`, `el.created_url` |

---

## Exception Hierarchy

```text
PhantomError
├── NetworkError
│   ├── RequestTimeoutError
│   ├── ConnectionRejectedError
│   └── HTTPError              (.status_code, .url)
├── EngineInitError
├── JSRuntimeError             (.js_stack, .source)
├── DOMBuildError              (.html_snippet)
├── InterceptorError
├── StaleElementError          (.selector, .created_url, .current_url, .created_generation, .current_generation)
└── WaitTimeoutError           (.timeout)
```
