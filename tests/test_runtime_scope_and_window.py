"""Tests for window/defaultView/globalThis bridge, classic script scope, and sync inline scripts."""
from __future__ import annotations

import asyncio
from http.server import BaseHTTPRequestHandler, HTTPServer
import threading
import pytest

from phantom_curl import AsyncPhantomClient, PhantomClient, StealthConfig


class _ScopeTestHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:
        return

    def do_GET(self) -> None:
        if self.path == "/classic-scope":
            body = b"""<!DOCTYPE html>
<html>
  <head>
    <script>
      const Cart = { items: ['apple'], add(x) { this.items.push(x); } };
      let counter = 1;
      function bump() { counter += 1; }
      class Widget { constructor(n) { this.n = n; } }
      const { a, b: renamed } = { a: 10, b: 20 };
      const [first, , third] = ['x', 'y', 'z'];
      // regex + template literal noise should not confuse scanner
      const pattern = /const fake = 1;/g;
      const tpl = `let nope = ${a + renamed};`;
    </script>
    <script>
      "use strict";
      var strictVar = "from-strict";
      function strictFn() { return strictVar + ":" + counter; }
    </script>
  </head>
  <body>
    <div id="out"></div>
    <script>
      Cart.add('banana');
      bump();
      const w = new Widget(renamed + a);
      counter = counter + 5;
      bump();
      document.getElementById('out').textContent = JSON.stringify({
        items: Cart.items,
        counter,
        widgetN: w.n,
        tuple: [first, third],
        strictRes: strictFn(),
        patternOk: pattern.test('const fake = 1;'),
        tpl,
      });
    </script>
  </body>
</html>"""
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == "/window-bridge":
            body = b"""<!DOCTYPE html>
<html>
  <body>
    <div id="res"></div>
    <script>
      window.fromWindow = "win-ok";
      var fromVar = "var-ok";
      globalThis.fromGlobal = "glob-ok";
      let loadFired = false;
      addEventListener("load", () => {
        loadFired = true;
        document.getElementById("res").textContent = JSON.stringify({
          defaultViewEqWindow: document.defaultView === window,
          selfEqWindow: self === window,
          topEqWindow: window.top === window && top === window,
          parentEqWindow: window.parent === window && parent === window,
          bareFromWindow: fromWindow,
          winFromVar: window.fromVar,
          dvFromGlobal: document.defaultView.fromGlobal,
          dvHasFetch: typeof document.defaultView.fetch === "function",
          dvHasIO: typeof document.defaultView.IntersectionObserver === "function",
          hasInWindow: ("fromGlobal" in window) && ("fetch" in window),
          loadFired,
        });
      });
    </script>
  </body>
</html>"""
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == "/dynamic-inline":
            body = b"""<!DOCTYPE html>
<html>
  <body>
    <div id="log"></div>
    <script>
      window.__runs = 0;
      const s = document.createElement("script");
      s.textContent = "window.__runs += 1; window.__syncValue = 'ready'; const DynConst = 42;";
      document.head.appendChild(s);
      // Must ALREADY have executed synchronously right after appendChild!
      const immediate = window.__syncValue;
      const immediateConst = typeof DynConst === "number" ? DynConst : -1;

      // Also test DocumentFragment insertion
      const frag = document.createDocumentFragment();
      const s2 = document.createElement("script");
      s2.textContent = "window.__fragRan = true;";
      frag.appendChild(s2);
      document.body.appendChild(frag);

      // External dynamic script still loads asynchronously via Python
      const ext = document.createElement("script");
      ext.src = "/ext.js";
      document.head.appendChild(ext);

      setTimeout(() => {
        document.getElementById("log").textContent = JSON.stringify({
          immediate,
          immediateConst,
          runsAfterLoop: window.__runs,
          fragRan: Boolean(window.__fragRan),
          extRan: Boolean(window.__extRan),
        });
      }, 20);
    </script>
  </body>
</html>"""
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == "/ext.js":
            body = b"window.__extRan = true;"
            self.send_response(200)
            self.send_header("Content-Type", "application/javascript; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        self.send_response(404)
        self.end_headers()


@pytest.fixture(scope="module")
def scope_server_url() -> str:
    server = HTTPServer(("127.0.0.1", 0), _ScopeTestHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        server.server_close()


def test_classic_script_top_level_const_let_class_persist(scope_server_url: str) -> None:
    with PhantomClient(StealthConfig(impersonate="chrome")) as client:
        with client.new_page() as page:
            page.goto(f"{scope_server_url}/classic-scope")
            assert page.script_errors == []
            data = page.evaluate("JSON.parse(document.getElementById('out').textContent)")
            assert data["items"] == ["apple", "banana"]
            assert data["counter"] == 8
            assert data["widgetN"] == 30
            assert data["tuple"] == ["x", "z"]
            assert data["strictRes"] == "from-strict:8"
            assert data["patternOk"] is True
            assert data["tpl"] == "let nope = 30;"


def test_window_default_view_and_global_this_bridge(scope_server_url: str) -> None:
    with PhantomClient(StealthConfig(impersonate="chrome")) as client:
        with client.new_page() as page:
            page.goto(f"{scope_server_url}/window-bridge")
            assert page.script_errors == []
            data = page.evaluate("JSON.parse(document.getElementById('res').textContent)")
            assert data["defaultViewEqWindow"] is True
            assert data["selfEqWindow"] is True
            assert data["topEqWindow"] is True
            assert data["parentEqWindow"] is True
            assert data["bareFromWindow"] == "win-ok"
            assert data["winFromVar"] == "var-ok"
            assert data["dvFromGlobal"] == "glob-ok"
            assert data["dvHasFetch"] is True
            assert data["dvHasIO"] is True
            assert data["hasInWindow"] is True
            assert data["loadFired"] is True


def test_dynamic_inline_script_executes_synchronously_once(scope_server_url: str) -> None:
    async def _run() -> dict[str, object]:
        async with AsyncPhantomClient(StealthConfig(impersonate="chrome")) as client:
            async with client.new_page() as page:
                await page.goto(f"{scope_server_url}/dynamic-inline")
                await page.run_event_loop(timeout=0.5)
                assert page.script_errors == []
                return await page.evaluate("JSON.parse(document.getElementById('log').textContent)")

    data = asyncio.run(_run())
    assert data["immediate"] == "ready"
    assert data["immediateConst"] == 42
    assert data["runsAfterLoop"] == 1
    assert data["fragRan"] is True
    assert data["extRan"] is True
