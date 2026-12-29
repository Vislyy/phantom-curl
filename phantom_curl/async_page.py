"""
phantom_curl.async_page
=======================

Defines ``AsyncPage`` — the asynchronous virtual browser tab combining
``AsyncDenoContext``, ``AsyncDOMBuilder``, ``AsyncFetchInterceptor``, and
``AsyncModuleProxyServer`` on top of a shared ``AsyncNetworkSession``.
"""

from __future__ import annotations

import asyncio
import logging
import os
from pathlib import Path
import time
from typing import Any, Awaitable, Callable, ClassVar, FrozenSet, Optional, TypeVar, Union
from urllib.parse import urljoin, urlsplit

from phantom_curl.async_element import AsyncElement
from phantom_curl.bridge.interceptor import AsyncFetchInterceptor
from phantom_curl.bridge.module_server import AsyncModuleLoader, AsyncModuleProxyServer
from phantom_curl.engine.async_deno_context import AsyncDenoContext
from phantom_curl.engine.dom_builder import AsyncDOMBuilder
from phantom_curl.exceptions import InterceptorError, JSRuntimeError, WaitTimeoutError
from phantom_curl.models import ConsoleMessage, NavigationData, OriginPolicy, Response
from phantom_curl.network.async_session import AsyncNetworkSession
from phantom_curl.utils.html_utils import prepare_saved_html
from phantom_curl.utils.request_builder import build_request_options

logger = logging.getLogger(__name__)

T = TypeVar("T")


