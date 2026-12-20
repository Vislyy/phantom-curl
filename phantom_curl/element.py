"""
phantom_curl.element
====================

Defines the Element class — a proxy representation of a live DOM node
inside the Linkedom / Deno execution context.
"""

from __future__ import annotations

import json
from functools import wraps
from typing import Any, Callable, Optional, TYPE_CHECKING, TypeVar

from phantom_curl.exceptions import StaleElementError

if TYPE_CHECKING:
    from phantom_curl.engine.deno_context import DenoContext
    from phantom_curl.page import Page


ElementMethod = TypeVar("ElementMethod", bound=Callable[..., Any])


def _ensure_valid(method: ElementMethod) -> ElementMethod:
    """
    Decorator for automatic element validation for freshness
    """
    @wraps(method)
    def wrapper(self: "Element", *args: Any, **kwargs: Any) -> Any:
        if not self._is_valid:
            raise StaleElementError(
                f"Element '{self.selector}' is no longer attached to the current DOM.",
                selector=self.selector,
                created_url=self.created_url,
                current_url=self._page.url,
                created_generation=self._generation,
                current_generation=self._page._generation,
            )
        return method(self, *args, **kwargs)

    return wrapper  # type: ignore[return-value]


class Element:
    """
    A proxy object representing a single DOM element node inside a Page's
    live JavaScript context.

    Element allows reading properties (`text`, `inner_html`, `html`),
    retrieving attributes (`get_attribute`), and triggering interactive
    actions like `click()` or `type()`.
    """

    def __init__(
        self,
        page: "Page",
        context: "DenoContext",
        handle_id: str,
        generation: int,
        selector: str,
        created_url: Optional[str],
    ) -> None:
        """
        Creates an Element proxy referencing a DOM node stored in the JS
        global node registry under `handle_id`.

        Args:
            context: The DenoContext owning the loaded document.
            handle_id: The unique string handle identifying the node in
                `globalThis.__phantom_elements[handle_id]`.
        """
        self._page = page
        self._context = context
        self._handle_id = handle_id
        self._generation = generation

        self.selector = selector
        self.created_url = created_url

    @property
    @_ensure_valid
    def text(self) -> str:
        """
        Returns the text content of this element (equivalent to JS `textContent`).
        """
        res = self._context.eval(f"globalThis.__phantom_element_text({json.dumps(self._handle_id)})")
        return str(res) if res is not None else ""

    @property
    @_ensure_valid
    def inner_html(self) -> str:
        """
        Returns the inner HTML of this element (equivalent to JS `innerHTML`).
        """
        res = self._context.eval(f"globalThis.__phantom_element_inner_html({json.dumps(self._handle_id)})")
        return str(res) if res is not None else ""

    @property
    @_ensure_valid
    def html(self) -> str:
        """
        Returns the outer HTML serialization of this element (equivalent to JS `outerHTML`).
        """
        res = self._context.eval(f"globalThis.__phantom_element_outer_html({json.dumps(self._handle_id)})")
        return str(res) if res is not None else ""

    @property
    @_ensure_valid
    def attrs(self) -> dict[str, str]:
        """Return a copy of the element's attributes keyed by attribute name."""
        res = self._context.eval(f"globalThis.__phantom_element_attrs({json.dumps(self._handle_id)})")
        return json.loads(res) if res is not None else {}

    @property
    def _is_valid(self) -> bool:
        return self._generation == self._page._generation

    @_ensure_valid
    def get_attribute(self, name: str) -> Optional[str]:
        """
        Returns the value of the named attribute, or None if the attribute
        does not exist.

        Args:
            name: The attribute name (e.g. 'href', 'class', 'value').
        """
        result = self._context.eval(
            f"globalThis.__phantom_element_get_attribute({json.dumps(self._handle_id)}, {json.dumps(name)})"
        )
        return str(result) if result is not None else None

    @_ensure_valid
    def click(self) -> None:
        """
        Simulates a mouse click, applies the supported anchor default action,
        then drains immediate page tasks queued by the event handler.

        A normal click on an `<a href>` queues a same-page navigation after
        event handlers run. A handler can cancel that navigation with
        `event.preventDefault()`. The same applies to the supported GET-form
        submission default action. Links targeting another browsing context,
        downloads, and unsupported form modes are left to the caller.
        """
        self._context.eval(f"globalThis.__phantom_element_click({json.dumps(self._handle_id)});")
        self._page.run_event_loop()

    @_ensure_valid
    def type(self, text: str) -> None:
        """
        Simulates user typing `text` into an input/textarea element.
        Dispatches standard input, change, and blur events compatible with
        LinkeDOM, then drains immediate page tasks queued by listeners.
        """
        self._context.eval(
            f"globalThis.__phantom_element_type({json.dumps(self._handle_id)}, {json.dumps(text)});"
        )
        self._page.run_event_loop()

    @_ensure_valid
    def dispatch_event(
        self,
        event_type: str,
        *,
        bubbles: bool = True,
        cancelable: bool = True,
    ) -> bool:
        """Dispatch an event and drain immediate page tasks queued by listeners."""
        script_result = bool(
            self._context.eval(
                "globalThis.__phantom_element_dispatch_event("
                f"{json.dumps(self._handle_id)}, {json.dumps(event_type)}, "
                f"{json.dumps(bubbles)}, {json.dumps(cancelable)}"
                ")"
            )
        )
        self._page.run_event_loop()
        return script_result
