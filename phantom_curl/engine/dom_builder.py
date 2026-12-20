"""
phantom_curl.engine.dom_builder
==================================

Loads the Linkedom bundle (a lightweight, dependency-free DOM
implementation) into a JSContext, and provides a simple interface
for parsing HTML strings into a live, queryable DOM tree.
"""

from __future__ import annotations

import ipaddress
import json
from typing import Optional
from urllib.parse import SplitResult, urlsplit

from phantom_curl.engine.deno_context import DenoContext
from phantom_curl.exceptions import JSRuntimeError, DOMBuildError, EngineInitError

class DOMBuilder:
    """
    Wraps a JSContext pre-loaded with Linkedom, allowing HTML strings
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

        self._context.eval(
            f"globalThis.__phantom_configure_navigator_languages({json.dumps(list(languages))});"
        )

    def _format_host_for_location(self, parsed_url: SplitResult) -> str:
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

    def parse_html(self, html: str, url: Optional[str] = None, referrer: Optional[str] = None) -> None:
        """
        Parses an HTML string into a DOM document, stored internally as
        a global variable inside the JS context for use by subsequent
        eval() calls.

        Note: Calling this method again will replace the previously
        parsed document. Each DOMBuilder instance holds exactly one
        active document at a time, similar to a single browser tab.

        Args:
            html: The raw HTML source to parse.
            url: The page URL (optional) used to initialize window.location.
            referrer: The referrer URL (optional) used to initialize
                window.document.referrer.

        Raises:
            DOMBuildError: If the HTML could not be parsed.
        """
        if not url:
            url = "about:blank"

        parsed_url = urlsplit(url)
        host = self._format_host_for_location(parsed_url)

        self.origin = (
            f"{parsed_url.scheme}://{host}"
            if parsed_url.scheme in {"http", "https"}
            else "null"
        )

        try:
            self._context.init_dom(html, url, referrer)
        except JSRuntimeError as e:
            raise DOMBuildError(message=f"Failed to parse HTML: {e.message}", html_snippet=html[:200]) from e

    def has_document(self) -> bool:
        """
        Checks whether a document is currently loaded into this context.

        Returns:
            True if parse_html() was successfully called and a document
            is available for querying.
        """
        result = self._context.eval("typeof document !== 'undefined' && document !== null")
        return bool(result)

    def serialize(self) -> str:
        """
        Returns the full HTML of the currently loaded document.

        Returns:
            The serialized HTML of the document's root element.

        Raises:
            DOMBuildError: If no document is currently loaded, or if
                serialization fails.
        """
        if not self.has_document():
            raise DOMBuildError(message="No document is currently loaded. Call parse_html() first.", html_snippet="")

        try:
            result = self._context.eval("document.documentElement.outerHTML")
            return str(result)
        except JSRuntimeError as e:
            raise DOMBuildError(message=f"Serialization failed: {e.message}", html_snippet="") from e

    def get_scripts(self) -> list[dict[str, str]]:
        """
        Returns all non-empty <script> tags in the currently loaded
        document, in exact document order, categorized as either
        'inline' or 'external', and paired with a handle ID for the
        underlying <script> node so callers (e.g. Page.goto) can point
        document.write()-style polyfills at the script's position.

        Returns:
            A list of dictionaries, e.g.:
            [
                {"script_type": "external", "code_type": "", "src": "/static/jquery.js", "node_id": "script_1"},
                {"script_type": "inline", "code_type": "", "content": "console.log(1);", "node_id": "script_2"}
            ]

            Script tags that have neither a usable src nor non-empty
            textContent are skipped (mirrors the previous behavior of
            filtering via .filter(Boolean)).

        Raises:
            DOMBuildError: If the underlying JS evaluation fails.
        """
        try:
            return json.loads(self._context.eval("globalThis.__phantom_get_scripts()"))
        except JSRuntimeError as e:
            raise DOMBuildError(f"Failed to collect document scripts: {e.message}") from e

    def get_inline_scripts(self) -> list[str]:
        """
        Returns the text content of every inline <script> tag in the
        currently loaded document (scripts without a `src` attribute),
        in document order.
        """
        return [s["content"] for s in self.get_scripts() if s.get("script_type") == "inline"]

    def get_external_scripts(self) -> list[str]:
        """
        Returns the `src` URL attributes of every external <script> tag
        in the currently loaded document (scripts with a `src` attribute),
        in document order.
        """
        return [s["src"] for s in self.get_scripts() if s.get("script_type") == "external"]

    def query_selector(self, selector: str) -> Optional[str]:
        """
        Executes document.querySelector(selector) inside JS, registers the node
        in `globalThis.__phantom_elements`, and returns its handle ID (or None).
        """
        try:
            result = self._context.eval(
                f"globalThis.__phantom_query_selector({json.dumps(selector)})"
            )
            return str(result) if result is not None else None
        except JSRuntimeError as e:
            raise DOMBuildError(f"query_selector failed for {selector!r}: {e.message}") from e

    def query_selector_all(self, selector: str) -> list[str]:
        """
        Executes document.querySelectorAll(selector) inside JS, registers each node
        in `globalThis.__phantom_elements`, and returns a list of handle IDs.
        """
        try:
            return json.loads(
                self._context.eval(
                    f"globalThis.__phantom_query_selector_all({json.dumps(selector)})"
                )
            )
        except JSRuntimeError as e:
            raise DOMBuildError(f"query_selector_all failed for {selector!r}: {e.message}") from e
