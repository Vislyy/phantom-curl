"""Comprehensive tests for extended browser and Web API polyfills in the Deno runtime."""
from __future__ import annotations

import asyncio
from http.server import BaseHTTPRequestHandler, HTTPServer
import threading
import pytest

from phantom_curl import AsyncPhantomClient, PhantomClient, StealthConfig


class _PolyfillHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:
        return

    def do_GET(self) -> None:
        if self.path == "/events":
            body = b"""<!DOCTYPE html>
<html>
  <body>
    <div id="out"></div>
    <script>
      const seen = [];
      document.addEventListener("readystatechange", () => seen.push("rs:" + document.readyState));
      window.onload = () => seen.push("onload");
      window.addEventListener("pageshow", (e) => seen.push("pageshow:" + Boolean(e.persisted)));
      window.onhashchange = (e) => seen.push("hash:" + e.oldURL.split("#")[1] + "->" + e.newURL.split("#")[1]);
      window.onmessage = (e) => seen.push("msg:" + JSON.stringify(e.data));

      const evs = {
        hasOnHashChange: "onhashchange" in window,
        hasOnPopState: "onpopstate" in window,
        mouse: new MouseEvent("click", { clientX: 42, button: 2, ctrlKey: true }),
        pointer: new PointerEvent("pointerdown", { pointerId: 7, pointerType: "pen" }),
        wheel: new WheelEvent("wheel", { deltaY: 120 }),
        focus: new FocusEvent("focus"),
        input: new InputEvent("input", { data: "a", inputType: "insertText" }),
        submit: new SubmitEvent("submit"),
        storage: new StorageEvent("storage", { key: "k", newValue: "v" }),
        error: new ErrorEvent("error", { message: "oops", lineno: 3 }),
        anim: new AnimationEvent("animationend", { animationName: "fade" }),
        trans: new TransitionEvent("transitionend", { propertyName: "opacity" }),
        legacyMouse: document.createEvent("MouseEvents"),
      };
      evs.legacyMouse.initMouseEvent("click", true, true, window, 1, 0, 0, 15, 25);

      location.hash = "#/step1";
      location.hash = "#/step2";
      window.postMessage({ ping: 1 }, "*");

      setTimeout(() => {
        document.getElementById("out").textContent = JSON.stringify({
          seen,
          hasOnHashChange: evs.hasOnHashChange,
          hasOnPopState: evs.hasOnPopState,
          mouseX: evs.mouse.clientX,
          mouseCtrl: evs.mouse.getModifierState("Control"),
          pointerType: evs.pointer.pointerType,
          wheelY: evs.wheel.deltaY,
          inputData: evs.input.data,
          storageKey: evs.storage.key,
          errorLine: evs.error.lineno,
          animName: evs.anim.animationName,
          transProp: evs.trans.propertyName,
          legacyX: evs.legacyMouse.clientX,
          finalHash: location.hash,
        });
      }, 20);
    </script>
  </body>
</html>"""
            self._send_html(body)
            return

        if self.path == "/traversal":
            body = b"""<!DOCTYPE html>
<html>
  <body>
    <div id="root"><!----><!--ngh=d1--><p class="keep">one</p><div class="skip"><span class="keep">two</span></div><!--ngh=d2--><!----></div>
    <div id="range-host"><em>a</em><b>b</b><i>c</i></div>
    <div id="out"></div>
    <script>
      const root = document.getElementById("root");
      const it = document.createNodeIterator(root, NodeFilter.SHOW_COMMENT, {
        acceptNode(node) {
          return node.data && node.data.startsWith("ngh=")
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_SKIP;
        },
      });
      const nghComments = [];
      let n;
      while ((n = it.nextNode())) {
        nghComments.push(n.data);
      }

      const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, (el) => {
        if (el.className === "skip") return NodeFilter.FILTER_REJECT;
        return el.className === "keep" ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      });
      const kept = [];
      while (tw.nextNode()) {
        kept.push(tw.currentNode.textContent);
      }

      const range = document.createRange();
      const frag = range.createContextualFragment("<span id='frag-el'>hello</span>");
      document.body.appendChild(frag);

      const host = document.getElementById("range-host");
      range.setStart(host, 1);
      range.setEnd(host, 2);
      const extracted = range.extractContents();

      document.getElementById("out").textContent = JSON.stringify({
        nghComments,
        kept,
        fragText: document.getElementById("frag-el").textContent,
        extractedTag: extracted.firstChild.tagName,
        remainingHostTags: Array.from(host.children).map((c) => c.tagName),
      });
    </script>
  </body>
</html>"""
            self._send_html(body)
            return

        if self.path == "/layout-and-shims":
            body = b"""<!DOCTYPE html>
<html>
  <head>
    <style>body { color: black; }</style>
  </head>
  <body>
    <div id="box" style="width: 320px; height: 140px; top: 10px; left: 20px;">box</div>
    <div id="hidden-box" hidden>secret</div>
    <canvas id="cv" width="200" height="100"></canvas>
    <video id="vid"></video>
    <dialog id="dlg">Hi</dialog>
    <svg id="svg"><text>abc</text></svg>
    <form id="f">
      <input id="email" type="email" required value="bad-email" />
      <input id="name" type="text" value="alice" />
    </form>
    <iframe id="fr" srcdoc="<html><body><p id='inner'>from-iframe</p></body></html>"></iframe>
    <div id="out"></div>
    <script>
      const box = document.getElementById("box");
      const hiddenBox = document.getElementById("hidden-box");
      const rect = box.getBoundingClientRect();
      box.scrollTo({ left: 15, top: 45 });
      box.scrollBy(5, 10);

      let focusEvents = [];
      const nameInput = document.getElementById("name");
      nameInput.addEventListener("focus", () => focusEvents.push("focus"));
      nameInput.addEventListener("blur", () => focusEvents.push("blur"));
      nameInput.focus();
      const activeId = document.activeElement.id;
      nameInput.blur();

      let resized = null;
      const ro = new ResizeObserver((entries) => {
        resized = {
          width: entries[0].contentRect.width,
          height: entries[0].contentRect.height,
          inlineSize: entries[0].borderBoxSize[0].inlineSize,
        };
      });
      ro.observe(box);

      let bcReceived = null;
      const bc1 = new BroadcastChannel("sync-room");
      const bc2 = new BroadcastChannel("sync-room");
      bc2.onmessage = (e) => { bcReceived = e.data; };
      bc1.postMessage({ ok: true, count: 3 });

      const cv = document.getElementById("cv");
      const ctx2d = cv.getContext("2d");
      const measured = ctx2d.measureText("hello").width;
      const gl = cv.getContext("webgl");
      const glVendor = gl.getParameter(gl.VENDOR);
      const dataUrl = cv.toDataURL();

      const vid = document.getElementById("vid");
      const canMp4 = vid.canPlayType("video/mp4");

      const dlg = document.getElementById("dlg");
      let dlgClosed = false;
      dlg.addEventListener("close", () => { dlgClosed = true; });
      dlg.showModal();
      const dlgWasOpen = dlg.open;
      dlg.close("confirmed");

      const form = document.getElementById("f");
      const email = document.getElementById("email");
      const invalidBefore = form.checkValidity();
      email.value = "user@example.com";
      const validAfter = form.checkValidity();
      email.setCustomValidity("taken");
      const customInvalid = email.validity.customError && !email.checkValidity();
      email.setCustomValidity("");

      const sheet = new CSSStyleSheet();
      sheet.replaceSync(".a { color: red; }");
      document.adoptedStyleSheets = [sheet];

      const po = new PerformanceObserver(() => {});
      po.observe({ entryTypes: ["navigation"] });
      const navEntries = performance.getEntriesByType("navigation");

      const fr = document.getElementById("fr");
      const iframeText = fr.contentDocument.getElementById("inner").textContent;
      let iframeMsg = null;
      fr.contentWindow.addEventListener("message", (e) => { iframeMsg = e.data; });
      fr.contentWindow.postMessage("hello-child", "*");

      const anim = box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100 });

      Promise.all([
        document.fonts.ready,
        anim.finished,
        navigator.clipboard.writeText("copied").then(() => navigator.clipboard.readText()),
        navigator.permissions.query({ name: "notifications" }),
        navigator.userAgentData.getHighEntropyValues(["platformVersion"]),
      ]).then(([, , clip, perm, uaHigh]) => {
        setTimeout(() => {
          document.getElementById("out").textContent = JSON.stringify({
            rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
            docClientW: document.documentElement.clientWidth,
            boxOffsetW: box.offsetWidth,
            boxScroll: [box.scrollLeft, box.scrollTop],
            hiddenVis: hiddenBox.checkVisibility(),
            boxVis: box.checkVisibility(),
            activeId,
            focusEvents,
            hasFocus: document.hasFocus(),
            visState: document.visibilityState,
            resized,
            bcReceived,
            measured,
            glVendor,
            dataUrlPrefix: dataUrl.slice(0, 22),
            canMp4,
            dlgWasOpen,
            dlgOpenAfter: dlg.open,
            dlgReturn: dlg.returnValue,
            dlgClosed,
            svgBBoxW: document.getElementById("svg").getBBox().width,
            invalidBefore,
            validAfter,
            customInvalid,
            styleSheetsCount: document.styleSheets.length,
            adoptedCount: document.adoptedStyleSheets.length,
            navEntryType: navEntries[0]?.entryType,
            iframeText,
            iframeMsg,
            clip,
            permState: perm.state,
            uaPlatform: uaHigh.platform,
            beaconOk: navigator.sendBeacon("/collect", "x=1"),
            vpWidth: window.visualViewport.width,
            orientation: screen.orientation.type,
            scrollRestoration: history.scrollRestoration,
          });
        }, 30);
      });
    </script>
  </body>
</html>"""
            self._send_html(body)
            return

        self.send_response(404)
        self.end_headers()

    def _send_html(self, body: bytes) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


