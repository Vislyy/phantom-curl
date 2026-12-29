"""Tests for AsyncPhantomClient."""

from __future__ import annotations

import asyncio

import pytest

import phantom_curl
from phantom_curl import (
    AsyncPhantomClient,
    OriginPolicy,
    ProxyConfig,
    RetryConfig,
    StealthConfig,
    StorageState,
)
from phantom_curl.models import OriginStorage, RequestOptions, Response


def test_public_api_exports_async_client() -> None:
    assert "AsyncPhantomClient" in phantom_curl.__all__
    assert phantom_curl.AsyncPhantomClient is AsyncPhantomClient


@pytest.mark.asyncio
async def test_async_client_get_post_and_parallel_gather(http_server: str) -> None:
    async with AsyncPhantomClient(
        StealthConfig(extra_headers={"X-Client": "async-phantom"}),
    ) as client:
        get_resp, post_resp, generic_resp = await asyncio.gather(
            client.get(f"{http_server}/get", params={"page": "1"}),
            client.post(f"{http_server}/post", json={"nested": {"a": [1, 2]}}),
            client.request("GET", f"{http_server}/get", params={"via": "request"}),
        )

        assert get_resp.status_code == 200
        assert get_resp.json()["args"] == {"page": "1"}
        assert post_resp.status_code == 200
        assert post_resp.json()["json"] == {"nested": {"a": [1, 2]}}
        assert generic_resp.status_code == 200
        assert generic_resp.json()["args"] == {"via": "request"}


@pytest.mark.asyncio
async def test_async_client_persists_cookies_and_storage_state(http_server: str) -> None:
    async with AsyncPhantomClient() as client:
        await client.get(f"{http_server}/set-cookie")
        assert client.cookies["session_id"] == "abc123"
        client._session.set_local_storage_item(http_server, "theme", "dark")

        exported = client.export_storage_state()

    async with AsyncPhantomClient() as restored:
        restored.import_storage_state(exported)
        cookies_resp = await restored.get(f"{http_server}/cookies")
        assert cookies_resp.json() == {"session_id": "abc123"}
        assert restored._session.local_storage_for(http_server) == {"theme": "dark"}

        # Merging with clear_existing=False keeps existing origins and adds new ones.
        extra = StorageState(
            origins=(OriginStorage(origin="https://other.test", local_storage=(("k", "v"),)),),
        )
        restored.import_storage_state(extra, clear_existing=False)
        assert restored._session.local_storage_for(http_server) == {"theme": "dark"}
        assert restored._session.local_storage_for("https://other.test") == {"k": "v"}


@pytest.mark.asyncio
async def test_async_client_retry_overrides_do_not_mutate_client_policy(http_server: str) -> None:
    default_retry = RetryConfig(max_attempts=1, backoff_factor=0.01)
    async with AsyncPhantomClient(retry_config=default_retry) as client:
        resp = await client.get(f"{http_server}/flaky", max_attempts=3)
        assert resp.status_code == 200
        # Client default retry policy must remain untouched.
        assert client.retry_config.max_attempts == 1

        override = RetryConfig(max_attempts=3, backoff_factor=0.0)
        resp_override = await client.get(f"{http_server}/flaky-override", retry_config=override)
        assert resp_override.status_code == 200
        assert client.retry_config is default_retry


@pytest.mark.asyncio
async def test_async_client_all_http_methods_forward_options_and_proxies(monkeypatch) -> None:
    captured: list[RequestOptions] = []

    async def fake_request(options: RequestOptions) -> Response:
        captured.append(options)
        return Response(
            url=options.url,
            status_code=200,
            headers={},
            cookies=(),
            text="ok",
            content=b"ok",
            elapsed=0.01,
        )

    async with AsyncPhantomClient(
        origin_policy=OriginPolicy(allow_all_origins=True),
        retry_config=RetryConfig(max_attempts=2, backoff_factor=0.5),
    ) as client:
        monkeypatch.setattr(client._session, "request", fake_request)

        await client.get("https://example.test/g", proxy="http://127.0.0.1:8080", max_attempts=4)
        await client.head("https://example.test/h")
        await client.options("https://example.test/o")
        await client.post("https://example.test/p", data="x=1")
        await client.put("https://example.test/u", json={"u": 1})
        await client.patch("https://example.test/pa", data="p=1")
        await client.delete("https://example.test/d")

    assert [opt.method for opt in captured] == ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
    assert captured[0].proxy == ProxyConfig(host="127.0.0.1", port=8080, scheme="http")
    assert captured[0].retry_config is not None
    assert captured[0].retry_config.max_attempts == 4
    assert captured[0].retry_config.backoff_factor == 0.5
    assert [opt.allow_redirects for opt in captured[:3]] == [True, True, True]
    assert [opt.allow_redirects for opt in captured[3:]] == [False, False, False, False]


@pytest.mark.asyncio
async def test_async_client_close_is_idempotent_and_rejects_further_requests(http_server: str) -> None:
    client = AsyncPhantomClient()
    await client.close()
    await client.close()

    with pytest.raises(RuntimeError, match="closed"):
        await client.get(f"{http_server}/get")
