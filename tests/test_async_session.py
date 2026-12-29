"""Tests for AsyncNetworkSession."""

from __future__ import annotations

import asyncio

import pytest

from phantom_curl.models import RetryConfig, StealthConfig
from phantom_curl.network.async_session import AsyncNetworkSession
from phantom_curl.utils.request_builder import build_request_options


@pytest.mark.asyncio
async def test_async_session_get_post_and_parallel_gather(http_server: str) -> None:
    async with AsyncNetworkSession(StealthConfig()) as session:
        get_resp, post_resp = await asyncio.gather(
            session.request(build_request_options("GET", f"{http_server}/get", params={"k": "v"})),
            session.request(build_request_options("POST", f"{http_server}/post", json={"hello": "async"})),
        )

        assert get_resp.status_code == 200
        assert get_resp.json()["args"] == {"k": "v"}
        assert post_resp.status_code == 200
        assert post_resp.json()["json"] == {"hello": "async"}


@pytest.mark.asyncio
async def test_async_session_persists_cookies_http_only_and_storage_state(http_server: str) -> None:
    async with AsyncNetworkSession(StealthConfig()) as session:
        await session.request(build_request_options("GET", f"{http_server}/set-http-only-cookie"))
        cookies_resp = await session.request(build_request_options("GET", f"{http_server}/cookies"))
        assert cookies_resp.json() == {"visible": "yes", "hidden": "no"}

        session.set_local_storage_item(http_server, "token", "abc")
        exported = session.export_storage_state()
        assert any(c.name == "hidden" and c.http_only for c in exported.cookies)

    async with AsyncNetworkSession(StealthConfig()) as restored:
        restored.import_storage_state(exported)
        assert restored.local_storage_for(http_server) == {"token": "abc"}
        cookies_resp = await restored.request(build_request_options("GET", f"{http_server}/cookies"))
        assert cookies_resp.json() == {"visible": "yes", "hidden": "no"}


@pytest.mark.asyncio
async def test_async_session_retries_flaky_status_and_handles_close(http_server: str) -> None:
    retry_config = RetryConfig(max_attempts=3, backoff_factor=0.01)
    async with AsyncNetworkSession(StealthConfig(), retry_config=retry_config) as session:
        resp = await session.request(build_request_options("GET", f"{http_server}/flaky"))
        assert resp.status_code == 200

    # Double close is safe; using a closed session raises RuntimeError.
    await session.close()
    with pytest.raises(RuntimeError, match="closed"):
        await session.request(build_request_options("GET", f"{http_server}/get"))
    with pytest.raises(RuntimeError, match="closed"):
        _ = session.cookies
