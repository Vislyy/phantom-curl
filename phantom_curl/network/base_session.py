"""
phantom_curl.network.base_session
=================================

Shared, I/O-agnostic base class for synchronous (`NetworkSession`) and
asynchronous (`AsyncNetworkSession`) HTTP sessions backed by `curl_cffi`.
"""

from __future__ import annotations

from http.cookies import SimpleCookie
from typing import Any, Optional
from urllib.parse import urlsplit

from phantom_curl.models import (
    Cookie,
    OriginStorage,
    RequestOptions,
    Response,
    RetryConfig,
    StealthConfig,
    StorageState,
)
from phantom_curl.network.session_cookies import SessionCookies
from phantom_curl.utils.cookie import cookiejar_to_tuple
from phantom_curl.utils.session_utils import _to_http_cookie


class _BaseNetworkSession:
    """Shared state and response/storage helpers for sync and async network sessions.

    Subclasses own the underlying ``curl_cffi`` session instance (``self._session``)
    and implement request execution, retry sleeping, and closing semantics.
    """

    def __init__(
        self,
        stealth_config: StealthConfig,
        retry_config: Optional[RetryConfig] = None,
    ) -> None:
        """Initialize shared stealth, retry, cookie metadata, and local-storage state.

        Args:
            stealth_config: Browser TLS impersonation profile and default headers.
            retry_config: Policy for retrying transient failures (defaults to one attempt).
        """
        self._stealth_config = stealth_config
        self.retry_config = retry_config or RetryConfig()
        self._http_only_cookie_keys: set[tuple[str, str, str]] = set()
        self._local_storage: dict[str, dict[str, str]] = {}
        self._session: Any = None

    def _require_session(self) -> Any:
        """Return the active ``curl_cffi`` session or raise if it has been closed."""
        if self._session is None:
            raise RuntimeError(f"{type(self).__name__} is closed")
        return self._session

    @property
    def stealth_config(self) -> StealthConfig:
        """Return the immutable stealth settings used by this session."""
        return self._stealth_config

    def _build_response(self, raw_response: Any) -> Response:
        """Convert a raw ``curl_cffi`` response into a PhantomCurl ``Response``."""
        return Response(
            url=raw_response.url,
            status_code=raw_response.status_code,
            headers=raw_response.headers,
            cookies=self._extract_cookies(raw_response),
            text=raw_response.text,
            content=raw_response.content,
            elapsed=float(raw_response.elapsed.total_seconds()),
            redirect_history=tuple(r.url for r in raw_response.history),
        )

    def _update_http_only_cookie_metadata(self, raw_response: Any) -> None:
        """Preserve ``HttpOnly`` flags that ``curl_cffi`` drops on subsequent requests."""
        raw_responses = [*raw_response.history, raw_response]
        for response in raw_responses:
            hostname = urlsplit(response.url).hostname
            if hostname is None:
                continue

            for header in response.headers.get_list("set-cookie"):
                cookies = SimpleCookie()
                cookies.load(header)
                for morsel in cookies.values():
                    domain = (morsel["domain"] or hostname).lstrip(".").lower()
                    path = morsel["path"] or "/"
                    key = (morsel.key, domain, path)
                    if morsel["httponly"]:
                        self._http_only_cookie_keys.add(key)
                    else:
                        self._http_only_cookie_keys.discard(key)

    def _extract_cookies(self, raw_response: Any) -> tuple[Cookie, ...]:
        """Convert ``curl_cffi``'s internal cookie jar into immutable ``Cookie`` models."""
        return cookiejar_to_tuple(raw_response.cookies.jar, self._http_only_cookie_keys)

    def _resolve_proxies(self, options: RequestOptions) -> Optional[dict[str, str]]:
        """Convert ``RequestOptions`` proxy settings into ``curl_cffi``'s mapping format."""
        if options.proxies is not None:
            return {protocol: proxy_config.url for protocol, proxy_config in options.proxies.items()}

        if options.proxy is not None:
            proxy_url = options.proxy.url
            return {"http": proxy_url, "https": proxy_url}

        return None

    @property
    def cookies(self) -> SessionCookies:
        """Provide live, mutable access to the cookies stored in this session."""
        return SessionCookies(self._require_session(), self._http_only_cookie_keys)

    def local_storage_for(self, origin: str) -> dict[str, str]:
        """Return a copy of the local-storage entries stored for one origin."""
        return dict(self._local_storage.get(origin, {}))

    def set_local_storage_item(self, origin: str, key: str, value: str) -> None:
        """Store one string local-storage entry for an origin."""
        self._local_storage.setdefault(origin, {})[key] = value

    def remove_local_storage_item(self, origin: str, key: str) -> None:
        """Remove one local-storage entry from an origin when it exists."""
        self._local_storage.setdefault(origin, {}).pop(key, None)

    def clear_local_storage(self, origin: str) -> None:
        """Remove all local-storage entries stored for an origin."""
        self._local_storage.setdefault(origin, {}).clear()

    def export_storage_state(self) -> StorageState:
        """Return a serializable snapshot of session cookies and local storage."""
        origins: list[OriginStorage] = [
            OriginStorage(
                origin,
                tuple(entries.items()),
            )
            for origin, entries in self._local_storage.items()
        ]
        return StorageState(cookies=self.cookies.as_tuple(), origins=tuple(origins))

    def import_storage_state(self, state: StorageState, *, clear_existing: bool = True) -> None:
        """Restore cookies and origin-scoped local storage from a storage snapshot."""
        session = self._require_session()
        if clear_existing:
            session.cookies.clear()
            self._http_only_cookie_keys.clear()
            self._local_storage.clear()

        for cookie in state.cookies:
            session.cookies.jar.set_cookie(_to_http_cookie(cookie))
            if cookie.http_only:
                domain = (cookie.domain or "").lstrip(".").lower()
                self._http_only_cookie_keys.add((cookie.name, domain, cookie.path))

        for origin in state.origins:
            self._local_storage.setdefault(origin.origin, {}).update(
                {name: value for name, value in origin.local_storage}
            )
