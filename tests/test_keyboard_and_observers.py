"""Tests for Element.press() / AsyncElement.press(), KeyboardEvent, and IntersectionObserver."""

from __future__ import annotations

import pytest

from phantom_curl import AsyncPhantomClient, PhantomClient, StaleElementError


def test_element_press_dispatches_keyboard_events_and_modifiers(http_server: str) -> None:
    with PhantomClient() as client:
        page = client.new_page()
        page.goto(f"{http_server}/page/")
        page.evaluate(
            """
            window.__events = [];
            document.body.innerHTML = '<input id="box" type="text" value="ab" />';
            const box = document.getElementById('box');
            for (const type of ['keydown', 'keypress', 'keyup', 'input']) {
                box.addEventListener(type, (e) => {
                    window.__events.push({
                        type,
                        isKeyboard: e instanceof KeyboardEvent,
                        isEvent: e instanceof Event,
                        key: e.key ?? null,
                        code: e.code ?? null,
                        keyCode: e.keyCode ?? null,
                        ctrlKey: Boolean(e.ctrlKey),
                        shiftKey: Boolean(e.shiftKey),
                        altKey: Boolean(e.altKey),
                        metaKey: Boolean(e.metaKey),
                        ctrlState: typeof e.getModifierState === 'function' ? e.getModifierState('Control') : null,
                    });
                });
            }
            """
        )

        box = page.query_selector("#box")
        assert box is not None

        box.press("c")
        assert page.evaluate("document.getElementById('box').value") == "abc"
        events = page.evaluate("window.__events")
        assert [e["type"] for e in events] == ["keydown", "keypress", "input", "keyup"]
        assert events[0]["isKeyboard"] is True
        assert events[0]["isEvent"] is True
        assert events[0]["key"] == "c"
        assert events[0]["code"] == "KeyC"
        assert events[0]["keyCode"] == 67

        page.evaluate("window.__events = [];")
        box.press("Backspace")
        assert page.evaluate("document.getElementById('box').value") == "ab"
        assert [e["type"] for e in page.evaluate("window.__events")] == ["keydown", "input", "keyup"]

        page.evaluate("window.__events = [];")
        box.press("Control+Shift+A")
        combo_events = page.evaluate("window.__events")
        assert [e["type"] for e in combo_events] == ["keydown", "keyup"]
        assert combo_events[0]["key"] == "A"
        assert combo_events[0]["code"] == "KeyA"
        assert combo_events[0]["ctrlKey"] is True
        assert combo_events[0]["shiftKey"] is True
        assert combo_events[0]["ctrlState"] is True
        # Modifier shortcut must not insert text into the input.
        assert page.evaluate("document.getElementById('box').value") == "ab"

        with pytest.raises(ValueError, match="non-empty"):
            box.press("")


def test_element_press_enter_submits_get_and_post_forms_and_respects_prevent_default(http_server: str) -> None:
    with PhantomClient() as client:
        page = client.new_page()
        page.goto(f"{http_server}/page/")
        page.evaluate(
            """
            document.body.innerHTML = `
                <form id="search" action="/get" method="GET">
                    <input id="q" name="q" type="text" value="" />
                </form>
            `;
            """
        )
        inp = page.query_selector("#q")
        assert inp is not None
        inp.type("laptop")
        inp.press("Enter")

        assert page.url == f"{http_server}/get?q=laptop"
        assert '"q": "laptop"' in page.text
        with pytest.raises(StaleElementError):
            inp.press("Enter")

        # POST form submission via Enter in input
        page.goto(f"{http_server}/page/")
        page.evaluate(
            """
            document.body.innerHTML = `
                <form id="postForm" action="/api/redirect/target" method="POST">
                    <input id="item" name="item" type="text" value="phone" />
                    <button type="submit">Send</button>
                </form>
            `;
            """
        )
        item = page.query_selector("#item")
        assert item is not None
        item.press("Enter")
        assert page.url == f"{http_server}/api/redirect/target"
        assert "item=phone" in page.text

        # preventDefault() on keydown cancels Enter form submit
        page.goto(f"{http_server}/page/")
        page.evaluate(
            """
            document.body.innerHTML = `
                <form action="/get" method="GET">
                    <input id="blocked" name="q" type="text" value="stay" />
                </form>
            `;
            document.getElementById('blocked').addEventListener('keydown', (e) => {
                if (e.key === 'Enter') e.preventDefault();
            });
            """
        )
        blocked = page.query_selector("#blocked")
        assert blocked is not None
        blocked.press("Enter")
        assert page.url == f"{http_server}/page/"


def test_element_press_activates_buttons_links_and_textarea_newline(http_server: str) -> None:
    with PhantomClient() as client:
        page = client.new_page()
        page.goto(f"{http_server}/page/")
        page.evaluate(
            """
            window.__clicks = 0;
            document.body.innerHTML = `
                <button id="btn" type="button">Hit</button>
                <textarea id="ta">line1</textarea>
                <a id="lnk" href="/timer-page/">Next</a>
            `;
            document.getElementById('btn').addEventListener('click', () => { window.__clicks += 1; });
            """
        )

        btn = page.query_selector("#btn")
        ta = page.query_selector("#ta")
        lnk = page.query_selector("#lnk")
        assert btn is not None and ta is not None and lnk is not None

        btn.press("Enter")
        btn.press("Space")
        assert page.evaluate("window.__clicks") == 2

        ta.press("Enter")
        assert page.evaluate("document.getElementById('ta').value") == "line1\n"

        lnk.press("Enter")
        assert page.url == f"{http_server}/timer-page/"


