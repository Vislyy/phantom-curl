"""Shared helper conversions between PhantomCurl models and ``curl_cffi`` internals."""

from __future__ import annotations

from collections.abc import Mapping
from http.cookiejar import Cookie as HTTPCookie
from typing import Any

from phantom_curl.models import Cookie


def _to_mutable(value: Any) -> Any:
    """Convert frozen request-model values back to mutable ``curl_cffi``-compatible structures."""
    if isinstance(value, Mapping):
        return {key: _to_mutable(item) for key, item in value.items()}
    if isinstance(value, tuple):
        return [_to_mutable(item) for item in value]
    return value


def _to_http_cookie(cookie: Cookie) -> HTTPCookie:
    """Convert a PhantomCurl immutable ``Cookie`` model into a ``CookieJar`` entry."""
    domain = cookie.domain or ""
    rest: dict[str, str] = {}
    if cookie.http_only:
        rest["HttpOnly"] = ""
    if cookie.same_site is not None:
        rest["SameSite"] = cookie.same_site

    return HTTPCookie(
        version=0,
        name=cookie.name,
        value=cookie.value,
        port=None,
        port_specified=False,
        domain=domain,
        domain_specified=bool(domain),
        domain_initial_dot=domain.startswith("."),
        path=cookie.path,
        path_specified=True,
        secure=cookie.secure,
        expires=int(cookie.expires) if cookie.expires is not None else None,
        discard=cookie.expires is None,
        comment=None,
        comment_url=None,
        rest=rest,
        rfc2109=False,
    )
