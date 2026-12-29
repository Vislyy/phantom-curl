"""
phantom_curl.network.session
============================

A thin synchronous wrapper around ``curl_cffi.requests.Session`` that translates
PhantomCurl's data models (``RequestOptions``, ``Response``, ``Cookie``) into
HTTP calls with TLS/JA3 fingerprint impersonation.
"""

from __future__ import annotations

import time
from typing import Any, Optional, cast

from curl_cffi.requests import Session as CurlSession
from curl_cffi.requests.exceptions import ConnectionError, Timeout

from phantom_curl.exceptions import ConnectionRejectedError, RequestTimeoutError
from phantom_curl.models import RequestOptions, Response, RetryConfig, StealthConfig
from phantom_curl.network.base_session import _BaseNetworkSession
from phantom_curl.utils.session_utils import _to_mutable


class NetworkSession(_BaseNetworkSession):
    """Stateful synchronous HTTP session backed by ``curl_cffi.requests.Session``.

    Keeps a single underlying ``curl_cffi`` session alive across requests so
    cookies, TLS settings, and origin-scoped local storage persist just like
    a browser session.
    """

    def __init__(
        self,
        stealth_config: StealthConfig,
        retry_config: Optional[RetryConfig] = None,
    ) -> None:
        """Create a synchronous network session with the given stealth and retry config."""
        super().__init__(stealth_config, retry_config)
        # curl_cffi exposes narrow Literal-based types while PhantomCurl accepts
        # user-configured browser profiles and proxy mappings at its public API.
        self._session = CurlSession(
            impersonate=cast(Any, stealth_config.impersonate),
            headers=dict(stealth_config.extra_headers),
        )

    def close(self) -> None:
        """Close the underlying ``curl_cffi`` session and release its resources."""
        if self._session is not None:
            self._session.close()
            self._session = None

    def __enter__(self) -> NetworkSession:
        """Enter the context manager and return this session."""
        return self

    def __exit__(self, exc_type: Any, exc_value: Any, traceback: Any) -> None:
        """Close the session when exiting the context manager."""
        self.close()

    def _perform_request(self, options: RequestOptions, proxies: Optional[dict[str, str]]) -> Any:
        """Issue exactly one synchronous request through ``curl_cffi``."""
        session = self._require_session()
        return session.request(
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

    def _wait_before_retry(self, retry_config: RetryConfig, retry_number: int) -> None:
        """Block for the backoff duration computed by ``retry_config``."""
        delay = retry_config.delay_for_retry(retry_number)
        if delay:
            time.sleep(delay)

    def request(self, options: RequestOptions) -> Response:
        """Execute an HTTP request with retry handling and return a ``Response``."""
        proxies = self._resolve_proxies(options)
        retry_config = options.retry_config or self.retry_config

        for attempt in range(1, retry_config.max_attempts + 1):
            try:
                raw_response = self._perform_request(options, proxies)
            except ConnectionError as error:
                if attempt < retry_config.max_attempts and options.method.upper() in retry_config.allowed_methods:
                    self._wait_before_retry(retry_config, attempt)
                    continue
                raise ConnectionRejectedError(
                    f"Failed to connect to {options.url}",
                    url=options.url,
                ) from error
            except Timeout as error:
                if attempt < retry_config.max_attempts and options.method.upper() in retry_config.allowed_methods:
                    self._wait_before_retry(retry_config, attempt)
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
                self._wait_before_retry(retry_config, attempt)
                continue
            return response

        raise RuntimeError("Retry loop exited without a response.")
