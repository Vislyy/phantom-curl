"""Minimal bridges from JavaScript browser APIs to networking."""

from __future__ import annotations

from typing import Any, Mapping, Optional
from urllib.parse import urljoin, urlsplit

from phantom_curl.exceptions import InterceptorError
from phantom_curl.models import OriginPolicy, Response
from phantom_curl.network.async_session import AsyncNetworkSession
from phantom_curl.network.session import NetworkSession
from phantom_curl.utils.request_builder import build_request_options


class _BaseFetchInterceptor:
    """Shared request validation, origin enforcement, and RFC 9110 redirect logic."""

    _SUPPORTED_METHODS = frozenset({"GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"})
    _SUPPORTED_REDIRECT_MODES = frozenset({"follow", "manual", "error"})
    _REDIRECT_STATUS_CODES = frozenset({301, 302, 303, 307, 308})
    _MAX_REDIRECTS = 20
    _BODY_HEADER_NAMES = frozenset({
        "content-type",
        "content-length",
        "content-encoding",
        "content-language",
        "content-location",
    })
    _SENSITIVE_CROSS_ORIGIN_HEADERS = frozenset({
        "authorization",
        "proxy-authorization",
        "cookie",
    })

    def __init__(self, page_url: str, origin_policy: OriginPolicy) -> None:
        self._page_url = page_url
        self._origin_policy = origin_policy

    def _parse_request(self, request: Mapping[str, Any]) -> tuple[dict[str, Any], str]:
        """Validate queued JS request data and return normalized options and redirect mode."""
        url = request.get("url")
        method = request.get("method", "GET")
        if not isinstance(url, str) or not url:
            raise InterceptorError("fetch requires a non-empty string URL")
        if not isinstance(method, str):
            raise InterceptorError("fetch method must be a string")
        method = method.upper()
        if method not in self._SUPPORTED_METHODS:
            raise InterceptorError(f"PhantomCurl fetch does not support the {method!r} HTTP method")

        redirect_mode = request.get("redirect", "follow")
        if not isinstance(redirect_mode, str) or redirect_mode not in self._SUPPORTED_REDIRECT_MODES:
            raise InterceptorError(f"PhantomCurl fetch does not support redirect mode {redirect_mode!r}")

        headers = request.get("headers", {})
        if not isinstance(headers, Mapping) or not all(
            isinstance(name, str) and isinstance(value, str) for name, value in headers.items()
        ):
            raise InterceptorError("fetch headers must be a mapping of strings to strings")

        body = request.get("body")
        if body is not None and not isinstance(body, str):
            raise InterceptorError("PhantomCurl fetch currently supports string request bodies only")
        if body is not None and method in {"GET", "HEAD"}:
            raise InterceptorError(f"fetch {method} requests cannot include a body")

        request_headers = dict(headers)
        request_headers["Referer"] = self._page_url

        return {"url": url, "method": method, "headers": request_headers, "data": body}, redirect_mode

    def _get_redirect_location(self, response: Response) -> Optional[str]:
        """Return the ``Location`` header when ``response`` is a redirect, else ``None``."""
        if response.status_code not in self._REDIRECT_STATUS_CODES:
            return None
        for name, value in response.headers.items():
            if name.lower() == "location":
                cleaned = value.strip()
                return cleaned or None
        return None

    def _apply_redirect_transition(
        self,
        *,
        status_code: int,
        method: str,
        body: Optional[str],
        headers: dict[str, str],
        previous_url: str,
        next_url: str,
    ) -> tuple[str, Optional[str], dict[str, str]]:
        """Update method, body, and headers according to RFC 9110 / Fetch redirect rules."""
        next_method = method
        next_body = body
        next_headers = dict(headers)

        should_switch_to_get = (
            (status_code in {301, 302} and method == "POST")
            or (status_code == 303 and method not in {"GET", "HEAD"})
        )
        if should_switch_to_get:
            next_method = "GET"
            next_body = None
            next_headers = {
                name: value
                for name, value in next_headers.items()
                if name.lower() not in self._BODY_HEADER_NAMES
            }

        if self._origin(previous_url) != self._origin(next_url):
            next_headers = {
                name: value
                for name, value in next_headers.items()
                if name.lower() not in self._SENSITIVE_CROSS_ORIGIN_HEADERS
            }

        return next_method, next_body, next_headers

    def _resolve_url(self, requested_url: str, base_url: Optional[str] = None) -> str:
        """Resolve ``requested_url`` against ``base_url`` (or page URL) and enforce ``OriginPolicy``."""
        url = urljoin(base_url or self._page_url, requested_url)
        if not self._origin_policy.allows(self._origin(self._page_url), self._origin(url)):
            raise InterceptorError(
                "PhantomCurl fetch only permits same-origin URLs unless OriginPolicy allows the target origin"
            )
        return url

    @staticmethod
    def _format_response(response: Response, *, redirected: bool) -> dict[str, Any]:
        """Convert a ``Response`` into the bridge payload returned to JS."""
        return {
            "status": response.status_code,
            "ok": response.ok,
            "url": response.url,
            "redirected": redirected,
            "headers": {
                name: value
                for name, value in response.headers.items()
                if name.lower() != "set-cookie"
            },
            "text": response.text,
        }

    @staticmethod
    def _origin(url: str) -> str:
        """Normalize an HTTP(S) URL to ``scheme://host[:port]`` or raise ``InterceptorError``."""
        parsed = urlsplit(url)
        if parsed.scheme not in {"http", "https"} or parsed.hostname is None:
            raise InterceptorError("fetch URL must resolve to an HTTP or HTTPS origin")

        try:
            port = parsed.port
        except ValueError as error:
            raise InterceptorError("fetch URL contains an invalid port") from error

        scheme = parsed.scheme.lower()
        hostname = parsed.hostname.lower()
        host = f"[{hostname}]" if ":" in hostname else hostname
        default_port = 443 if scheme == "https" else 80
        if port in {None, default_port}:
            return f"{scheme}://{host}"
        return f"{scheme}://{host}:{port}"


