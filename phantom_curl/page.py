"""
phantom_curl.page
====================

Defines the Page class — the central orchestrator of the Environment
and Bridge layers.

A Page represents a single "virtual browser tab": one live JS
execution context paired with the DOM document currently loaded into
it. Unlike PhantomClient.get()/post() (which perform a raw HTTP
request and return a passive Response), Page.goto() performs a full
navigation: it fetches the target URL and parses the resulting HTML
into a live DOM tree inside the JS context — mirroring what a real
browser does when loading a page.

A single Page instance can be reused across multiple navigations
(similar to a browser tab navigating to different URLs over time);
calling goto() again replaces the previously loaded document.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
import time

from typing import Any, Callable, ClassVar, FrozenSet, Optional, TypeVar, Union
from urllib.parse import urljoin, urlsplit

from phantom_curl.bridge.interceptor import FetchInterceptor
from phantom_curl.bridge.event_loop import TimerBridge
from phantom_curl.bridge.module_server import ModuleLoader, ModuleProxyServer
from phantom_curl.engine.deno_context import DenoContext
from phantom_curl.engine.dom_builder import DOMBuilder
from phantom_curl.element import Element
from phantom_curl.models import OriginPolicy, Response, ConsoleMessage, NavigationData
from phantom_curl.exceptions import InterceptorError, JSRuntimeError, WaitTimeoutError
from phantom_curl.network.session import NetworkSession
from phantom_curl.utils.html_utils import prepare_saved_html
from phantom_curl.utils.request_builder import build_request_options

logger = logging.getLogger(__name__)

T = TypeVar("T")

class Page:
    """
    A single virtual browser tab combining a JS execution context and
    a live DOM document.

    Page ties together the Environment Layer (DenoContext + DOMBuilder)
    with the Network Layer, using a shared NetworkSession so that
    cookies set during regular HTTP requests (e.g. via PhantomClient)
    are visible to requests made from within this page, and vice versa.
    """

    _CLASSIC_SCRIPT_TYPES: ClassVar[FrozenSet[str]] = frozenset({
        "",
        "text/javascript",
        "application/javascript",
        "text/ecmascript",
        "application/ecmascript",
        "application/x-javascript",
    })
    _MAX_AUTOMATIC_NAVIGATIONS: ClassVar[int] = 10

    def __init__(self, session: NetworkSession, origin_policy: Optional[OriginPolicy] = None):
        """
        Creates a new Page backed by a fresh JS execution context.

        Args:
            network_session: The NetworkSession used to perform real
                HTTP requests for this page. This session is shared
                with (owned by) the caller (typically PhantomClient),
                so that cookies set outside the page are visible to
                requests made from within it, and vice versa.
            origin_policy: Cross-origin access rule for this page's
                JavaScript ``fetch()`` and ``XMLHttpRequest`` calls. It does
                not affect direct requests made through ``NetworkSession``.

        Note:
            A new, isolated JSContext is created for every Page
            instance rather than shared across pages. Each JS context
            holds page-specific global state (the parsed document,
            registered bridge callables, the pending microtask queue),
            which must not leak between unrelated pages/tabs.
        """
        self._session = session
        self._stealth_config = session.stealth_config
        self._origin_policy = origin_policy or OriginPolicy()
        self._context_instance: Optional[DenoContext] = None
        self._dom_builder_instance: Optional[DOMBuilder] = None
        self._fetch_interceptor: Optional[FetchInterceptor] = None
        self._module_proxy: Optional[ModuleProxyServer] = None
        self._module_loader: Optional[ModuleLoader] = None
        self._timer_bridge: Optional[TimerBridge] = None
        self._automatic_navigation_depth = 0
        self._closed = False

        self._generation = 0
        self._executed_scripts_ids: set[str] = set()

        self._session_storage: dict[str, dict[str, str]] = {}

        self._pending_navigations: list = []

        self.response: Optional[Response] = None
        self.script_errors: list[Exception] = []
        self.console_messages: list[ConsoleMessage] = []

        self.url: Optional[str] = None
        self.origin: str = ""
        self.referrer: str = ""

    @property
    def _context(self) -> DenoContext:
        """Lazily initialize and return the active ``DenoContext`` for this page."""
        if self._closed:
            raise JSRuntimeError("Cannot use a closed Page")
        if self._context_instance is None:
            self._reset_runtime()
        assert self._context_instance is not None
        return self._context_instance

    @property
    def _dom_builder(self) -> DOMBuilder:
        """Lazily initialize and return the ``DOMBuilder`` bound to this page's context."""
        if self._closed:
            raise JSRuntimeError("Cannot use a closed Page")
        if self._dom_builder_instance is None:
            self._reset_runtime()
        assert self._dom_builder_instance is not None
        return self._dom_builder_instance

    def _close_runtime(self) -> None:
        """Terminate the Deno subprocess and local module proxy, clearing bridge references."""
        if self._context_instance is not None:
            self._context_instance.close()
            self._context_instance = None
        self._dom_builder_instance = None
        self._fetch_interceptor = None
        self._module_loader = None
        if self._module_proxy is not None:
            self._module_proxy.close()
            self._module_proxy = None
        self._timer_bridge = None

    def close(self) -> None:
        """Close the underlying Deno runtime and mark this page as closed."""
        self._closed = True
        self._close_runtime()

    def __enter__(self) -> Page:
        """Enter the context manager and return this page."""
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        """Close the page runtime when exiting the context manager."""
        self.close()

    def __del__(self) -> None:
        """Best-effort cleanup of the Deno subprocess on garbage collection."""
        try:
            self.close()
        except Exception:
            pass

    @property
    def html(self) -> str:
        """Return the current serialized HTML document (including DOCTYPE when present)."""
        return self._dom_builder.serialize()

    @property
    def title(self) -> str:
        """Return the document ``<title>`` text, or an empty string if absent."""
        title = self.query_selector("title")
        return title.text if title else ""

    @property
    def text(self) -> str:
        """Return the visible text content of ``<body>``, or an empty string if absent."""
        body = self.query_selector("body")
        return body.text if body else ""

    @property
    def body(self) -> Optional[Element]:
        """Return the ``<body>`` element proxy, or ``None`` if absent."""
        return self.query_selector("body")

    @property
    def head(self) -> Optional[Element]:
        """Return the ``<head>`` element proxy, or ``None`` if absent."""
        return self.query_selector("head")

    @property
    def status_code(self) -> Optional[int]:
        """Return the HTTP status code of the last navigation, or ``None`` before loading."""
        return self.response.status_code if self.response is not None else None

    @property
    def ok(self) -> Optional[bool]:
        """Return whether the last navigation succeeded (2xx), or ``None`` before loading."""
        return self.response.ok if self.response is not None else None

    @property
    def is_loaded(self) -> bool:
        """Whether this page has completed at least one navigation."""
        return self.response is not None
        
    def _reset_runtime(self) -> None:
        """Switch to a fresh V8 isolate, reusing the live Deno supervisor when possible."""
        if self._closed:
            raise JSRuntimeError("Cannot use a closed Page")

        has_http_url = self.url is not None and self.url.startswith(("http://", "https://"))
        can_reuse = (
            self._context_instance is not None
            and self._context_instance.is_alive
            and (not has_http_url or self._module_proxy is not None)
        )

        context: Optional[DenoContext] = None
        if can_reuse:
            assert self._context_instance is not None
            try:
                if has_http_url:
                    assert self.url is not None and self._module_proxy is not None
                    self._module_proxy.configure(self.url, self._origin_policy)
                self._context_instance.reset()
                context = self._context_instance
                self._fetch_interceptor = None
                self._module_loader = None
                self._timer_bridge = None
            except JSRuntimeError:
                context = None

        if context is None:
            self._close_runtime()
            if has_http_url:
                assert self.url is not None
                self._module_proxy = ModuleProxyServer(self._session, self.url, self._origin_policy)
            import_host = self._module_proxy.host if self._module_proxy is not None else None
            context = DenoContext(import_host=import_host, warm_standby=True)
            self._context_instance = context

        self._dom_builder_instance = DOMBuilder(
            context,
            navigator_languages=self._stealth_config.languages,
        )
        self._executed_scripts_ids = set()
        self._pending_navigations = []

    def _install_fetch_bridge(self) -> None:
        """Expose the supported asynchronous fetch subset to page scripts."""
        if self.url is None:
            return

        self._fetch_interceptor = FetchInterceptor(
            self._session,
            self.url,
            self._origin_policy,
        )

    def _install_xhr_bridge(self) -> None:
        """Expose the supported asynchronous XMLHttpRequest subset to page scripts."""
        if self._fetch_interceptor is None:
            return

        self._context.call("network.installXhr")

    def _install_navigation_bridge(self) -> None:
        """Install location navigation interception for page scripts."""
        self._context.call("navigation.install")

    def _install_history_bridge(self) -> None:
        """Install the JSON-state subset of the History API for SPA routing."""
        self._context.call("history.install")

    def _initialize_form_control_defaults(self) -> None:
        """Synchronize parsed checked attributes with Linkedom control properties."""
        self._context.call("forms.initDefaults")

    def _install_document_lifecycle(self) -> None:
        """Install page-load events and the matching document.readyState values."""
        self._context.call("lifecycle.install")

    def _finish_document_loading(self) -> None:
        """Dispatch the supported document lifecycle events after page scripts."""
        if self._context_instance is None or not self._context_instance.is_alive:
            return
        self._context.call("lifecycle.fireDomContentLoaded")
        self._drain_runtime()
        self._execute_pending_scripts()
        if self._context_instance is None or not self._context_instance.is_alive:
            return
        self._context.call("lifecycle.fireWindowLoad")
        self._drain_runtime()
        self._execute_pending_scripts()

    def _install_cookie_bridge(self) -> str:
        """Expose the page-visible portion of the session cookie jar to JavaScript."""
        if self.url is None:
            return ""

        cookie_string = self._session.cookies.document_cookie_string(self.url)
        return cookie_string

    def _install_local_storage_bridge(self) -> list:
        """Install the page localStorage facade from the session's origin state."""
        local_storage = self._session.local_storage_for(self.origin)
        local_storage_entries = [
            [name, value]
            for name, value in local_storage.items()
        ]

        return local_storage_entries

    def _install_session_storage_bridge(self) -> list:
        """Install the page sessionStorage facade from the..."""
        session_storage = self._session_storage.setdefault(self.origin, {})
        session_storage_entries = [
            [name, value]
            for name, value in session_storage.items()
        ]

        return session_storage_entries

    def _install_timer_bridge(self) -> None:
        """Install the page-local timer APIs before page scripts run."""
        self._timer_bridge = TimerBridge(self._context, install=False)

    def _apply_cookie_writes(self, writes: list[Any]) -> None:
        """Apply queued ``document.cookie`` writes to the shared cookie jar and refresh JS state."""
        if self.url is None:
            return
        for cookie_string in writes:
            if not isinstance(cookie_string, str):
                raise InterceptorError("cookie bridge received invalid cookie data")
            try:
                self._session.cookies.set_document_cookie(cookie_string, self.url)
            except ValueError as error:
                # Per RFC 6265, browsers silently ignore document.cookie writes
                # whose domain/path/format does not match the current host.
                logger.debug("Ignored rejected document.cookie write on %s: %s", self.url, error)

        cookie_string = self._session.cookies.document_cookie_string(self.url)
        self._context.call("cookies.replace", cookie_string)

    def _process_js_logs(self, console_logs: list[Any]) -> None:
        for log in console_logs:
            self.console_messages.append(ConsoleMessage(log["level"], log["text"]))

    def _process_fetches(self, pending) -> bool:
        """Send queued fetch requests and report whether the queue contained work."""
        if self._fetch_interceptor is None or not pending:
            return False

        for request in pending:
            if not isinstance(request, dict) or not isinstance(request.get("id"), int):
                raise InterceptorError("fetch bridge received invalid queued request data")

            result = self._fetch_interceptor.handle(request)
            self._sync_document_cookie()
            self._context.call("network.completeFetch", request["id"], result)
        return True

    def _process_xhrs(self, pending: list) -> bool:
        """Send queued XMLHttpRequests and report whether the queue contained work."""
        if self._fetch_interceptor is None or not pending:
            return False
 
        for request in pending:
            if not isinstance(request, dict) or not isinstance(request.get("id"), int):
                raise InterceptorError("XMLHttpRequest bridge received invalid queued request data")

            result = self._fetch_interceptor.handle(request)
            self._sync_document_cookie()
            self._context.call("network.completeXhr", request["id"], result)
        return True

    def _apply_local_storage_operations(self, operations: list) -> None:
        """Persist localStorage mutations queued by the current JS context."""
        for operation in operations:
            if not isinstance(operation, dict):
                raise InterceptorError("localStorage bridge received invalid operation data")

            operation_type = operation.get("type")
            key = operation.get("key")

            if operation_type == "set" and isinstance(key, str):
                value = operation.get("value")
                if not isinstance(value, str):
                    raise InterceptorError("localStorage set operation requires a string value")
                self._session.set_local_storage_item(self.origin, key, value)
            elif operation_type == "remove" and isinstance(key, str):
                self._session.remove_local_storage_item(self.origin, key)
            elif operation_type == "clear":
                self._session.clear_local_storage(self.origin)
            else:
                raise InterceptorError("localStorage bridge received invalid operation data")

    def _apply_session_storage_operations(self, operations: list) -> None:
        """Persist sessionStorage mutations queued by the current JS context"""
        session_storage = self._session_storage.setdefault(self.origin, {})

        for operation in operations:
            if not isinstance(operation, dict):
                raise InterceptorError("sessionStorage bridge received invalid operation data")

            operation_type = operation.get("type")
            key = operation.get("key")

            if operation_type == "set" and isinstance(key, str):
                value = operation.get("value")
                if not isinstance(value, str):
                    raise InterceptorError("sessionStorage set operation requires a string value")
                session_storage[key] = value
            elif operation_type == "remove" and isinstance(key, str):
                session_storage.pop(key, None)
            elif operation_type == "clear":
                session_storage.clear()
            else:
                raise InterceptorError("sessionStorage bridge received invalid operation data")

    def _sync_document_cookie(self) -> None:
        """Push the current origin's ``document.cookie`` string from Python into the JS runtime."""
        if self.url is None:
            return
        
        cookie_string = self._session.cookies.document_cookie_string(self.url)
        self._context.call("cookies.replace", cookie_string)

    def _take_pending_navigations(self) -> Optional[NavigationData]:
        """Consume queued JS navigations and return the last valid HTTP(S) target URL, if any."""
        if self.url is None or self._context_instance is None:
            return None

        pending_navigations = self._pending_navigations
        self._pending_navigations = []

        if not pending_navigations:
            return None

        entry = pending_navigations[-1]
        if not isinstance(entry, dict):
            return None

        requested_url = entry.get("url")
        method = entry.get("method", "GET")
        if not isinstance(requested_url, str) or not requested_url:
            return None
        if method not in ("GET", "POST"):
            return None

        final_url = urljoin(self.url, requested_url)

        if urlsplit(final_url).scheme in ("http", "https"):
            return NavigationData(
                url=final_url,
                method=method,
                body=entry.get("body"),
                content_type=entry.get("contentType"),
            )

        return None

    def _follow_queued_navigation(self) -> Optional[Response]:
        """Follow one queued JS navigation after the current JS work is stable."""
        navigation_data = self._take_pending_navigations()
        if navigation_data is None:
            return None

        if self._automatic_navigation_depth >= self._MAX_AUTOMATIC_NAVIGATIONS:
            error = InterceptorError(
                f"Stopped after {self._MAX_AUTOMATIC_NAVIGATIONS} automatic navigations"
            )
            logger.warning("%s on %s", error, self.url)
            self.script_errors.append(error)
            return None

        self._automatic_navigation_depth += 1
        try:    
            return self._navigate(navigation_data)
        finally:
            self._automatic_navigation_depth -= 1

    def _drain_runtime(self, timeout: float = 0.0) -> list[dict[str, str]]:
        """Run microtasks, queued fetches and timers due within ``timeout`` seconds."""
        if self._context_instance is None or not self._context_instance.is_alive:
            return []
        deadline = time.monotonic() + timeout
        while True:
            if self._context_instance is None or not self._context_instance.is_alive:
                return []
            state = self._context.call("page.pollState")
            if state["localStorageOps"]:
                self._apply_local_storage_operations(state["localStorageOps"])
            if state["sessionStorageOps"]:
                self._apply_session_storage_operations(state["sessionStorageOps"])
            if state["navigations"]:
                self._pending_navigations.extend(state["navigations"])
            if state["cookieWrites"]:
                self._apply_cookie_writes(state["cookieWrites"])
            if state["consoleMessages"]:
                self._process_js_logs(state["consoleMessages"])

            processed_network = self._process_fetches(state["fetches"])
            processed_network = self._process_xhrs(state["xhrs"]) or processed_network
            if processed_network:
                continue 

            if state["dueTimers"]:
                for timer_id in state["dueTimers"]:
                    try:
                        self._context.call("timers.run", int(timer_id))
                    except JSRuntimeError as error:
                        if not self._context.is_alive:
                            raise
                        logger.warning("Timer callback failed on %s: %s", self.url, error)
                        self.script_errors.append(error)
                continue

            delay = state["nextTimerDelay"]

            if delay is None or time.monotonic() + float(delay) / 1000 > deadline:
                return state["scripts"] if state["hasDocument"] else []
            time.sleep(float(delay) / 1000)

    def _install_module_loader(self) -> None:
        """Create the page-local module loader before page scripts execute."""
        if self.url is not None and self._module_proxy is not None:
            self._module_loader = ModuleLoader(
                self._context,
                self._module_proxy,
                self.url,
                self._origin_policy,
            )

    def _execute_pending_scripts(self, prefetched_scripts: Optional[list[dict[str, str]]] = None) -> None:
        """Discover and run any unexecuted inline, external, or module scripts in document order."""
        scripts = prefetched_scripts
        while True:
            if self._context_instance is None or not self._context_instance.is_alive:
                return
            if scripts is None:
                if self._dom_builder_instance is None or not self._dom_builder_instance.has_document():
                    return
                scripts = self._dom_builder.get_scripts()

            new_scripts = [
                script for script in scripts
                if script["node_id"] not in self._executed_scripts_ids
            ]
            scripts = None

            if not new_scripts:
                break

            immediate_scripts = [
                script for script in new_scripts
                if not (script.get("defer") and script["script_type"] == "external" and script["code_type"] != "module")
            ]
            deferred_scripts = [
                script for script in new_scripts
                if script.get("defer") and script["script_type"] == "external" and script["code_type"] != "module"
            ]

            for script in (*immediate_scripts, *deferred_scripts):
                self._executed_scripts_ids.add(script["node_id"])
                if script["code_type"] == "importmap":
                    if script["script_type"] == "inline" and self._module_proxy is not None:
                        self._module_proxy.register_import_map(script["content"])
                    continue
                if script["code_type"] != "module" and script["code_type"] not in self._CLASSIC_SCRIPT_TYPES:
                    continue

                if self._context_instance is None or not self._context_instance.is_alive:
                    break
                self._execute_script(script, self.url)

    def _execute_module_script(self, entry: dict[str, str]) -> None:
        """Execute one inline or external module script through the page loader."""
        if self._module_loader is None:
            raise InterceptorError("Module loader is unavailable before a page navigation")

        if entry["script_type"] == "inline":
            self._module_loader.execute_inline(entry["content"], entry["node_id"])
        else:
            self._module_loader.execute_external(entry["src"])
        self._drain_runtime()

    def _execute_script(self, entry, url):
        """Execute a single classic or module script entry and record errors in ``script_errors``."""
        is_classic_script = entry["code_type"] != "module"

        self._context.call("dom.setCurrentScript", entry["node_id"], is_classic_script)
        try:
            if entry["code_type"] == "module":
                try:
                    self._execute_module_script(entry)
                    if entry["script_type"] == "external":
                        self._context.call("element.dispatchEvent", entry["node_id"], "load", False, False)
                        self._drain_runtime()
                except Exception as e:
                    logger.warning("Module script execution failed on %s: %s", url, e)
                    self.script_errors.append(e)
                    if entry["script_type"] == "external" and self._context.is_alive:
                        self._context.call("element.dispatchEvent", entry["node_id"], "error", False, False)
                        self._drain_runtime()

            elif entry["script_type"] == "inline":
                try:
                    self._context.eval(entry["content"])
                    self._drain_runtime()
                except JSRuntimeError as e:
                    logger.warning("Inline script execution failed on %s: %s", url, e)
                    self.script_errors.append(e)

            elif entry["script_type"] == "external":
                script_url = urljoin(self.url or url, entry["src"])
                try:
                    script_options = build_request_options(
                        method="GET",
                        url=script_url,
                        headers={"Referer": self.url or url},
                    )
                    script_response = self._session.request(script_options)
                    self._context.eval(script_response.text)
                    self._context.call("element.dispatchEvent", entry["node_id"], "load", False, False)
                    self._drain_runtime()
                except JSRuntimeError as error:
                    script_error = JSRuntimeError(
                        f"External script execution failed for {script_url!r}: {error}",
                        js_stack=error.js_stack,
                        source=error.source,
                    )
                    logger.warning(
                        "External script fetch/execution failed on %s (from %s): %s",
                        script_url, url, script_error,
                    )
                    self.script_errors.append(script_error)
                    if self._context.is_alive:
                        self._context.call("element.dispatchEvent", entry["node_id"], "load", False, False)
                        self._drain_runtime()
                except Exception as e:
                    logger.warning(
                        "External script fetch/execution failed on %s (from %s): %s",
                        script_url, url, e,
                    )
                    self.script_errors.append(e)
                    if self._context.is_alive:
                        self._context.call("element.dispatchEvent", entry["node_id"], "error", False, False)
                        self._drain_runtime()
        finally:
            if self._context_instance is not None and self._context_instance.is_alive:
                self._context_instance.call("dom.setCurrentScript", None, False)

    def _navigate(self, navigation_data: NavigationData) -> Response:
        """Perform a GET or POST document navigation and initialize the resulting DOM."""
        if self._closed:
            raise JSRuntimeError("Cannot use a closed Page")

        previous_url = self.url
        headers: dict[str, str] = {}
        if navigation_data.content_type is not None:
            headers["Content-Type"] = navigation_data.content_type
        if previous_url:
            headers["Referer"] = previous_url

        request_options = build_request_options(
            method=navigation_data.method,
            url=navigation_data.url,
            headers=headers or None,
            data=navigation_data.body,
        )
        response = self._session.request(request_options)

        self.url = response.url
        self.referrer = previous_url or ""

        self._reset_runtime()
        self._dom_builder.parse_html(response.text, url=self.url, referrer=self.referrer)
        self.origin = self._dom_builder.origin

        local_storage_entries = self._install_local_storage_bridge()
        session_storage_entries = self._install_session_storage_bridge()
        cookie_string = self._install_cookie_bridge()

        self._context.call(
            "page.init", 
            {
                "cookieString": cookie_string,
                "localStorageEntries": local_storage_entries,
                "sessionStorageEntries": session_storage_entries,
            },
        )

        self._install_timer_bridge()
        self._install_module_loader()
        self._install_fetch_bridge()

        self._generation += 1

        self.script_errors = []
        self.console_messages = []

        self._execute_pending_scripts()
        self._finish_document_loading()

        self.response = response
        followed_response = self._follow_queued_navigation()
        return response if followed_response is None else followed_response

    def goto(self, url: str) -> Response:
        """
        Navigates this page to the given URL.

        Performs a real HTTP GET request for `url`, then parses the
        resulting HTML body into a live DOM document inside this
        page's JS context, replacing any document previously loaded
        via a prior goto() call.

        Args:
            url: The URL to navigate to.

        Returns:
            The raw Response object for the navigation request, in
            case the caller needs access to the status code, headers,
            or cookies set during navigation.

        Raises:
            NetworkError: If the underlying HTTP request fails (see
                NetworkSession.request).
            DOMBuildError: If the response body could not be parsed
                as HTML.

        Note:
            Inline <script> tags found in the loaded document are
            executed in document order after the DOM is built. If an
            inline script raises an error during execution, the error is
            logged and recorded in `self.script_errors`, but execution
            continues with the remaining scripts (mirroring how a real
            browser does not halt page load on a single script error).
            External <script src="..."> tags are fetched and executed.
        """
        return self._navigate(NavigationData(url=url, method="GET"))

    def content(self) -> str:
        """Return the current serialized HTML document (alias for ``Page.html``)."""
        return self.html

    def save_html(
        self,
        path: Union[str, os.PathLike[str]],
        *,
        inject_base: bool = True,
        encoding: str = "utf-8",
    ) -> Path:
        """Save the current serialized HTML document to ``path``.

        When ``inject_base`` is ``True`` (the default) and the page has a URL
        without an existing ``<base>`` tag, a ``<base href="...">`` element is
        inserted into ``<head>`` in the saved copy only (the live DOM is not
        mutated) so relative CSS, image, and font URLs resolve properly when
        opening the saved file in a browser.
        """
        markup = prepare_saved_html(self.html, self.url, inject_base=inject_base)
        target = Path(path)
        target.write_text(markup, encoding=encoding)
        return target

    def query_selector(self, selector: str) -> Optional[Element]:
        """
        Finds the first element matching `selector` in the loaded document.

        Args:
            selector: CSS selector string (e.g. 'h1', '#title', '.btn').

        Returns:
            An Element proxy object, or None if no match is found.
        """
        handle_id = self._dom_builder.query_selector(selector)
        if handle_id is None:
            return None
        return Element(
            page=self,
            context=self._context,
            handle_id=handle_id,
            generation=self._generation,
            selector=selector,
            created_url=self.url,
        )

    def query_selector_all(self, selector: str) -> list[Element]:
        """
        Finds all elements matching `selector` in the loaded document.

        Args:
            selector: CSS selector string (e.g. 'a', 'p.intro').

        Returns:
            A list of Element proxy objects (empty if no matches found).
        """
        handle_ids = self._dom_builder.query_selector_all(selector)
        return [
            Element(
                page=self,
                context=self._context,
                handle_id=handle_id,
                generation=self._generation,
                selector=selector,
                created_url=self.url,
            )
            for handle_id in handle_ids
        ]

    def evaluate(self, js_code: str) -> Any:
        """Evaluate JavaScript in the current page context."""
        result = self._context.eval(js_code)
        self._drain_runtime()
        self._execute_pending_scripts()
        self._follow_queued_navigation()
        return result

    def run_event_loop(self, timeout: float = 0.0) -> None:
        """Run timers and pending browser tasks for at most ``timeout`` seconds."""
        if timeout < 0:
            raise ValueError("timeout must be non-negative")
        if self._context_instance is None:
            return
        self._drain_runtime(timeout)
        self._execute_pending_scripts()
        self._follow_queued_navigation()

    def _wait_until(
        self,
        predicate: Callable[[], Optional[T]],
        timeout: float,
        timeout_message: str,
    ) -> T:
        """Advance the page event loop timer-by-timer until ``predicate`` returns a truthy value."""
        if timeout < 0:
            raise ValueError("timeout must be non-negative")
        if self._closed:
            raise JSRuntimeError("Cannot use a closed Page")
        if self._context_instance is None:
            raise WaitTimeoutError(timeout_message, timeout=timeout)

        deadline = time.monotonic() + timeout
        while True:
            result = predicate()
            if result:
                return result

            scripts = self._drain_runtime(0.0)
            self._execute_pending_scripts(prefetched_scripts=scripts)
            self._follow_queued_navigation()

            result = predicate()
            if result:
                return result

            if self._timer_bridge is None:
                raise WaitTimeoutError(timeout_message, timeout=timeout)

            delay_ms = self._timer_bridge.milliseconds_until_next_timer()
            if delay_ms is None:
                raise WaitTimeoutError(timeout_message, timeout=timeout)

            if time.monotonic() + delay_ms / 1000.0 > deadline:
                raise WaitTimeoutError(timeout_message, timeout=timeout)

            if delay_ms > 0:
                time.sleep(delay_ms / 1000.0)

    def wait_for_selector(self, selector: str, timeout: float = 5.0) -> Element:
        """Wait up to ``timeout`` seconds for an element matching ``selector`` to appear."""
        return self._wait_until(
            lambda: self.query_selector(selector),
            timeout=timeout,
            timeout_message=f"Timed out after {timeout}s waiting for selector {selector!r}",
        )

    def wait_for_function(self, js_expression: str, timeout: float = 5.0) -> Any:
        """Wait up to ``timeout`` seconds for ``js_expression`` to evaluate to a truthy value."""
        return self._wait_until(
            lambda: self._context.eval(js_expression),
            timeout=timeout,
            timeout_message=f"Timed out after {timeout}s waiting for js expression: {js_expression[:500]!r}...",
        )

    def eval(self, js_code: str) -> Any:
        """Alias for :meth:`evaluate`, retained for a concise interactive API."""
        return self.evaluate(js_code)