@pytest.mark.asyncio
async def test_async_element_press_enter_submits_form(http_server: str) -> None:
    async with AsyncPhantomClient() as client:
        async with client.new_page() as page:
            await page.goto(f"{http_server}/page/")
            await page.evaluate(
                """
                document.body.innerHTML = `
                    <form action="/get" method="GET">
                        <input id="q" name="query" type="text" value="" />
                    </form>
                `;
                """
            )
            inp = await page.query_selector("#q")
            assert inp is not None
            await inp.type("async-search")
            await inp.press("Enter")
            assert page.url == f"{http_server}/get?query=async-search"
            assert '"query": "async-search"' in await page.text()


def test_intersection_observer_delivers_viewport_entries_and_honors_unobserve_disconnect(http_server: str) -> None:
    with PhantomClient() as client:
        page = client.new_page()
        page.goto(f"{http_server}/page/")
        page.evaluate(
            """
            window.__seen = [];
            document.body.innerHTML = `
                <div id="visible-card">Card</div>
                <div id="hidden-card" hidden>Hidden</div>
                <div id="cancelled-card">Cancelled</div>
                <div id="records-card">Records</div>
            `;

            const io = new IntersectionObserver((entries) => {
                for (const entry of entries) {
                    window.__seen.push({
                        id: entry.target.id,
                        isIntersecting: entry.isIntersecting,
                        ratio: entry.intersectionRatio,
                        width: entry.boundingClientRect.width,
                        rootWidth: entry.rootBounds.width,
                    });
                    if (entry.isIntersecting && entry.target.id === 'visible-card') {
                        const badge = document.createElement('span');
                        badge.id = 'lazy-loaded';
                        badge.textContent = 'Loaded!';
                        entry.target.appendChild(badge);
                    }
                }
            });

            io.observe(document.getElementById('visible-card'));
            io.observe(document.getElementById('hidden-card'));
            const cancelled = document.getElementById('cancelled-card');
            io.observe(cancelled);
            io.unobserve(cancelled);

            // Disconnect cancels delivery before flush runs
            window.__disconnectedFired = false;
            const io2 = new IntersectionObserver(() => { window.__disconnectedFired = true; });
            io2.observe(document.getElementById('visible-card'));
            io2.disconnect();

            // takeRecords() synchronously drains queued entries
            const io3 = new IntersectionObserver(() => {});
            io3.observe(document.getElementById('records-card'));
            window.__takenCount = io3.takeRecords().length;
            window.__takenSecondCount = io3.takeRecords().length;
            """
        )

        badge = page.wait_for_selector("#lazy-loaded", timeout=1.0)
        assert badge.text == "Loaded!"

        seen = page.evaluate("window.__seen")
        by_id = {item["id"]: item for item in seen}
        assert set(by_id.keys()) == {"visible-card", "hidden-card"}
        assert by_id["visible-card"]["isIntersecting"] is True
        assert by_id["visible-card"]["ratio"] == 1
        assert by_id["visible-card"]["width"] > 0
        assert by_id["visible-card"]["rootWidth"] == 1920
        assert by_id["hidden-card"]["isIntersecting"] is False
        assert by_id["hidden-card"]["ratio"] == 0
        assert page.evaluate("window.__disconnectedFired") is False
        assert page.evaluate("window.__takenCount") == 1
        assert page.evaluate("window.__takenSecondCount") == 0


def test_nextjs_performance_measure_clarity_element_from_point_and_idle_callback(http_server: str) -> None:
    with PhantomClient() as client:
        page = client.new_page()
        page.goto(f"{http_server}/page/")
        result = page.evaluate(
            """
            (() => {
                performance.mark('hydration-end');
                const m1 = performance.measure('Next.js-before-hydration', 'navigationStart', 'hydration-end');
                const m2 = performance.measure('Next.js-opt', { start: 'navigationStart', end: 'hydration-end' });
                const pt = document.elementFromPoint(10, 20);
                const pts = document.elementsFromPoint(10, 20);
                window.__idleRan = false;
                requestIdleCallback((deadline) => {
                    window.__idleRan = deadline.didTimeout === false && deadline.timeRemaining() > 0;
                });
                return {
                    m1Name: m1?.name ?? null,
                    m2Name: m2?.name ?? null,
                    ptIsNull: pt === null,
                    ptsLen: Array.isArray(pts) ? pts.length : -1,
                };
            })()
            """
        )
        assert result == {"m1Name": "Next.js-before-hydration", "m2Name": "Next.js-opt", "ptIsNull": True, "ptsLen": 0}
        assert page.evaluate("window.__idleRan") is True


def test_importmap_resolves_bare_and_prefix_specifiers_in_sync_page(http_server: str) -> None:
    with PhantomClient() as client:
        page = client.new_page()
        page.goto(f"{http_server}/importmap-page/")
        assert page.body is not None
        assert page.body.get_attribute("importmap-answer") == "42:42"
        assert page.script_errors == []


@pytest.mark.asyncio
async def test_importmap_resolves_bare_and_prefix_specifiers_in_async_page(http_server: str) -> None:
    async with AsyncPhantomClient() as client:
        async with client.new_page() as page:
            await page.goto(f"{http_server}/importmap-page/")
            body = await page.body()
            assert body is not None
            assert await body.get_attribute("importmap-answer") == "42:42"
            assert page.script_errors == []