class FetchInterceptor(_BaseFetchInterceptor):
    """Perform the supported subset of JavaScript ``fetch`` and XHR requests synchronously."""

    def __init__(self, session: NetworkSession, page_url: str, origin_policy: OriginPolicy) -> None:
        """Bind a fetch interceptor to one page's session, URL, and origin policy."""
        super().__init__(page_url=page_url, origin_policy=origin_policy)
        self._session = session

    def handle(self, request: Mapping[str, Any]) -> dict[str, Any]:
        """Perform one supported fetch/XHR request (handling redirects per hop)."""
        try:
            request_options, redirect_mode = self._parse_request(request)
            current_url = self._resolve_url(request_options["url"])
            current_method: str = request_options["method"]
            current_headers: dict[str, str] = dict(request_options["headers"])
            current_body: Optional[str] = request_options["data"]

            redirected = False
            redirect_count = 0

            while True:
                response = self._session.request(
                    build_request_options(
                        method=current_method,
                        url=current_url,
                        headers=current_headers,
                        data=current_body,
                        allow_redirects=False,
                    )
                )

                location = self._get_redirect_location(response)
                if location is None or redirect_mode == "manual":
                    break

                if redirect_mode == "error":
                    raise InterceptorError(
                        f"Redirect encountered for {current_url!r} while fetch redirect mode is 'error'"
                    )

                redirect_count += 1
                if redirect_count > self._MAX_REDIRECTS:
                    raise InterceptorError(
                        f"Exceeded maximum fetch redirect count ({self._MAX_REDIRECTS}) from {self._page_url!r}"
                    )

                next_url = self._resolve_url(location, base_url=current_url)
                current_method, current_body, current_headers = self._apply_redirect_transition(
                    status_code=response.status_code,
                    method=current_method,
                    body=current_body,
                    headers=current_headers,
                    previous_url=current_url,
                    next_url=next_url,
                )
                current_url = next_url
                redirected = True
        except InterceptorError as error:
            return {"error": str(error)}

        return self._format_response(response, redirected=redirected)


class AsyncFetchInterceptor(_BaseFetchInterceptor):
    """Perform the supported subset of JavaScript ``fetch`` and XHR requests asynchronously."""

    def __init__(self, session: AsyncNetworkSession, page_url: str, origin_policy: OriginPolicy) -> None:
        """Bind an async fetch interceptor to one page's session, URL, and origin policy."""
        super().__init__(page_url=page_url, origin_policy=origin_policy)
        self._session = session

    async def handle(self, request: Mapping[str, Any]) -> dict[str, Any]:
        """Perform one supported fetch/XHR request asynchronously (handling redirects per hop)."""
        try:
            request_options, redirect_mode = self._parse_request(request)
            current_url = self._resolve_url(request_options["url"])
            current_method: str = request_options["method"]
            current_headers: dict[str, str] = dict(request_options["headers"])
            current_body: Optional[str] = request_options["data"]

            redirected = False
            redirect_count = 0

            while True:
                response = await self._session.request(
                    build_request_options(
                        method=current_method,
                        url=current_url,
                        headers=current_headers,
                        data=current_body,
                        allow_redirects=False,
                    )
                )

                location = self._get_redirect_location(response)
                if location is None or redirect_mode == "manual":
                    break

                if redirect_mode == "error":
                    raise InterceptorError(
                        f"Redirect encountered for {current_url!r} while fetch redirect mode is 'error'"
                    )

                redirect_count += 1
                if redirect_count > self._MAX_REDIRECTS:
                    raise InterceptorError(
                        f"Exceeded maximum fetch redirect count ({self._MAX_REDIRECTS}) from {self._page_url!r}"
                    )

                next_url = self._resolve_url(location, base_url=current_url)
                current_method, current_body, current_headers = self._apply_redirect_transition(
                    status_code=response.status_code,
                    method=current_method,
                    body=current_body,
                    headers=current_headers,
                    previous_url=current_url,
                    next_url=next_url,
                )
                current_url = next_url
                redirected = True
        except InterceptorError as error:
            return {"error": str(error)}

        return self._format_response(response, redirected=redirected)
