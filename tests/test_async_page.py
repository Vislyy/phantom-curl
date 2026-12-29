"""Tests for AsyncPage, AsyncElement, AsyncFetchInterceptor, and AsyncModuleProxyServer."""

from __future__ import annotations

import asyncio
from pathlib import Path
import tempfile

import pytest

import phantom_curl
from phantom_curl import (
    AsyncElement,
    AsyncPage,
    AsyncPhantomClient,
    OriginPolicy,
    StaleElementError,
    WaitTimeoutError,
)
from phantom_curl.exceptions import JSRuntimeError


def test_public_api_exports_async_page_and_element() -> None:
    assert "AsyncPage" in phantom_curl.__all__
    assert "AsyncElement" in phantom_curl.__all__
    assert phantom_curl.AsyncPage is AsyncPage
    assert phantom_curl.AsyncElement is AsyncElement


@pytest.mark.asyncio
async def test_async_page_goto_scripts_fetch_timers_and_console(http_server: str) -> None:
    async with AsyncPhantomClient() as client:
        async with client.new_page() as page:
            resp = await page.goto(f"{http_server}/page/")
            assert resp.status_code == 200
            assert page.status_code == 200
            assert page.ok is True
            assert page.is_loaded is True
            body = await page.body()
            assert body is not None
            assert await body.get_attribute("inline-ran") == "yes"
            assert await body.get_attribute("module-ran") == "yes"
            assert await body.get_attribute("external-ran") == "yes"
            assert page.script_errors == []

            # Navigate again on the same page (reusing warm Deno supervisor + proxy).
            await page.goto(f"{http_server}/fetch-page/")
            body = await page.body()
            assert body is not None
            assert await body.get_attribute("fetch-value") == "from-api"

            # Verify timers + console capture.
            await page.goto(f"{http_server}/timer-page/")
            body = await page.body()
            assert body is not None
            assert await body.get_attribute("microtask-ran") == "yes"
            assert await body.get_attribute("timeout-ran") == "yes"

            await page.evaluate("console.log('hello async'); console.warn('careful');")
            assert [(m.log_level, m.text) for m in page.console_messages] == [
                ("log", "hello async"),
                ("warn", "careful"),
            ]


@pytest.mark.asyncio
async def test_async_page_es_modules_via_asyncio_module_proxy(http_server: str) -> None:
    async with AsyncPhantomClient() as client:
        async with client.new_page() as page:
            await page.goto(f"{http_server}/module-page/")
            body = await page.body()
            assert body is not None
            assert await body.get_attribute("first-module-answer") == "42"
            assert await body.get_attribute("second-module-answer") == "42"
            assert await body.get_attribute("module-default-and-namespace") == "math:42"
            assert page.script_errors == []


@pytest.mark.asyncio
async def test_async_page_parallel_tabs_via_asyncio_gather(http_server: str) -> None:
    async with AsyncPhantomClient() as client:
        page1 = client.new_page()
        page2 = client.new_page()
        page3 = client.new_page()

        r1, r2, r3 = await asyncio.gather(
            page1.goto(f"{http_server}/page/"),
            page2.goto(f"{http_server}/fetch-page/"),
            page3.goto(f"{http_server}/module-page/"),
        )
        assert (r1.status_code, r2.status_code, r3.status_code) == (200, 200, 200)

        b1, b2, b3 = await asyncio.gather(page1.body(), page2.body(), page3.body())
        assert b1 is not None and b2 is not None and b3 is not None
        v1, v2, v3 = await asyncio.gather(
            b1.get_attribute("external-ran"),
            b2.get_attribute("fetch-value"),
            b3.get_attribute("first-module-answer"),
        )
        assert (v1, v2, v3) == ("yes", "from-api", "42")

    # Closing the client must automatically close all pages it created.
    with pytest.raises(JSRuntimeError, match="closed"):
        await page1.evaluate("1 + 1")


@pytest.mark.asyncio
async def test_async_page_element_interactions_stale_detection_and_waits(http_server: str) -> None:
    async with AsyncPhantomClient() as client:
        async with client.new_page() as page:
            await page.goto(f"{http_server}/page/")
            await page.evaluate(
                """
                document.body.innerHTML = `
                    <input id="name" type="text" value="" />
                    <button id="go">Go</button>
                    <div id="out"></div>
                `;
                document.getElementById('go').addEventListener('click', () => {
                    const val = document.getElementById('name').value;
                    setTimeout(() => {
                        const span = document.createElement('span');
                        span.id = 'done';
                        span.textContent = 'Hi ' + val;
                        document.getElementById('out').appendChild(span);
                    }, 30);
                });
                """
            )
            inp = await page.query_selector("#name")
            btn = await page.query_selector("#go")
            assert inp is not None and btn is not None

            await inp.type("Phantom")
            await btn.click()

            done = await page.wait_for_selector("#done", timeout=2.0)
            assert await done.text() == "Hi Phantom"
            assert (await done.attrs())["id"] == "done"
            assert "<span" in await done.html()

            val = await page.wait_for_function("document.querySelector('#done')?.textContent", timeout=1.0)
            assert val == "Hi Phantom"

            with pytest.raises(WaitTimeoutError):
                await page.wait_for_selector("#never-appears", timeout=0.05)

            # Navigating invalidates old AsyncElement handles.
            await page.goto(f"{http_server}/timer-page/")
            with pytest.raises(StaleElementError):
                await done.text()


@pytest.mark.asyncio
async def test_async_page_cookies_local_storage_and_save_html(http_server: str) -> None:
    async with AsyncPhantomClient(origin_policy=OriginPolicy(allow_all_origins=True)) as client:
        await client.get(f"{http_server}/set-cookie")
        async with client.new_page() as page:
            await page.goto(f"{http_server}/page/")
            assert "session_id=abc123" in await page.evaluate("document.cookie")

            await page.evaluate("document.cookie = 'from_js=777; path=/'; localStorage.setItem('k', 'v');")
            assert client.cookies["from_js"] == "777"
            assert client.export_storage_state().origins[0].local_storage == (("k", "v"),)

            with tempfile.TemporaryDirectory() as tmpdir:
                saved = await page.save_html(Path(tmpdir) / "snapshot.html")
                disk_html = saved.read_text(encoding="utf-8")
                assert f'<base href="{http_server}/page/">' in disk_html
                # Live DOM must not be mutated with <base>.
                assert "<base " not in await page.content()
