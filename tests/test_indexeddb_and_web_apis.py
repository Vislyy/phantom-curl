"""Tests for Wave 2 browser APIs: IndexedDB, CacheStorage, CookieStore, Locks, XPath, Forms, and DOM fixes."""
from __future__ import annotations

import asyncio
from http.server import BaseHTTPRequestHandler, HTTPServer
import threading
import pytest

from phantom_curl import AsyncPhantomClient, PhantomClient, StealthConfig


class _Wave2Handler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:
        return

    def do_GET(self) -> None:
        if self.path == "/indexeddb":
            body = b"""<!DOCTYPE html>
<html>
  <body>
    <div id="out"></div>
    <script>
      const out = { upgraded: null, dupRejected: false, cursorIds: [], txCompleted: false };
      const openReq = indexedDB.open("phantom-db", 1);
      openReq.onupgradeneeded = (e) => {
        out.upgraded = { oldVersion: e.oldVersion, newVersion: e.newVersion };
        const db = e.target.result;
        const store = db.createObjectStore("users", { keyPath: "id", autoIncrement: true });
        store.createIndex("by_role", "role", { unique: false });
      };
      openReq.onsuccess = (e) => {
        const db = e.target.result;
        const tx = db.transaction("users", "readwrite");
        const store = tx.objectStore("users");
        store.put({ name: "Alice", role: "admin" });
        store.put({ name: "Bob", role: "member" });
        store.put({ name: "Carol", role: "admin" });
        const dup = store.add({ id: 1, name: "Dup", role: "guest" });
        dup.onerror = () => { out.dupRejected = true; };

        tx.oncomplete = () => {
          out.txCompleted = true;
          const rtx = db.transaction("users", "readonly");
          const rstore = rtx.objectStore("users");
          const idx = rstore.index("by_role");

          const allReq = rstore.getAll();
          const adminsReq = idx.getAll("admin");
          const rangeReq = rstore.getAll(IDBKeyRange.bound(2, 3));
          const countReq = rstore.count();

          const cursorReq = rstore.openCursor(null, "prev");
          cursorReq.onsuccess = (ce) => {
            const cursor = ce.target.result;
            if (cursor) {
              out.cursorIds.push(cursor.key);
              cursor.continue();
            }
          };

          rtx.oncomplete = () => {
            indexedDB.databases().then((dbs) => {
              const delReq = indexedDB.deleteDatabase("phantom-db");
              delReq.onsuccess = () => {
                indexedDB.databases().then((dbsAfter) => {
                  out.allNames = allReq.result.map((u) => u.name);
                  out.adminNames = adminsReq.result.map((u) => u.name);
                  out.rangeIds = rangeReq.result.map((u) => u.id);
                  out.count = countReq.result;
                  out.dbsBefore = dbs;
                  out.dbsAfter = dbsAfter;
                  out.storeNames = Array.from(db.objectStoreNames);
                  out.hasUsersStore = db.objectStoreNames.contains("users");
                  document.getElementById("out").textContent = JSON.stringify(out);
                });
              };
            });
          };
        };
      };
    </script>
  </body>
</html>"""
            self._send_html(body)
            return

        if self.path == "/web-storage-and-dom":
            body = b"""<!DOCTYPE html>
<html>
  <body>
    <form id="f">
      <label for="age">Age</label>
      <input id="age" name="age" type="number" step="5" value="20" />
      <select id="sel" name="color">
        <option value="red">Red</option>
        <option value="blue" selected>Blue</option>
      </select>
      <button type="submit" name="go">Send</button>
    </form>
    <img id="pic" width="120" height="80" alt="demo" />
    <div id="pop" popover="auto" data-hx="1">Popup</div>
    <div id="edit" contenteditable="true">Editable</div>
    <div id="out"></div>
    <script>
      const form = document.getElementById("f");
      const age = document.getElementById("age");
      const sel = document.getElementById("sel");
      const pic = document.getElementById("pic");
      const pop = document.getElementById("pop");
      const edit = document.getElementById("edit");

      // Constructable DOM nodes (Preact/Fresh compatibility)
      const txtNode = new Text("hello");
      const cmtNode = new Comment("note");
      const fragNode = new DocumentFragment();
      fragNode.appendChild(txtNode);

      // Legacy initEvent / initCustomEvent (Alpine/Livewire compatibility)
      const legacyEv = document.createEvent("Event");
      legacyEv.initEvent("legacy-go", true, true);
      let legacyFired = false;
      pop.addEventListener("legacy-go", () => { legacyFired = true; });
      pop.dispatchEvent(legacyEv);

      // XPathEvaluator + document.evaluate (HTMX compatibility)
      const xpRes = new XPathEvaluator().evaluate(".//*[@data-hx]", document.body);
      const xpFirst = xpRes.iterateNext();
      const docXp = document.evaluate("//button", document.body);

      // Form elements, control .form, valueAsNumber, stepUp, select.selectedIndex
      age.stepUp(2);
      const ageNum = age.valueAsNumber;
      age.indeterminate = true;
      const selIdxBefore = sel.selectedIndex;
      sel.selectedIndex = 0;
      const selIdxAfter = sel.selectedIndex;

      // Popover, inert, setHTMLUnsafe, Document.parseHTMLUnsafe
      pop.inert = true;
      pop.showPopover();
      const popToggledOff = pop.togglePopover();
      const parsedUnsafe = Document.parseHTMLUnsafe("<p id='u'>ok</p>");

      // reportError must fire window error event without crashing worker
      let reportedMsg = null;
      window.addEventListener("error", (e) => { reportedMsg = e.message; });
      reportError(new Error("non-fatal-check"));

      // Relative Request URL resolution
      const relReq = new Request("/api/items");

      // DOMPoint & DOMQuad
      const quad = DOMQuad.fromRect({ x: 5, y: 10, width: 40, height: 20 });
      const bounds = quad.getBounds();

      Promise.all([
        caches.open("v1").then(async (cache) => {
          await cache.put("/hello", new Response("world"));
          const hit = await caches.match("/hello");
          const text = await hit.text();
          const hasV1 = await caches.has("v1");
          await caches.delete("v1");
          return { text, hasV1 };
        }),
        cookieStore.set("theme", "dark").then(() => cookieStore.get("theme")).then(async (got) => {
          const all = await cookieStore.getAll();
          await cookieStore.delete("theme");
          return { got, allLen: all.length };
        }),
        navigator.locks.request("auth-lock", async (lock) => ({ name: lock.name, mode: lock.mode })),
        navigator.storage.estimate(),
        navigator.serviceWorker.ready,
        navigator.getBattery(),
        pic.decode().then(() => true),
      ]).then(([cacheRes, cookieRes, lockRes, storageEst, swReg, battery, decoded]) => {
        document.getElementById("out").textContent = JSON.stringify({
          txtOk: txtNode instanceof Text && txtNode.textContent === "hello",
          cmtOk: cmtNode instanceof Comment && cmtNode.data === "note",
          fragOk: fragNode instanceof DocumentFragment,
          legacyFired,
          xpId: xpFirst ? xpFirst.id : null,
          docXpCount: docXp.snapshotLength,
          formLen: form.length,
          formElemAge: form.elements.age === age,
          formElemNamed: form.elements.namedItem("color") === sel,
          ageFormMatch: age.form === form,
          ageLabelsCount: age.labels.length,
          ageNum,
          ageIndet: age.indeterminate,
          selIdxBefore,
          selIdxAfter,
          picComplete: pic.complete,
          picNat: [pic.naturalWidth, pic.naturalHeight],
          picDecoded: decoded,
          scriptSupportsModule: HTMLScriptElement.supports("module"),
          scriptSupportsImportmap: HTMLScriptElement.supports("importmap"),
          popInert: pop.inert,
          popAttr: pop.popover,
          popToggledOff,
          isEditable: edit.isContentEditable,
          parsedUnsafeText: parsedUnsafe.getElementById("u").textContent,
          reportedMsg,
          noSetImmediate: typeof setImmediate === "undefined",
          relReqUrl: relReq.url,
          quadBounds: { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height },
          cacheRes,
          cookieRes,
          lockRes,
          storageQuotaOk: storageEst.quota > 0,
          swScope: swReg.scope,
          batteryLevel: battery.level,
          pluginsCount: navigator.plugins.length,
          mimeTypesCount: navigator.mimeTypes.length,
          chromePresent: typeof window.chrome === "object" && window.chrome.app.isInstalled === false,
          voicesCount: window.speechSynthesis.getVoices().length,
          docSelectionOk: document.getSelection().toString() === "",
        });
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
def wave2_server_url() -> str:
    server = HTTPServer(("127.0.0.1", 0), _Wave2Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        server.server_close()


def test_indexeddb_full_crud_indexes_ranges_and_cursors(wave2_server_url: str) -> None:
    with PhantomClient(StealthConfig(impersonate="chrome")) as client:
        with client.new_page() as page:
            page.goto(f"{wave2_server_url}/indexeddb")
            page.run_event_loop(timeout=0.5)
            assert page.script_errors == []
            data = page.evaluate("JSON.parse(document.getElementById('out').textContent)")
            assert data["upgraded"] == {"oldVersion": 0, "newVersion": 1}
            assert data["dupRejected"] is True
            assert data["txCompleted"] is True
            assert data["allNames"] == ["Alice", "Bob", "Carol"]
            assert data["adminNames"] == ["Alice", "Carol"]
            assert data["rangeIds"] == [2, 3]
            assert data["count"] == 3
            assert data["cursorIds"] == [3, 2, 1]
            assert data["dbsBefore"] == [{"name": "phantom-db", "version": 1}]
            assert data["dbsAfter"] == []
            assert data["storeNames"] == ["users"]
            assert data["hasUsersStore"] is True


def test_cache_storage_cookie_store_locks_xpath_forms_and_dom_wave2(wave2_server_url: str) -> None:
    async def _run() -> dict[str, object]:
        async with AsyncPhantomClient(StealthConfig(impersonate="chrome")) as client:
            async with client.new_page() as page:
                await page.goto(f"{wave2_server_url}/web-storage-and-dom")
                await page.run_event_loop(timeout=0.5)
                assert page.script_errors == []
                return await page.evaluate("JSON.parse(document.getElementById('out').textContent)")

    data = asyncio.run(_run())
    assert data["txtOk"] is True
    assert data["cmtOk"] is True
    assert data["fragOk"] is True
    assert data["legacyFired"] is True
    assert data["xpId"] == "pop"
    assert data["docXpCount"] == 1
    assert data["formLen"] == 3
    assert data["formElemAge"] is True
    assert data["formElemNamed"] is True
    assert data["ageFormMatch"] is True
    assert data["ageLabelsCount"] == 1
    assert data["ageNum"] == 30
    assert data["ageIndet"] is True
    assert data["selIdxBefore"] == 1
    assert data["selIdxAfter"] == 0
    assert data["picComplete"] is True
    assert data["picNat"] == [120, 80]
    assert data["picDecoded"] is True
    assert data["scriptSupportsModule"] is True
    assert data["scriptSupportsImportmap"] is True
    assert data["popInert"] is True
    assert data["popAttr"] == "auto"
    assert data["popToggledOff"] is False
    assert data["isEditable"] is True
    assert data["parsedUnsafeText"] == "ok"
    assert data["reportedMsg"] == "non-fatal-check"
    assert data["noSetImmediate"] is True
    assert str(data["relReqUrl"]).endswith("/api/items")
    assert data["quadBounds"] == {"x": 5, "y": 10, "w": 40, "h": 20}
    assert data["cacheRes"] == {"text": "world", "hasV1": True}
    assert data["cookieRes"]["got"] == {"name": "theme", "value": "dark"}
    assert data["cookieRes"]["allLen"] == 1
    assert data["lockRes"] == {"name": "auth-lock", "mode": "exclusive"}
    assert data["storageQuotaOk"] is True
    assert data["swScope"] == "/"
    assert data["batteryLevel"] == 1
    assert data["pluginsCount"] >= 3
    assert data["mimeTypesCount"] >= 1
    assert data["chromePresent"] is True
    assert data["voicesCount"] == 0
    assert data["docSelectionOk"] is True


def test_document_collections_table_dom_css_houdini_and_navigator_wave3(
    wave2_server_url: str,
) -> None:
    with PhantomClient(StealthConfig(impersonate="chrome")) as client:
        with client.new_page() as page:
            page.goto(f"{wave2_server_url}/web-storage-and-dom")
            page.run_event_loop(timeout=0.3)
            result = page.evaluate(
                """
                (() => {
                    const tbl = document.createElement("table");
                    const r0 = tbl.insertRow();
                    const c0 = r0.insertCell();
                    c0.textContent = "A";
                    const c1 = r0.insertCell();
                    c1.textContent = "B";
                    const r1 = tbl.insertRow();
                    r1.insertCell().textContent = "C";
                    document.body.appendChild(tbl);
                    const rowCountBefore = tbl.rows.length;
                    const cellCountBefore = r0.cells.length;
                    const r1Idx = r1.rowIndex;
                    r0.deleteCell(0);
                    tbl.deleteRow(1);

                    CSS.registerProperty({ name: "--brand", syntax: "<color>", inherits: true, initialValue: "#000" });

                    let geoErrCode = null;
                    navigator.geolocation.getCurrentPosition(() => {}, (e) => { geoErrCode = e.code; });

                    return {
                        scriptsCount: document.scripts.length,
                        formsCount: document.forms.length,
                        imagesCount: document.images.length,
                        rowCountBefore,
                        rowCountAfter: tbl.rows.length,
                        cellCountBefore,
                        cellCountAfter: r0.cells.length,
                        remainingCellText: r0.cells[0].textContent,
                        r1Idx,
                        geoErrCode,
                        vibrateRes: navigator.vibrate(100),
                        gamepadsLen: navigator.getGamepads().length,
                        canShareRes: navigator.canShare({ title: "x" }),
                        product: navigator.product,
                    };
                })()
                """
            )
            assert page.script_errors == []
            assert result["scriptsCount"] >= 1
            assert result["formsCount"] == 1
            assert result["imagesCount"] == 1
            assert result["rowCountBefore"] == 2
            assert result["rowCountAfter"] == 1
            assert result["cellCountBefore"] == 2
            assert result["cellCountAfter"] == 1
            assert result["remainingCellText"] == "B"
            assert result["r1Idx"] == 1
            assert result["geoErrCode"] == 1
            assert result["vibrateRes"] is False
            assert result["gamepadsLen"] == 0
            assert result["canShareRes"] is False
            assert result["product"] == "Gecko"

