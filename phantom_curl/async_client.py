"""
phantom_curl.async_client
=========================

Asynchronous facade of the PhantomCurl library — ``AsyncPhantomClient``.
Provides an ``asyncio``-native, ``httpx``/``requests``-style API backed by
``AsyncNetworkSession`` (``curl_cffi.requests.AsyncSession``) for concurrent
TLS-impersonated HTTP requests with shared cookies, retries, and storage state.
"""

from __future__ import annotations

from dataclasses import replace
from typing import Any, Mapping, Optional, Union
import weakref

from phantom_curl.async_page import AsyncPage
from phantom_curl.models import (
    OriginPolicy,
    ProxyConfig,
    Response,
    RetryConfig,
    StealthConfig,
    StorageState,
)
from phantom_curl.network.async_session import AsyncNetworkSession
from phantom_curl.network.session_cookies import SessionCookies
from phantom_curl.utils.request_builder import build_request_options


class AsyncPhantomClient:
    """Asynchronous entry point of the PhantomCurl library.

    Mirrors ``PhantomClient`` for ``asyncio`` applications, allowing concurrent
    HTTP requests (e.g. via ``asyncio.gather``) while sharing a single TLS
    impersonation profile, cookie jar, and origin-scoped storage state.

    Example:
        >>> async with AsyncPhantomClient() as client:
        ...     response = await client.get("https://example.com")
        ...     print(response.status_code)
    """

    def __init__(
        self,
        stealth_config: Optional[StealthConfig] = None,
        retry_config: Optional[RetryConfig] = None,
        origin_policy: Optional[OriginPolicy] = None,
    ) -> None:
        """Create a new ``AsyncPhantomClient``.

        Args:
            stealth_config: Browser TLS impersonation profile and default headers.
                Defaults to ``StealthConfig()``.
            retry_config: Default retry policy for transient network failures.
                Defaults to a single attempt.
            origin_policy: Cross-origin policy retained for async page bridges.
                Defaults to same-origin only.
        """
        self.stealth_config = stealth_config or StealthConfig()
        self.retry_config = retry_config or RetryConfig()
        self.origin_policy = origin_policy or OriginPolicy()

        self._session = AsyncNetworkSession(
            stealth_config=self.stealth_config,
            retry_config=self.retry_config,
        )
        self._pages: weakref.WeakSet[AsyncPage] = weakref.WeakSet()

    async def close(self) -> None:
        """Close all active async pages and the underlying asynchronous network session."""
        for page in list(self._pages):
            await page.close()
        self._pages.clear()
        await self._session.close()

    async def __aenter__(self) -> AsyncPhantomClient:
        """Enter the async context manager and return this client."""
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        """Close the client when exiting the ``async with`` block."""
        await self.close()

    def _resolve_retry_config(
        self,
        max_attempts: Optional[int],
        retry_config: Optional[RetryConfig],
    ) -> Optional[RetryConfig]:
        """Apply a per-request attempt limit without mutating the client's retry policy."""
        if max_attempts is None:
            return retry_config
        return replace(retry_config or self.retry_config, max_attempts=max_attempts)

    async def request(
        self,
        method: str,
        url: str,
        *,
        params: Optional[Mapping[str, Any]] = None,
        data: Optional[Any] = None,
        json: Optional[Any] = None,
        headers: Optional[Mapping[str, str]] = None,
        cookies: Optional[Mapping[str, str]] = None,
        timeout: float = 30.0,
        allow_redirects: bool = True,
        verify: bool = True,
        proxy: Union[ProxyConfig, str, None] = None,
        proxies: Optional[Mapping[str, Union[ProxyConfig, str]]] = None,
        max_attempts: Optional[int] = None,
        retry_config: Optional[RetryConfig] = None,
    ) -> Response:
        """Perform an asynchronous HTTP request with the given method and options."""
        resolved_retry = self._resolve_retry_config(max_attempts, retry_config)
        options = build_request_options(
            method=method.upper(),
            url=url,
            headers=headers or {},
            params=params or {},
            cookies=cookies or {},
            data=data,
            json=json,
            timeout=timeout,
            allow_redirects=allow_redirects,
            verify=verify,
            proxy=proxy,
            proxies=proxies,
            retry_config=resolved_retry,
        )
        return await self._session.request(options)

    async def get(
        self,
        url: str,
        params: Optional[Mapping[str, Any]] = None,
        headers: Optional[Mapping[str, str]] = None,
        cookies: Optional[Mapping[str, str]] = None,
        timeout: float = 30.0,
        allow_redirects: bool = True,
        verify: bool = True,
        proxy: Union[ProxyConfig, str, None] = None,
        proxies: Optional[Mapping[str, Union[ProxyConfig, str]]] = None,
        max_attempts: Optional[int] = None,
        retry_config: Optional[RetryConfig] = None,
    ) -> Response:
        """Perform an asynchronous HTTP GET request."""
        return await self.request(
            "GET",
            url,
            params=params,
            headers=headers,
            cookies=cookies,
            timeout=timeout,
            allow_redirects=allow_redirects,
            verify=verify,
            proxy=proxy,
            proxies=proxies,
            max_attempts=max_attempts,
            retry_config=retry_config,
        )

    async def head(
        self,
        url: str,
        params: Optional[Mapping[str, Any]] = None,
        headers: Optional[Mapping[str, str]] = None,
        cookies: Optional[Mapping[str, str]] = None,
        timeout: float = 30.0,
        allow_redirects: bool = True,
        verify: bool = True,
        proxy: Union[ProxyConfig, str, None] = None,
        proxies: Optional[Mapping[str, Union[ProxyConfig, str]]] = None,
        max_attempts: Optional[int] = None,
        retry_config: Optional[RetryConfig] = None,
    ) -> Response:
        """Perform an asynchronous HTTP HEAD request."""
        return await self.request(
            "HEAD",
            url,
            params=params,
            headers=headers,
            cookies=cookies,
            timeout=timeout,
            allow_redirects=allow_redirects,
            verify=verify,
            proxy=proxy,
            proxies=proxies,
            max_attempts=max_attempts,
            retry_config=retry_config,
        )

    async def options(
        self,
        url: str,
        params: Optional[Mapping[str, Any]] = None,
        headers: Optional[Mapping[str, str]] = None,
        cookies: Optional[Mapping[str, str]] = None,
        timeout: float = 30.0,
        allow_redirects: bool = True,
        verify: bool = True,
        proxy: Union[ProxyConfig, str, None] = None,
        proxies: Optional[Mapping[str, Union[ProxyConfig, str]]] = None,
        max_attempts: Optional[int] = None,
        retry_config: Optional[RetryConfig] = None,
    ) -> Response:
        """Perform an asynchronous HTTP OPTIONS request."""
        return await self.request(
            "OPTIONS",
            url,
            params=params,
            headers=headers,
            cookies=cookies,
            timeout=timeout,
            allow_redirects=allow_redirects,
            verify=verify,
            proxy=proxy,
            proxies=proxies,
            max_attempts=max_attempts,
            retry_config=retry_config,
        )

    async def post(
        self,
        url: str,
        data: Optional[Any] = None,
        json: Optional[Any] = None,
        headers: Optional[Mapping[str, str]] = None,
        cookies: Optional[Mapping[str, str]] = None,
        timeout: float = 30.0,
        allow_redirects: bool = False,
        verify: bool = True,
        proxy: Union[ProxyConfig, str, None] = None,
        proxies: Optional[Mapping[str, Union[ProxyConfig, str]]] = None,
        max_attempts: Optional[int] = None,
        retry_config: Optional[RetryConfig] = None,
    ) -> Response:
        """Perform an asynchronous HTTP POST request."""
        return await self.request(
            "POST",
            url,
            data=data,
            json=json,
            headers=headers,
            cookies=cookies,
            timeout=timeout,
            allow_redirects=allow_redirects,
            verify=verify,
            proxy=proxy,
            proxies=proxies,
            max_attempts=max_attempts,
            retry_config=retry_config,
        )

    async def put(
        self,
        url: str,
        data: Optional[Any] = None,
        json: Optional[Any] = None,
        headers: Optional[Mapping[str, str]] = None,
        cookies: Optional[Mapping[str, str]] = None,
        timeout: float = 30.0,
        allow_redirects: bool = False,
        verify: bool = True,
        proxy: Union[ProxyConfig, str, None] = None,
        proxies: Optional[Mapping[str, Union[ProxyConfig, str]]] = None,
        max_attempts: Optional[int] = None,
        retry_config: Optional[RetryConfig] = None,
    ) -> Response:
        """Perform an asynchronous HTTP PUT request."""
        return await self.request(
            "PUT",
            url,
            data=data,
            json=json,
            headers=headers,
            cookies=cookies,
            timeout=timeout,
            allow_redirects=allow_redirects,
            verify=verify,
            proxy=proxy,
            proxies=proxies,
            max_attempts=max_attempts,
            retry_config=retry_config,
        )

    async def patch(
        self,
        url: str,
        data: Optional[Any] = None,
        json: Optional[Any] = None,
        headers: Optional[Mapping[str, str]] = None,
        cookies: Optional[Mapping[str, str]] = None,
        timeout: float = 30.0,
        allow_redirects: bool = False,
        verify: bool = True,
        proxy: Union[ProxyConfig, str, None] = None,
        proxies: Optional[Mapping[str, Union[ProxyConfig, str]]] = None,
        max_attempts: Optional[int] = None,
        retry_config: Optional[RetryConfig] = None,
    ) -> Response:
        """Perform an asynchronous HTTP PATCH request."""
        return await self.request(
            "PATCH",
            url,
            data=data,
            json=json,
            headers=headers,
            cookies=cookies,
            timeout=timeout,
            allow_redirects=allow_redirects,
            verify=verify,
            proxy=proxy,
            proxies=proxies,
            max_attempts=max_attempts,
            retry_config=retry_config,
        )

    async def delete(
        self,
        url: str,
        headers: Optional[Mapping[str, str]] = None,
        cookies: Optional[Mapping[str, str]] = None,
        timeout: float = 30.0,
        allow_redirects: bool = False,
        verify: bool = True,
        proxy: Union[ProxyConfig, str, None] = None,
        proxies: Optional[Mapping[str, Union[ProxyConfig, str]]] = None,
        max_attempts: Optional[int] = None,
        retry_config: Optional[RetryConfig] = None,
    ) -> Response:
        """Perform an asynchronous HTTP DELETE request."""
        return await self.request(
            "DELETE",
            url,
            headers=headers,
            cookies=cookies,
            timeout=timeout,
            allow_redirects=allow_redirects,
            verify=verify,
            proxy=proxy,
            proxies=proxies,
            max_attempts=max_attempts,
            retry_config=retry_config,
        )

    @property
    def cookies(self) -> SessionCookies:
        """Provide live, mutable access to the cookies stored in this client's session."""
        return self._session.cookies

    def export_storage_state(self) -> StorageState:
        """Return a JSON-serializable snapshot of cookies and local storage."""
        return self._session.export_storage_state()

    def import_storage_state(self, state: StorageState, *, clear_existing: bool = True) -> None:
        """Restore cookies and local storage from a previously exported snapshot."""
        self._session.import_storage_state(state, clear_existing=clear_existing)

    def new_page(self) -> AsyncPage:
        """Create a new :class:`AsyncPage` sharing this client's session and cookies."""
        page = AsyncPage(session=self._session, origin_policy=self.origin_policy)
        self._pages.add(page)
        return page
