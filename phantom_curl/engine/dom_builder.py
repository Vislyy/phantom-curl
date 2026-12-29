"""phantom_curl.engine.dom_builder
==================================

Loads the Linkedom bundle (a lightweight, dependency-free DOM
implementation) into a DenoContext / AsyncDenoContext, and provides a
simple interface for parsing HTML strings into a live, queryable DOM tree.
"""

from __future__ import annotations

import ipaddress
from typing import Optional
from urllib.parse import SplitResult, urlsplit

from phantom_curl.engine.async_deno_context import AsyncDenoContext
from phantom_curl.engine.deno_context import DenoContext
from phantom_curl.exceptions import DOMBuildError, EngineInitError, JSRuntimeError


def _format_host_for_location(parsed_url: SplitResult) -> str:
    """Return browser-style ``location.host`` without credentials.

    The result contains the hostname and, when explicitly present, the
    port. IPv6 literals are wrapped in square brackets. URLs without an
    authority component, such as ``about:blank``, return an empty string.
    """
    hostname = parsed_url.hostname
    if hostname is None:
        return ""

    try:
        ip_address = ipaddress.ip_address(hostname)
    except ValueError:
        final_host = hostname
    else:
        final_host = f"[{ip_address}]" if ip_address.version == 6 else str(ip_address)

    port = parsed_url.port
    return f"{final_host}:{port}" if port is not None else final_host


def _compute_document_origin(url: str) -> str:
    """Compute the browser-style origin string for ``url``."""
    parsed_url = urlsplit(url)
    host = _format_host_for_location(parsed_url)
    return (
        f"{parsed_url.scheme}://{host}"
        if parsed_url.scheme in {"http", "https"}
        else "null"
    )


class DOMBuilder:
    """
    Wraps a DenoContext pre-loaded with Linkedom, allowing HTML strings
    to be parsed into a live DOM tree that can be queried and
    manipulated via JavaScript.
    """

    def __init__(self, context: DenoContext, navigator_languages: tuple[str, ...] = ("en-US", "en")) -> None:
        """
        Creates a new DOMBuilder on top of a DenoContext.

        Raises:
            EngineInitError: If configuring navigator preferences fails.
        """
        self._context = context
        try:
            self._configure_navigator(navigator_languages)
        except JSRuntimeError as e:
            raise EngineInitError(
                f"Failed to initialize the DOM engine: {e.message}."
            ) from e

        self.origin = ""

    def _configure_navigator(self, languages: tuple[str, ...]) -> None:
        """Apply configured language preferences to the JavaScript navigator."""
        if not languages:
            raise ValueError("navigator_languages must contain at least one language code")

        self._context.call("dom.configureNavigatorLanguages", languages)

    def _format_host_for_location(self, parsed_url: SplitResult) -> str:
        """Return browser-style ``location.host`` without credentials."""
        return _format_host_for_location(parsed_url)

    def parse_html(self, html: str, url: Optional[str] = None, referrer: Optional[str] = None) -> None:
        """
        Parses an HTML string into a DOM document, stored internally inside
        the JS context for use by subsequent eval() calls.
        """
        resolved_url = url or "about:blank"
        self.origin = _compute_document_origin(resolved_url)

        try:
            self._context.init_dom(html, resolved_url, referrer)
        except JSRuntimeError as e:
            raise DOMBuildError(message=f"Failed to parse HTML: {e.message}", html_snippet=html[:200]) from e

    def has_document(self) -> bool:
        """Checks whether a document is currently loaded into this context."""
        result = self._context.call("dom.hasDocument")
        return bool(result)

    def serialize(self) -> str:
        """Returns the full HTML of the currently loaded document."""
        if not self.has_document():
            raise DOMBuildError(message="No document is currently loaded. Call parse_html() first.", html_snippet="")

        try:
            result = self._context.call("dom.serialize")
            return str(result)
        except JSRuntimeError as e:
            raise DOMBuildError(message=f"Serialization failed: {e.message}", html_snippet="") from e

    def get_scripts(self) -> list[dict[str, str]]:
        """Returns all non-empty <script> tags in document order."""
        try:
            return self._context.call("dom.getScripts")
        except JSRuntimeError as e:
            raise DOMBuildError(f"Failed to collect document scripts: {e.message}") from e

    def get_inline_scripts(self) -> list[str]:
        """Returns the text content of every inline <script> tag in document order."""
        return [s["content"] for s in self.get_scripts() if s.get("script_type") == "inline"]

    def get_external_scripts(self) -> list[str]:
        """Returns the ``src`` URL attributes of every external <script> tag in document order."""
        return [s["src"] for s in self.get_scripts() if s.get("script_type") == "external"]

    def query_selector(self, selector: str) -> Optional[str]:
        """Execute ``document.querySelector(selector)`` and return its handle ID or ``None``."""
        try:
            result = self._context.call("dom.querySelector", selector)
            return str(result) if result is not None else None
        except JSRuntimeError as e:
            raise DOMBuildError(f"query_selector failed for {selector!r}: {e.message}") from e

    def query_selector_all(self, selector: str) -> list[str]:
        """Execute ``document.querySelectorAll(selector)`` and return a list of handle IDs."""
        try:
            return self._context.call("dom.querySelectorAll", selector)
        except JSRuntimeError as e:
            raise DOMBuildError(f"query_selector_all failed for {selector!r}: {e.message}") from e