class AsyncPage:
    """Asynchronous virtual browser tab combining an ``AsyncDenoContext`` and live DOM.

    Mirrors :class:`phantom_curl.page.Page` for ``asyncio`` applications so
    multiple tabs can load, execute JavaScript, issue ``fetch()``/XHR calls,
    and await timers concurrently on a single event loop.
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

    def __init__(
        self,
        session: AsyncNetworkSession,
        origin_policy: Optional[OriginPolicy] = None,
    ) -> None:
        """Create a new ``AsyncPage`` backed by a shared ``AsyncNetworkSession``."""
        self._session = session
        self._stealth_config = session.stealth_config
        self._origin_policy = origin_policy or OriginPolicy()
        self._context_instance: Optional[AsyncDenoContext] = None
        self._dom_builder_instance: Optional[AsyncDOMBuilder] = None
        self._fetch_interceptor: Optional[AsyncFetchInterceptor] = None
        self._module_proxy: Optional[AsyncModuleProxyServer] = None
        self._module_loader: Optional[AsyncModuleLoader] = None
        self._automatic_navigation_depth = 0
        self._closed = False

        self._generation = 0
        self._executed_scripts_ids: set[str] = set()
        self._session_storage: dict[str, dict[str, str]] = {}
        self._pending_navigations: list[Any] = []

        self.response: Optional[Response] = None
        self.script_errors: list[Exception] = []
        self.console_messages: list[ConsoleMessage] = []

        self.url: Optional[str] = None
        self.origin: str = ""
        self.referrer: str = ""

    async def _get_context(self) -> AsyncDenoContext:
        """Lazily initialize and return the active ``AsyncDenoContext`` for this page."""
        if self._closed:
            raise JSRuntimeError("Cannot use a closed AsyncPage")
        if self._context_instance is None:
            await self._reset_runtime()
        assert self._context_instance is not None
        return self._context_instance

    async def _get_dom_builder(self) -> AsyncDOMBuilder:
        """Lazily initialize and return the ``AsyncDOMBuilder`` bound to this page."""
        if self._closed:
            raise JSRuntimeError("Cannot use a closed AsyncPage")
        if self._dom_builder_instance is None:
            await self._reset_runtime()
        assert self._dom_builder_instance is not None
        return self._dom_builder_instance

    async def _close_runtime(self) -> None:
        """Terminate the Deno subprocess and local asyncio module proxy."""
        if self._context_instance is not None:
            await self._context_instance.close()
            self._context_instance = None
        self._dom_builder_instance = None
        self._fetch_interceptor = None
        self._module_loader = None
        if self._module_proxy is not None:
            await self._module_proxy.close()
            self._module_proxy = None

    async def close(self) -> None:
        """Close the underlying Deno runtime and mark this page as closed."""
        self._closed = True
        await self._close_runtime()

    async def __aenter__(self) -> AsyncPage:
        """Enter the async context manager and return this page."""
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        """Close the page runtime when exiting the ``async with`` block."""
        await self.close()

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

    async def html(self) -> str:
        """Return the current serialized HTML document (including DOCTYPE when present)."""
        dom_builder = await self._get_dom_builder()
        return await dom_builder.serialize()

    async def content(self) -> str:
        """Return the current serialized HTML document (alias for :meth:`html`)."""
        return await self.html()

    async def title(self) -> str:
        """Return the document ``<title>`` text, or an empty string if absent."""
        title_elem = await self.query_selector("title")
        return await title_elem.text() if title_elem else ""

    async def text(self) -> str:
        """Return the visible text content of ``<body>``, or an empty string if absent."""
        body_elem = await self.query_selector("body")
        return await body_elem.text() if body_elem else ""

    async def body(self) -> Optional[AsyncElement]:
        """Return the ``<body>`` element proxy, or ``None`` if absent."""
        return await self.query_selector("body")

    async def head(self) -> Optional[AsyncElement]:
        """Return the ``<head>`` element proxy, or ``None`` if absent."""
        return await self.query_selector("head")

    async def _reset_runtime(self) -> None:
        """Switch to a fresh V8 isolate, reusing the live Deno supervisor when possible."""
        if self._closed:
            raise JSRuntimeError("Cannot use a closed AsyncPage")

        has_http_url = self.url is not None and self.url.startswith(("http://", "https://"))
        can_reuse = (
            self._context_instance is not None
            and self._context_instance.is_alive
            and (not has_http_url or self._module_proxy is not None)
        )

        context: Optional[AsyncDenoContext] = None
        if can_reuse:
            assert self._context_instance is not None
            try:
                if has_http_url:
                    assert self.url is not None and self._module_proxy is not None
                    self._module_proxy.configure(self.url, self._origin_policy)
                await self._context_instance.reset()
                context = self._context_instance
                self._fetch_interceptor = None
                self._module_loader = None
            except JSRuntimeError:
                context = None

        if context is None:
            await self._close_runtime()
            if has_http_url:
                assert self.url is not None
                proxy = AsyncModuleProxyServer(self._session, self.url, self._origin_policy)
                await proxy.start()
                self._module_proxy = proxy
            import_host = self._module_proxy.host if self._module_proxy is not None else None
            context = AsyncDenoContext(import_host=import_host, warm_standby=True)
            await context.start()
            self._context_instance = context

        dom_builder = AsyncDOMBuilder(
            context,
            navigator_languages=self._stealth_config.languages,
        )
        await dom_builder.configure_navigator()
        self._dom_builder_instance = dom_builder
        self._executed_scripts_ids = set()
        self._pending_navigations = []

    def _install_fetch_bridge(self) -> None:
        """Bind an ``AsyncFetchInterceptor`` to the current navigation URL."""
        if self.url is None:
            return
        self._fetch_interceptor = AsyncFetchInterceptor(
            self._session,
            self.url,
            self._origin_policy,
        )

    async def _install_module_loader(self) -> None:
        """Create the page-local async ES-module loader before page scripts execute."""
        if self.url is not None and self._module_proxy is not None:
            context = await self._get_context()
            self._module_loader = AsyncModuleLoader(
                context,
                self._module_proxy,
                self.url,
                self._origin_policy,
            )

    def _install_cookie_bridge(self) -> str:
        """Return the page-visible ``document.cookie`` string for the current URL."""
        if self.url is None:
            return ""
        return self._session.cookies.document_cookie_string(self.url)

    def _install_local_storage_bridge(self) -> list[list[str]]:
        """Return ``localStorage`` entries for the current origin."""
        local_storage = self._session.local_storage_for(self.origin)
        return [[name, value] for name, value in local_storage.items()]

    def _install_session_storage_bridge(self) -> list[list[str]]:
        """Return ``sessionStorage`` entries for the current origin."""
        session_storage = self._session_storage.setdefault(self.origin, {})
        return [[name, value] for name, value in session_storage.items()]

    async def _apply_cookie_writes(self, writes: list[Any]) -> None:
        """Apply queued ``document.cookie`` writes to the shared cookie jar and refresh JS state."""
        if self.url is None:
            return
        for cookie_string in writes:
            if not isinstance(cookie_string, str):
                raise InterceptorError("cookie bridge received invalid cookie data")
            try:
                self._session.cookies.set_document_cookie(cookie_string, self.url)
            except ValueError as error:
                logger.debug("Ignored rejected document.cookie write on %s: %s", self.url, error)

        await self._sync_document_cookie()

    def _process_js_logs(self, console_logs: list[Any]) -> None:
        """Append captured JS console entries to ``self.console_messages``."""
        for log in console_logs:
            self.console_messages.append(ConsoleMessage(log["level"], log["text"]))

    async def _sync_document_cookie(self) -> None:
        """Push the current origin's ``document.cookie`` string into the JS runtime."""
        if self.url is None:
            return
        cookie_string = self._session.cookies.document_cookie_string(self.url)
        context = await self._get_context()
        await context.call("cookies.replace", cookie_string)

    async def _process_fetches(self, pending: list[Any]) -> bool:
        """Execute queued ``fetch()`` calls concurrently and deliver responses to JS."""
        if self._fetch_interceptor is None or not pending:
            return False

        for request in pending:
            if not isinstance(request, dict) or not isinstance(request.get("id"), int):
                raise InterceptorError("fetch bridge received invalid queued request data")

        results = await asyncio.gather(
            *(self._fetch_interceptor.handle(request) for request in pending)
        )
        await self._sync_document_cookie()
        context = await self._get_context()
        for request, result in zip(pending, results):
            await context.call("network.completeFetch", request["id"], result)
        return True

    async def _process_xhrs(self, pending: list[Any]) -> bool:
        """Execute queued ``XMLHttpRequest`` calls concurrently and deliver responses to JS."""
        if self._fetch_interceptor is None or not pending:
            return False

        for request in pending:
            if not isinstance(request, dict) or not isinstance(request.get("id"), int):
                raise InterceptorError("XMLHttpRequest bridge received invalid queued request data")

        results = await asyncio.gather(
            *(self._fetch_interceptor.handle(request) for request in pending)
        )
        await self._sync_document_cookie()
        context = await self._get_context()
        for request, result in zip(pending, results):
            await context.call("network.completeXhr", request["id"], result)
        return True

    def _apply_local_storage_operations(self, operations: list[Any]) -> None:
        """Persist ``localStorage`` mutations queued by the JS context."""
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

    def _apply_session_storage_operations(self, operations: list[Any]) -> None:
        """Persist ``sessionStorage`` mutations queued by the JS context."""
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

    def _take_pending_navigations(self) -> Optional[NavigationData]:
        """Consume queued JS navigations and return the last valid HTTP(S) target, if any."""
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

    async def _follow_queued_navigation(self) -> Optional[Response]:
        """Follow one queued JS navigation after the current JS work stabilizes."""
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
            return await self._navigate(navigation_data)
        finally:
            self._automatic_navigation_depth -= 1

    async def _drain_runtime(self, timeout: float = 0.0) -> list[dict[str, str]]:
        """Run microtasks, queued fetches/XHRs, and timers due within ``timeout`` seconds."""
        if self._context_instance is None or not self._context_instance.is_alive:
            return []
        context = await self._get_context()
        deadline = time.monotonic() + timeout
        while True:
            if not context.is_alive:
                return []
            state = await context.call("page.pollState")
            if state["localStorageOps"]:
                self._apply_local_storage_operations(state["localStorageOps"])
            if state["sessionStorageOps"]:
                self._apply_session_storage_operations(state["sessionStorageOps"])
            if state["navigations"]:
                self._pending_navigations.extend(state["navigations"])
            if state["cookieWrites"]:
                await self._apply_cookie_writes(state["cookieWrites"])
            if state["consoleMessages"]:
                self._process_js_logs(state["consoleMessages"])

            processed_network = await self._process_fetches(state["fetches"])
            processed_network = (await self._process_xhrs(state["xhrs"])) or processed_network
            if processed_network:
                continue

            if state["dueTimers"]:
                for timer_id in state["dueTimers"]:
                    try:
                        await context.call("timers.run", int(timer_id))
                    except JSRuntimeError as error:
                        if not context.is_alive:
                            raise
                        logger.warning("Timer callback failed on %s: %s", self.url, error)
                        self.script_errors.append(error)
                continue

            delay = state["nextTimerDelay"]
            if delay is None or time.monotonic() + float(delay) / 1000.0 > deadline:
                return state["scripts"] if state["hasDocument"] else []
            await asyncio.sleep(float(delay) / 1000.0)

    async def _execute_pending_scripts(
        self,
        prefetched_scripts: Optional[list[dict[str, str]]] = None,
    ) -> None:
        """Discover and execute any unexecuted inline, external, or module scripts."""
        scripts = prefetched_scripts
        while True:
            if self._context_instance is None or not self._context_instance.is_alive:
                return
            if scripts is None:
                if self._dom_builder_instance is None or not await self._dom_builder_instance.has_document():
                    return
                scripts = await self._dom_builder_instance.get_scripts()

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
                await self._execute_script(script, self.url or "")

    async def _execute_module_script(self, entry: dict[str, str]) -> None:
        """Execute one inline or external ES module script through ``AsyncModuleLoader``."""
        if self._module_loader is None:
            raise InterceptorError("Module loader is unavailable before a page navigation")

        if entry["script_type"] == "inline":
            await self._module_loader.execute_inline(entry["content"], entry["node_id"])
        else:
            await self._module_loader.execute_external(entry["src"])
        await self._drain_runtime()

    async def _execute_script(self, entry: dict[str, str], url: str) -> None:
        """Execute a single classic or module script entry and record errors."""
        context = await self._get_context()
        is_classic_script = entry["code_type"] != "module"

        await context.call("dom.setCurrentScript", entry["node_id"], is_classic_script)
        try:
            if entry["code_type"] == "module":
                try:
                    await self._execute_module_script(entry)
                    if entry["script_type"] == "external":
                        await context.call("element.dispatchEvent", entry["node_id"], "load", False, False)
                        await self._drain_runtime()
                except Exception as e:
                    logger.warning("Module script execution failed on %s: %s", url, e)
                    self.script_errors.append(e)
                    if entry["script_type"] == "external" and context.is_alive:
                        await context.call("element.dispatchEvent", entry["node_id"], "error", False, False)
                        await self._drain_runtime()

            elif entry["script_type"] == "inline":
                try:
                    await context.eval(entry["content"])
                    await self._drain_runtime()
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
                    script_response = await self._session.request(script_options)
                    await context.eval(script_response.text)
                    await context.call("element.dispatchEvent", entry["node_id"], "load", False, False)
                    await self._drain_runtime()
                except JSRuntimeError as error:
                    script_error = JSRuntimeError(
                        f"External script execution failed for {script_url!r}: {error}",
                        js_stack=error.js_stack,
                        source=error.source,
                    )
                    logger.warning(
                        "External script fetch/execution failed on %s (from %s): %s",
                        script_url,
                        url,
                        script_error,
                    )
                    self.script_errors.append(script_error)
                    if context.is_alive:
                        await context.call("element.dispatchEvent", entry["node_id"], "load", False, False)
                        await self._drain_runtime()
                except Exception as e:
                    logger.warning(
                        "External script fetch/execution failed on %s (from %s): %s",
                        script_url,
                        url,
                        e,
                    )
                    self.script_errors.append(e)
                    if context.is_alive:
                        await context.call("element.dispatchEvent", entry["node_id"], "error", False, False)
                        await self._drain_runtime()
        finally:
            if context.is_alive:
                await context.call("dom.setCurrentScript", None, False)

    async def _finish_document_loading(self) -> None:
        """Dispatch ``DOMContentLoaded`` and ``window.load`` after initial scripts."""
        if self._context_instance is None or not self._context_instance.is_alive:
            return
        context = await self._get_context()
        await context.call("lifecycle.fireDomContentLoaded")
        await self._drain_runtime()
        await self._execute_pending_scripts()
        if self._context_instance is None or not self._context_instance.is_alive:
            return
        await context.call("lifecycle.fireWindowLoad")
        await self._drain_runtime()
        await self._execute_pending_scripts()

    async def _navigate(self, navigation_data: NavigationData) -> Response:
        """Perform an async GET or POST document navigation and initialize the DOM."""
        if self._closed:
            raise JSRuntimeError("Cannot use a closed AsyncPage")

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
        response = await self._session.request(request_options)

        self.url = response.url
        self.referrer = previous_url or ""

        await self._reset_runtime()
        dom_builder = await self._get_dom_builder()
        await dom_builder.parse_html(response.text, url=self.url, referrer=self.referrer)
        self.origin = dom_builder.origin

        local_storage_entries = self._install_local_storage_bridge()
        session_storage_entries = self._install_session_storage_bridge()
        cookie_string = self._install_cookie_bridge()

        context = await self._get_context()
        await context.call(
            "page.init",
            {
                "cookieString": cookie_string,
                "localStorageEntries": local_storage_entries,
                "sessionStorageEntries": session_storage_entries,
            },
        )

        await self._install_module_loader()
        self._install_fetch_bridge()

        self._generation += 1
        self.script_errors = []
        self.console_messages = []

        await self._execute_pending_scripts()
        await self._finish_document_loading()

        self.response = response
        followed_response = await self._follow_queued_navigation()
        return response if followed_response is None else followed_response

    async def goto(self, url: str) -> Response:
        """Navigate this page to ``url`` asynchronously and execute page scripts."""
        return await self._navigate(NavigationData(url=url, method="GET"))

    async def save_html(
        self,
        path: Union[str, os.PathLike[str]],
        *,
        inject_base: bool = True,
        encoding: str = "utf-8",
    ) -> Path:
        """Save the current serialized HTML document to ``path`` with optional ``<base>`` injection."""
        markup = prepare_saved_html(await self.html(), self.url, inject_base=inject_base)
        target = Path(path)
        target.write_text(markup, encoding=encoding)
        return target

    async def query_selector(self, selector: str) -> Optional[AsyncElement]:
        """Find the first element matching ``selector``, or ``None`` if absent."""
        dom_builder = await self._get_dom_builder()
        handle_id = await dom_builder.query_selector(selector)
        if handle_id is None:
            return None
        context = await self._get_context()
        return AsyncElement(
            page=self,
            context=context,
            handle_id=handle_id,
            generation=self._generation,
            selector=selector,
            created_url=self.url,
        )

    async def query_selector_all(self, selector: str) -> list[AsyncElement]:
        """Find all elements matching ``selector`` in document order."""
        dom_builder = await self._get_dom_builder()
        handle_ids = await dom_builder.query_selector_all(selector)
        context = await self._get_context()
        return [
            AsyncElement(
                page=self,
                context=context,
                handle_id=handle_id,
                generation=self._generation,
                selector=selector,
                created_url=self.url,
            )
            for handle_id in handle_ids
        ]

    async def evaluate(self, js_code: str) -> Any:
        """Evaluate JavaScript in the current page context and drain resulting tasks."""
        context = await self._get_context()
        result = await context.eval(js_code)
        await self._drain_runtime()
        await self._execute_pending_scripts()
        await self._follow_queued_navigation()
        return result

    async def eval(self, js_code: str) -> Any:
        """Alias for :meth:`evaluate`."""
        return await self.evaluate(js_code)

    async def run_event_loop(self, timeout: float = 0.0) -> None:
        """Run timers and pending browser tasks for at most ``timeout`` seconds."""
        if timeout < 0:
            raise ValueError("timeout must be non-negative")
        if self._context_instance is None:
            return
        await self._drain_runtime(timeout)
        await self._execute_pending_scripts()
        await self._follow_queued_navigation()

    async def _wait_until(
        self,
        predicate: Callable[[], Awaitable[Optional[T]]],
        timeout: float,
        timeout_message: str,
    ) -> T:
        """Advance the page event loop timer-by-timer until ``predicate`` returns a truthy value."""
        if timeout < 0:
            raise ValueError("timeout must be non-negative")
        if self._closed:
            raise JSRuntimeError("Cannot use a closed AsyncPage")
        if self._context_instance is None:
            raise WaitTimeoutError(timeout_message, timeout=timeout)

        deadline = time.monotonic() + timeout
        while True:
            result = await predicate()
            if result:
                return result

            scripts = await self._drain_runtime(0.0)
            await self._execute_pending_scripts(prefetched_scripts=scripts)
            await self._follow_queued_navigation()

            result = await predicate()
            if result:
                return result

            if self._context_instance is None:
                raise WaitTimeoutError(timeout_message, timeout=timeout)

            raw_delay = await self._context_instance.call("timers.nextDelay")
            if raw_delay is None:
                raise WaitTimeoutError(timeout_message, timeout=timeout)

            delay_ms = float(raw_delay)
            if time.monotonic() + delay_ms / 1000.0 > deadline:
                raise WaitTimeoutError(timeout_message, timeout=timeout)

            if delay_ms > 0:
                await asyncio.sleep(delay_ms / 1000.0)

    async def wait_for_selector(self, selector: str, timeout: float = 5.0) -> AsyncElement:
        """Wait up to ``timeout`` seconds for an element matching ``selector`` to appear."""
        return await self._wait_until(
            lambda: self.query_selector(selector),
            timeout=timeout,
            timeout_message=f"Timed out after {timeout}s waiting for selector {selector!r}",
        )

    async def wait_for_function(self, js_expression: str, timeout: float = 5.0) -> Any:
        """Wait up to ``timeout`` seconds for ``js_expression`` to evaluate to a truthy value."""

        async def _eval_expr() -> Any:
            context = await self._get_context()
            return await context.eval(js_expression)

        return await self._wait_until(
            _eval_expr,
            timeout=timeout,
            timeout_message=f"Timed out after {timeout}s waiting for js expression: {js_expression[:500]!r}...",
        )
