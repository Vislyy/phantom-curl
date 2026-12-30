"""Tests for upgraded XMLHttpRequest (addEventListener, responseType, body types) and fetch ReadableStream."""

from __future__ import annotations

import pytest

from phantom_curl import AsyncPhantomClient, PhantomClient


def test_xhr_add_event_listener_response_type_json_and_body_types(http_server: str) -> None:
    with PhantomClient() as client:
        page = client.new_page()
        page.goto(f"{http_server}/page/")
        page.evaluate(
            """
            window.__xhrOut = null;
            const events = [];

            const xhr1 = new XMLHttpRequest();
            xhr1.responseType = 'json';
            xhr1.upload.addEventListener('progress', () => {});
            xhr1.addEventListener('loadstart', () => events.push('loadstart'));
            xhr1.addEventListener('load', () => events.push('load'));
            xhr1.addEventListener('loadend', () => {
                events.push('loadend');

                // Second XHR: POST with URLSearchParams + FormData + Uint8Array
                const xhr2 = new XMLHttpRequest();
                xhr2.responseType = 'json';
                xhr2.open('POST', '/api/redirect/target');
                xhr2.addEventListener('load', () => {
                    const xhr3 = new XMLHttpRequest();
                    xhr3.responseType = 'arraybuffer';
                    xhr3.open('POST', '/api/redirect/target');
                    xhr3.addEventListener('load', () => {
                        window.__xhrOut = {
                            events,
                            val1: xhr1.response?.value ?? null,
                            statusText1: xhr1.statusText,
                            body2: xhr2.response?.body ?? null,
                            ct2: xhr2.response?.content_type ?? null,
                            abLen3: xhr3.response instanceof ArrayBuffer ? xhr3.response.byteLength : -1,
                        };
                    });
                    xhr3.send(new TextEncoder().encode('bytes=ok'));
                });
                const params = new URLSearchParams({ a: '1', b: 'two' });
                xhr2.send(params);
            }, { once: true });
            xhr1.open('GET', '/api/value');
            xhr1.send();
            """
        )

        out = page.wait_for_function("window.__xhrOut", timeout=2.0)
        assert out["events"] == ["loadstart", "load", "loadend"]
        assert out["val1"] == "from-api"
        assert out["statusText1"] == "OK"
        assert out["body2"] == "a=1&b=two"
        assert "application/x-www-form-urlencoded" in out["ct2"]
        assert out["abLen3"] > 0


@pytest.mark.asyncio
async def test_fetch_response_body_readable_stream_and_xhr_blob_body(http_server: str) -> None:
    async with AsyncPhantomClient() as client:
        async with client.new_page() as page:
            await page.goto(f"{http_server}/page/")
            await page.evaluate(
                """
                window.__streamOut = null;
                (async () => {
                    const res = await fetch('/api/value');
                    const reader = res.body.getReader();
                    const chunks = [];
                    while (true) {
                        const { value, done } = await reader.read();
                        if (done) break;
                        chunks.push(new TextDecoder().decode(value));
                    }
                    const parsed = JSON.parse(chunks.join(''));

                    const blobRes = await new Promise((resolve) => {
                        const xhr = new XMLHttpRequest();
                        xhr.responseType = 'json';
                        xhr.open('POST', '/api/redirect/target');
                        xhr.addEventListener('load', () => resolve(xhr.response));
                        xhr.send(new Blob(['blob-payload'], { type: 'text/plain' }));
                    });

                    window.__streamOut = {
                        streamVal: parsed.value,
                        responseType: res.type,
                        blobBody: blobRes?.body ?? null,
                    };
                })();
                """
            )
            out = await page.wait_for_function("window.__streamOut", timeout=2.0)
            assert out == {
                "streamVal": "from-api",
                "responseType": "basic",
                "blobBody": "blob-payload",
            }