@pytest.fixture(scope="module")
def polyfill_server_url() -> str:
    server = HTTPServer(("127.0.0.1", 0), _PolyfillHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        server.server_close()


def test_w3c_event_constructors_window_on_handlers_and_hashchange(polyfill_server_url: str) -> None:
    with PhantomClient(StealthConfig(impersonate="chrome")) as client:
        with client.new_page() as page:
            page.goto(f"{polyfill_server_url}/events")
            page.run_event_loop(timeout=0.5)
            assert page.script_errors == []
            data = page.evaluate("JSON.parse(document.getElementById('out').textContent)")
            assert data["hasOnHashChange"] is True
            assert data["hasOnPopState"] is True
            assert data["mouseX"] == 42
            assert data["mouseCtrl"] is True
            assert data["pointerType"] == "pen"
            assert data["wheelY"] == 120
            assert data["inputData"] == "a"
            assert data["storageKey"] == "k"
            assert data["errorLine"] == 3
            assert data["animName"] == "fade"
            assert data["transProp"] == "opacity"
            assert data["legacyX"] == 15
            assert data["finalHash"] == "#/step2"
            assert "rs:interactive" in data["seen"]
            assert "rs:complete" in data["seen"]
            assert "onload" in data["seen"]
            assert "pageshow:false" in data["seen"]
            assert "hash:/step1->/step2" in data["seen"]
            assert 'msg:{"ping":1}' in data["seen"]


def test_node_iterator_tree_walker_filters_and_range(polyfill_server_url: str) -> None:
    with PhantomClient(StealthConfig(impersonate="chrome")) as client:
        with client.new_page() as page:
            page.goto(f"{polyfill_server_url}/traversal")
            assert page.script_errors == []
            data = page.evaluate("JSON.parse(document.getElementById('out').textContent)")
            assert data["nghComments"] == ["ngh=d1", "ngh=d2"]
            assert data["kept"] == ["one"]
            assert data["fragText"] == "hello"
            assert data["extractedTag"] == "B"
            assert data["remainingHostTags"] == ["EM", "I"]


def test_layout_resize_observer_canvas_dialog_validation_iframe_and_web_shims(
    polyfill_server_url: str,
) -> None:
    async def _run() -> dict[str, object]:
        async with AsyncPhantomClient(StealthConfig(impersonate="chrome")) as client:
            async with client.new_page() as page:
                await page.goto(f"{polyfill_server_url}/layout-and-shims")
                await page.run_event_loop(timeout=0.5)
                assert page.script_errors == []
                return await page.evaluate("JSON.parse(document.getElementById('out').textContent)")

    data = asyncio.run(_run())
    assert data["rect"] == {"x": 20, "y": 10, "w": 320, "h": 140}
    assert data["docClientW"] == 1920
    assert data["boxOffsetW"] == 320
    assert data["boxScroll"] == [20, 55]
    assert data["hiddenVis"] is False
    assert data["boxVis"] is True
    assert data["activeId"] == "name"
    assert data["focusEvents"] == ["focus", "blur"]
    assert data["hasFocus"] is True
    assert data["visState"] == "visible"
    assert data["resized"] == {"width": 320, "height": 140, "inlineSize": 320}
    assert data["bcReceived"] == {"ok": True, "count": 3}
    assert data["measured"] == 40
    assert "Google" in str(data["glVendor"])
    assert data["dataUrlPrefix"] == "data:image/png;base64,"
    assert data["canMp4"] == "probably"
    assert data["dlgWasOpen"] is True
    assert data["dlgOpenAfter"] is False
    assert data["dlgReturn"] == "confirmed"
    assert data["dlgClosed"] is True
    assert data["svgBBoxW"] > 0
    assert data["invalidBefore"] is False
    assert data["validAfter"] is True
    assert data["customInvalid"] is True
    assert data["styleSheetsCount"] == 1
    assert data["adoptedCount"] == 1
    assert data["navEntryType"] == "navigation"
    assert data["iframeText"] == "from-iframe"
    assert data["iframeMsg"] == "hello-child"
    assert data["clip"] == "copied"
    assert data["permState"] == "prompt"
    assert data["uaPlatform"] == "Windows"
    assert data["beaconOk"] is True
    assert data["vpWidth"] == 1920
    assert data["orientation"] == "landscape-primary"
    assert data["scrollRestoration"] == "auto"


def test_extended_dom_constructors_pseudo_classes_domain_and_event_safety(
    polyfill_server_url: str,
) -> None:
    with PhantomClient(StealthConfig(impersonate="chrome")) as client:
        with client.new_page() as page:
            page.goto(f"{polyfill_server_url}/traversal")
            result = page.evaluate(
                """
                (() => {
                    // Subclassing EventTarget must work seamlessly with CustomEvent.
                    class Bus extends EventTarget {}
                    const bus = new Bus();
                    let busPayload = null;
                    bus.addEventListener("ping", (e) => { busPayload = e.detail; });
                    bus.dispatchEvent(new CustomEvent("ping", { detail: "pong" }));

                    // Null/undefined listeners must be ignored silently per DOM spec.
                    window.addEventListener("load", null);
                    window.addEventListener("custom-safe", undefined);
                    document.body.addEventListener("click", null);
                    document.body.dispatchEvent(new Event("click"));

                    // document.getElementsByName
                    const inp = document.createElement("input");
                    inp.setAttribute("name", "user_email");
                    document.body.appendChild(inp);

                    // Unsupported interactive pseudo-classes must not throw.
                    location.hash = "#range-host";
                    const targetEl = document.querySelector(":target");
                    const hoverEl = document.querySelector(":hover");
                    const hoverAll = document.querySelectorAll(":popover-open");
                    const targetMatches = targetEl ? targetEl.matches(":target") : false;
                    const hoverMatches = document.body.matches(":hover");

                    return {
                        busPayload,
                        noProcess: typeof process === "undefined",
                        noDeno: typeof Deno === "undefined",
                        hasTemplateCtor: typeof HTMLTemplateElement === "function",
                        hasCanvasCtor: typeof HTMLCanvasElement === "function",
                        hasIframeCtor: typeof HTMLIFrameElement === "function",
                        hasShadowRootCtor: typeof ShadowRoot === "function",
                        hasTokenListCtor: typeof DOMTokenList === "function",
                        domain: document.domain,
                        byNameCount: document.getElementsByName("user_email").length,
                        targetId: targetEl ? targetEl.id : null,
                        targetMatches,
                        hoverEl,
                        hoverAllLen: hoverAll.length,
                        hoverMatches,
                    };
                })()
                """
            )
            assert page.script_errors == []
            assert result["busPayload"] == "pong"
            assert result["noProcess"] is True
            assert result["noDeno"] is True
            assert result["hasTemplateCtor"] is True
            assert result["hasCanvasCtor"] is True
            assert result["hasIframeCtor"] is True
            assert result["hasShadowRootCtor"] is True
            assert result["hasTokenListCtor"] is True
            assert result["domain"] == "127.0.0.1"
            assert result["byNameCount"] == 1
            assert result["targetId"] == "range-host"
            assert result["targetMatches"] is True
            assert result["hoverEl"] is None
            assert result["hoverAllLen"] == 0
            assert result["hoverMatches"] is False

