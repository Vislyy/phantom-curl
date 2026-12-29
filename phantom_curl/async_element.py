"""
phantom_curl.async_element
==========================

Defines ``AsyncElement`` — an asynchronous proxy representation of a live DOM
node inside an ``AsyncPage``'s ``AsyncDenoContext``.
"""

from __future__ import annotations

from functools import wraps
from typing import Any, Awaitable, Callable, Optional, TYPE_CHECKING, TypeVar

from phantom_curl.exceptions import StaleElementError

if TYPE_CHECKING:
    from phantom_curl.async_page import AsyncPage
    from phantom_curl.engine.async_deno_context import AsyncDenoContext


AsyncElementMethod = TypeVar("AsyncElementMethod", bound=Callable[..., Awaitable[Any]])


def _ensure_valid(method: AsyncElementMethod) -> AsyncElementMethod:
    """Validate that an ``AsyncElement`` still belongs to the page's active DOM generation."""

    @wraps(method)
    async def wrapper(self: AsyncElement, *args: Any, **kwargs: Any) -> Any:
        if not self._is_valid:
            raise StaleElementError(
                f"Element '{self.selector}' is no longer attached to the current DOM.",
                selector=self.selector,
                created_url=self.created_url,
                current_url=self._page.url,
                created_generation=self._generation,
                current_generation=self._page._generation,
            )
        return await method(self, *args, **kwargs)

    return wrapper  # type: ignore[return-value]


class AsyncElement:
    """Asynchronous proxy object representing a single DOM element in ``AsyncPage``.

    Because inspecting and mutating DOM nodes requires non-blocking IPC with
    the Deno subprocess, DOM accessors (``text()``, ``inner_html()``, ``html()``,
    ``attrs()``, ``get_attribute()``) and user actions (``click()``, ``type()``,
    ``dispatch_event()``) are ``async`` methods.
    """

    def __init__(
        self,
        page: AsyncPage,
        context: AsyncDenoContext,
        handle_id: str,
        generation: int,
        selector: str,
        created_url: Optional[str],
    ) -> None:
        self._page = page
        self._context = context
        self._handle_id = handle_id
        self._generation = generation

        self.selector = selector
        self.created_url = created_url

    @property
    def _is_valid(self) -> bool:
        """Whether this element still belongs to the page's active DOM generation."""
        return self._generation == self._page._generation

    @_ensure_valid
    async def text(self) -> str:
        """Return the element's text content (JS ``textContent``)."""
        res = await self._context.call("element.text", self._handle_id)
        return str(res) if res is not None else ""

    @_ensure_valid
    async def inner_html(self) -> str:
        """Return the element's inner HTML (JS ``innerHTML``)."""
        res = await self._context.call("element.innerHtml", self._handle_id)
        return str(res) if res is not None else ""

    @_ensure_valid
    async def html(self) -> str:
        """Return the element's outer HTML serialization (JS ``outerHTML``)."""
        res = await self._context.call("element.outerHtml", self._handle_id)
        return str(res) if res is not None else ""

    @_ensure_valid
    async def attrs(self) -> dict[str, str]:
        """Return a copy of the element's attributes keyed by attribute name."""
        res = await self._context.call("element.attrs", self._handle_id)
        return res if res is not None else {}

    @_ensure_valid
    async def get_attribute(self, name: str) -> Optional[str]:
        """Return the value of the named attribute, or ``None`` if absent."""
        result = await self._context.call("element.getAttribute", self._handle_id, name)
        return str(result) if result is not None else None

    @_ensure_valid
    async def click(self) -> None:
        """Simulate a mouse click and drain immediate page tasks queued by listeners."""
        await self._context.call("element.click", self._handle_id)
        await self._page.run_event_loop()

    @_ensure_valid
    async def type(self, text: str) -> None:
        """Simulate typing ``text`` into an input/textarea and drain queued tasks."""
        await self._context.call("element.type", self._handle_id, text)
        await self._page.run_event_loop()

    @_ensure_valid
    async def press(self, key: str) -> None:
        """Simulate pressing a keyboard key (e.g. ``"Enter"``, ``"Control+A"``) on this element."""
        if not isinstance(key, str) or key == "":
            raise ValueError("key must be a non-empty string")
        await self._context.call("element.press", self._handle_id, key)
        await self._page.run_event_loop()

    @_ensure_valid
    async def dispatch_event(
        self,
        event_type: str,
        *,
        bubbles: bool = True,
        cancelable: bool = True,
    ) -> bool:
        """Dispatch a DOM event on this element and drain immediate queued page tasks."""
        script_result = bool(
            await self._context.call(
                "element.dispatchEvent",
                self._handle_id,
                event_type,
                bubbles,
                cancelable,
            )
        )
        await self._page.run_event_loop()
        return script_result