class AsyncDOMBuilder:
    """Async counterpart to :class:`DOMBuilder` backed by :class:`AsyncDenoContext`."""

    def __init__(
        self,
        context: AsyncDenoContext,
        navigator_languages: tuple[str, ...] = ("en-US", "en"),
    ) -> None:
        if not navigator_languages:
            raise ValueError("navigator_languages must contain at least one language code")
        self._context = context
        self._navigator_languages = navigator_languages
        self.origin = ""

    async def configure_navigator(self) -> None:
        """Apply configured language preferences to the JavaScript navigator."""
        try:
            await self._context.call("dom.configureNavigatorLanguages", self._navigator_languages)
        except JSRuntimeError as e:
            raise EngineInitError(
                f"Failed to initialize the DOM engine: {e.message}."
            ) from e

    async def parse_html(self, html: str, url: Optional[str] = None, referrer: Optional[str] = None) -> None:
        """Parse an HTML string into a live Linkedom document asynchronously."""
        resolved_url = url or "about:blank"
        self.origin = _compute_document_origin(resolved_url)

        try:
            await self._context.init_dom(html, resolved_url, referrer)
        except JSRuntimeError as e:
            raise DOMBuildError(message=f"Failed to parse HTML: {e.message}", html_snippet=html[:200]) from e

    async def has_document(self) -> bool:
        """Return whether a document is currently loaded into this context."""
        result = await self._context.call("dom.hasDocument")
        return bool(result)

    async def serialize(self) -> str:
        """Return the serialized HTML of the currently loaded document."""
        if not await self.has_document():
            raise DOMBuildError(message="No document is currently loaded. Call parse_html() first.", html_snippet="")

        try:
            result = await self._context.call("dom.serialize")
            return str(result)
        except JSRuntimeError as e:
            raise DOMBuildError(message=f"Serialization failed: {e.message}", html_snippet="") from e

    async def get_scripts(self) -> list[dict[str, str]]:
        """Return all non-empty ``<script>`` tags in document order."""
        try:
            return await self._context.call("dom.getScripts")
        except JSRuntimeError as e:
            raise DOMBuildError(f"Failed to collect document scripts: {e.message}") from e

    async def query_selector(self, selector: str) -> Optional[str]:
        """Execute ``document.querySelector(selector)`` and return its handle ID or ``None``."""
        try:
            result = await self._context.call("dom.querySelector", selector)
            return str(result) if result is not None else None
        except JSRuntimeError as e:
            raise DOMBuildError(f"query_selector failed for {selector!r}: {e.message}") from e

    async def query_selector_all(self, selector: str) -> list[str]:
        """Execute ``document.querySelectorAll(selector)`` and return a list of handle IDs."""
        try:
            return await self._context.call("dom.querySelectorAll", selector)
        except JSRuntimeError as e:
            raise DOMBuildError(f"query_selector_all failed for {selector!r}: {e.message}") from e
