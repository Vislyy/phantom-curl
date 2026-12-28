"""
phantom_curl.network.async_session
==================================

An asynchronous wrapper around ``curl_cffi.requests.AsyncSession`` that mirrors
``NetworkSession`` for non-blocking ``asyncio`` workloads with browser TLS
impersonation, shared cookies, retries, and ``StorageState`` support.
"""

from __future__ import annotations

import asyncio
from typing import Any, Optional, cast

from curl_cffi.requests import AsyncSession as CurlSession
from curl_cffi.requests.exceptions import ConnectionError, Timeout

from phantom_curl.exceptions import ConnectionRejectedError, RequestTimeoutError
from phantom_curl.models import RequestOptions, Response, RetryConfig, StealthConfig
from phantom_curl.network.base_session import _BaseNetworkSession
from phantom_curl.utils.session_utils import _to_mutable


class AsyncNetworkSession(_BaseNetworkSession):
    """Stateful asynchronous HTTP session backed by ``curl_cffi.requests.AsyncSession``.

    Supports concurrent non-blocking requests (e.g. via ``asyncio.gather``)
    while sharing a single cookie jar, TLS impersonation profile, and
    origin-scoped local storage.
    """

    def __init__(
        self,
        stealth_config: StealthConfig,
        retry_config: Optional[RetryConfig] = None,
    ) -> None:
        """Create an asynchronous network session with the given stealth and retry config."""
        super().__init__(stealth_config, retry_config)
        # curl_cffi exposes narrow Literal-based types while PhantomCurl accepts
        # user-configured browser profiles and proxy mappings at its public API.
        self._session = CurlSession(
            impersonate=cast(Any, stealth_config.impersonate),
            headers=dict(stealth_config.extra_headers),
        )

    async def close(self) -> None:
        """Close the underlying ``curl_cffi`` async session and release its resources."""
        if self._session is not None:
            await self._session.close()
            self._session = None

    async def __aenter__(self) -> AsyncNetworkSession:
        """Enter the async context manager and return this session."""
        return self

    async def __aexit__(self, exc_type: Any, exc_value: Any, traceback: Any) -> None:
        """Close the session when exiting the async context manager."""
        await self.close()

    async def _perform_request(self, options: RequestOptions, proxies: Optional[dict[str, str]]) -> Any:
        """Issue exactly one asynchronous request through ``curl_cffi``."""
        session = self._require_session()
        return await session.request(
            method=options.method,
            url=options.url,
            headers=dict(options.headers),
            params=dict(options.params) if options.params is not None else None,
            cookies=dict(options.cookies) if options.cookies is not None else None,
            data=_to_mutable(options.data),
            json=_to_mutable(options.json_body),
            timeout=options.timeout,
            allow_redirects=options.allow_redirects,
            verify=options.verify,
            proxies=proxies,
            proxy_auth=None,
        )

    async def _wait_before_retry(self, retry_config: RetryConfig, retry_number: int) -> None:
        """Sleep asynchronously for the backoff duration computed by ``retry_config``."""
        delay = retry_config.delay_for_retry(retry_number)
        if delay:
            await asyncio.sleep(delay)

    async def request(self, options: RequestOptions) -> Response:
        """Execute an asynchronous HTTP request with retry handling and return a ``Response``."""
        proxies = self._resolve_proxies(options)
        retry_config = options.retry_config or self.retry_config

        for attempt in range(1, retry_config.max_attempts + 1):
            try:
                raw_response = await self._perform_request(options, proxies)
            except ConnectionError as error:
                if attempt < retry_config.max_attempts and options.method.upper() in retry_config.allowed_methods:
                    await self._wait_before_retry(retry_config, attempt)
                    continue
                raise ConnectionRejectedError(
                    f"Failed to connect to {options.url}",
                    url=options.url,
                ) from error
            except Timeout as error:
                if attempt < retry_config.max_attempts and options.method.upper() in retry_config.allowed_methods:
                    await self._wait_before_retry(retry_config, attempt)
                    continue
                raise RequestTimeoutError(
                    f"Request to {options.url} timed out after {options.timeout} seconds",
                    timeout=options.timeout,
                    url=options.url,
                ) from error

            self._update_http_only_cookie_metadata(raw_response)
            response = self._build_response(raw_response)
            should_retry = retry_config.should_retry_status(options.method, response.status_code)
            if should_retry and attempt < retry_config.max_attempts:
                await self._wait_before_retry(retry_config, attempt)
                continue
            return response

        raise RuntimeError("Retry loop exited without a response.")
