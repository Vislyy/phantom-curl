"""Tests for Deno DOM integration via Linkedom."""
from phantom_curl.engine.deno_context import DenoContext


def test_init_dom_basic():
    """Test that DOM can be initialized from HTML."""
    ctx = DenoContext()
    try:
        html = "<html><body><h1>Test</h1></body></html>"
        ctx.init_dom(html, "https://example.com")

        # Check that document exists
        result = ctx.eval("typeof document")
        assert result == "object"

        # Check that window exists
        result = ctx.eval("typeof window")
        assert result == "object"
    finally:
        ctx.close()


def test_dom_query_selector():
    """Test DOM querySelector functionality."""
    ctx = DenoContext()
    try:
        html = '<html><body><h1 id="title">Hello World</h1></body></html>'
        ctx.init_dom(html, "https://example.com")

        # Query selector
        result = ctx.eval('document.querySelector("#title").textContent')
        assert result == "Hello World"
    finally:
        ctx.close()


def test_dom_multiple_elements():
    """Test querying multiple elements."""
    ctx = DenoContext()
    try:
        html = """
        <html>
        <body>
            <div class="item">Item 1</div>
            <div class="item">Item 2</div>
            <div class="item">Item 3</div>
        </body>
        </html>
        """
        ctx.init_dom(html, "https://example.com")

        result = ctx.eval('document.querySelectorAll(".item").length')
        assert result == 3
    finally:
        ctx.close()


def test_dom_manipulation():
    """Test DOM manipulation."""
    ctx = DenoContext()
    try:
        html = '<html><body><div id="container"></div></body></html>'
        ctx.init_dom(html, "https://example.com")

        # Add element
        ctx.eval('''
            const div = document.createElement("p");
            div.textContent = "New paragraph";
            document.querySelector("#container").appendChild(div);
        ''')

        result = ctx.eval('document.querySelector("#container p").textContent')
        assert result == "New paragraph"
    finally:
        ctx.close()


def test_dom_with_url():
    """Test that document.URL is set correctly."""
    ctx = DenoContext()
    try:
        html = "<html><body>Test</body></html>"
        ctx.init_dom(html, "https://example.com/test")

        result = ctx.eval("document.URL")
        assert "example.com" in result
    finally:
        ctx.close()


def test_dom_document_write_and_writeln():
    """Test that document.write/writeln insert HTML relative to current script or body."""
    with DenoContext() as ctx:
        html = '<html><body><script id="s1"></script></body></html>'
        ctx.init_dom(html, "https://example.com")

        script_handle = ctx.call("dom.querySelector", "#s1")
        ctx.call("dom.setCurrentScript", script_handle, True)
        ctx.eval("document.write('<p id=\"written\">Inline write</p>');")
        ctx.call("dom.setCurrentScript", None, False)
        ctx.eval("document.writeln('<span id=\"after\">After load</span>');")

        assert ctx.eval("document.querySelector('#written').textContent") == "Inline write"
        assert ctx.eval("document.querySelector('#after').textContent") == "After load"


def test_dom_exposes_browser_navigator_and_screen():
    """Test that Deno does not leak a Deno user-agent and exposes screen metrics."""
    with DenoContext() as ctx:
        ctx.init_dom("<html><body></body></html>", "https://example.com")

        ua = ctx.eval("navigator.userAgent")
        assert isinstance(ua, str)
        assert "Deno" not in ua
        assert "Chrome" in ua
        assert ctx.eval("navigator.webdriver") is False
        assert ctx.eval("window.screen.width") == 1920
        assert ctx.eval("window.innerWidth") == 1920


def test_dom_serialize_preserves_doctype():
    """Test that serializeDocument preserves DOCTYPE when present and omits it when absent."""
    with DenoContext() as ctx:
        ctx.init_dom(
            "<!DOCTYPE html><html><body><h1>With Doctype</h1></body></html>",
            "https://example.com",
        )
        serialized_with = ctx.call("dom.serialize")
        assert serialized_with.startswith("<!DOCTYPE html>\n<html")
        assert "<h1>With Doctype</h1>" in serialized_with

        ctx.reset()
        ctx.init_dom(
            "<html><body><h1>Without Doctype</h1></body></html>",
            "https://example.com",
        )
        serialized_without = ctx.call("dom.serialize")
        assert serialized_without.startswith("<html")
        assert "<!DOCTYPE" not in serialized_without


def test_dom_exposes_dom_constructors_and_window_parity():
    """Test that Linkedom DOM globals and browser APIs are exposed on both globalThis and window."""
    with DenoContext() as ctx:
        ctx.init_dom("<!DOCTYPE html><html><body><div id='box'>hi</div></body></html>", "https://example.com")

        result = ctx.eval(
            """
            (() => {
                const box = document.getElementById('box');
                const parser = new DOMParser();
                const parsed = parser.parseFromString('<p id="p">ok</p>', 'text/html');
                const serialized = new XMLSerializer().serializeToString(box);
                return {
                    isElement: box instanceof Element && box instanceof HTMLElement && box instanceof Node,
                    nodeConstant: Node.ELEMENT_NODE,
                    nodeFilterConstant: NodeFilter.SHOW_ELEMENT,
                    hasMutationObserver: typeof MutationObserver === 'function',
                    parsedText: parsed.querySelector('#p').textContent,
                    serialized,
                    imageParity: window.Image === Image,
                    matchMediaParity: window.matchMedia === matchMedia,
                    computedStyleParity: window.getComputedStyle === getComputedStyle,
                    rafParity: window.requestAnimationFrame === requestAnimationFrame,
                    cssParity: window.CSS === CSS,
                };
            })()
            """
        )

        assert result["isElement"] is True
        assert result["nodeConstant"] == 1
        assert result["nodeFilterConstant"] == 1
        assert result["hasMutationObserver"] is True
        assert result["parsedText"] == "ok"
        assert 'id="box"' in result["serialized"]
        assert result["imageParity"] is True
        assert result["matchMediaParity"] is True
        assert result["computedStyleParity"] is True
        assert result["rafParity"] is True
        assert result["cssParity"] is True


def test_dom_match_media_and_computed_style():
    """Test matchMedia query evaluation and getComputedStyle inline + default values."""
    with DenoContext() as ctx:
        ctx.init_dom(
            """
            <!DOCTYPE html>
            <html>
              <body>
                <div id="styled" style="display: flex; background-color: rgb(1, 2, 3); opacity: 0.5;">x</div>
                <span id="inline">y</span>
                <div id="hidden" hidden>z</div>
              </body>
            </html>
            """,
            "https://example.com",
        )

        result = ctx.eval(
            """
            (() => {
                const styled = getComputedStyle(document.getElementById('styled'));
                const inline = getComputedStyle(document.getElementById('inline'));
                const hidden = getComputedStyle(document.getElementById('hidden'));
                const mql = window.matchMedia('(min-width: 1024px) and (prefers-color-scheme: light)');
                const cb = () => {};
                mql.addEventListener('change', cb);
                mql.removeEventListener('change', cb);
                return {
                    minWidthOk: mql.matches,
                    maxWidthSmall: matchMedia('(max-width: 768px)').matches,
                    darkMode: matchMedia('(prefers-color-scheme: dark)').matches,
                    notPrint: matchMedia('not print').matches,
                    orQuery: matchMedia('(max-width: 500px), (orientation: landscape)').matches,
                    styledDisplay: styled.display,
                    styledBgCamel: styled.backgroundColor,
                    styledBgProp: styled.getPropertyValue('background-color'),
                    styledOpacity: styled.opacity,
                    inlineDisplay: inline.display,
                    inlineVisibility: inline.visibility,
                    hiddenDisplay: hidden.display,
                };
            })()
            """
        )

        assert result["minWidthOk"] is True
        assert result["maxWidthSmall"] is False
        assert result["darkMode"] is False
        assert result["notPrint"] is True
        assert result["orQuery"] is True
        assert result["styledDisplay"] == "flex"
        assert result["styledBgCamel"] == "rgb(1, 2, 3)"
        assert result["styledBgProp"] == "rgb(1, 2, 3)"
        assert result["styledOpacity"] == "0.5"
        assert result["inlineDisplay"] == "inline"
        assert result["inlineVisibility"] == "visible"
        assert result["hiddenDisplay"] == "none"


def test_dom_observers_scroll_css_and_dialogs():
    """Test IntersectionObserver, ResizeObserver, CSS.escape, scrolling, selection, and dialog stubs."""
    with DenoContext() as ctx:
        ctx.init_dom("<!DOCTYPE html><html><body><div id='a'>hello</div></body></html>", "https://example.com")

        result = ctx.eval(
            """
            (() => {
                const el = document.getElementById('a');
                const io = new IntersectionObserver(() => {}, { rootMargin: '10px', threshold: [0, 0.5, 1] });
                io.observe(el);
                const records = io.takeRecords();
                io.unobserve(el);
                io.disconnect();

                const ro = new ResizeObserver(() => {});
                ro.observe(el);
                ro.unobserve(el);
                ro.disconnect();

                el.scrollIntoView({ behavior: 'smooth' });
                window.scrollTo({ left: 100, top: 250 });
                window.scrollBy(20, -50);

                return {
                    ioMargin: io.rootMargin,
                    ioThresholds: io.thresholds,
                    ioRecords: records,
                    scrollX: window.scrollX,
                    scrollY: window.scrollY,
                    pageYOffset: window.pageYOffset,
                    escaped: CSS.escape('123:foo.bar'),
                    supports: CSS.supports('display', 'grid'),
                    selectionText: window.getSelection().toString(),
                    confirmRes: window.confirm('ok?'),
                    promptRes: window.prompt('name?'),
                };
            })()
            """
        )

        assert result["ioMargin"] == "10px"
        assert result["ioThresholds"] == [0, 0.5, 1]
        assert len(result["ioRecords"]) == 1
        assert result["ioRecords"][0]["isIntersecting"] is True
        assert result["ioRecords"][0]["intersectionRatio"] == 1
        assert result["scrollX"] == 120
        assert result["scrollY"] == 200
        assert result["pageYOffset"] == 200
        assert result["escaped"] == r"\31 23\:foo\.bar"
        assert result["supports"] is True
        assert result["selectionText"] == ""
        assert result["confirmRes"] is False
        assert result["promptRes"] is None

        # Re-initializing DOM resets scroll offsets back to (0, 0).
        ctx.init_dom("<!DOCTYPE html><html><body></body></html>", "https://example.com/next")
        assert ctx.eval("[window.scrollX, window.scrollY]") == [0, 0]


def test_dom_wraps_non_html_and_fragment_documents():
    """Test that plain-text/JSON, fragment, and empty documents always expose documentElement and body."""
    with DenoContext() as ctx:
        ctx.init_dom('{"ok": true, "tag": "<a>"}', "https://example.com/api")
        assert ctx.eval("document.body.textContent") == '{"ok": true, "tag": "<a>"}'
        assert "<pre>" in ctx.call("dom.serialize")

        ctx.init_dom("<div id='frag'>fragment</div>", "https://example.com/frag")
        assert ctx.eval("document.querySelector('#frag').textContent") == "fragment"
        assert 'id="frag"' in ctx.call("dom.serialize")

        ctx.init_dom("", "https://example.com/empty")
        assert ctx.eval("document.body.textContent") == ""
        assert "<html" in ctx.call("dom.serialize")


def test_dom_exposes_performance_timing_and_jquery_compatible_methods():
    """Test performance.timing/navigation, getElementsByTagName('*'), and native toString() markers."""
    with DenoContext() as ctx:
        ctx.init_dom("<!DOCTYPE html><html><body><div class='a'><span>x</span></div></body></html>", "https://example.com")

        result = ctx.eval(
            """
            (() => ({
                navStart: performance.timing.navigationStart,
                navType: performance.navigation.type,
                starCount: document.getElementsByTagName('*').length,
                qsaNative: /\\[native code\\]/.test(String(document.querySelectorAll)),
                byClassNative: /\\[native code\\]/.test(String(document.getElementsByClassName)),
                byTagNative: /\\[native code\\]/.test(String(document.getElementsByTagName)),
            }))()
            """
        )

        assert isinstance(result["navStart"], (int, float)) and result["navStart"] > 0
        assert result["navType"] == 0
        assert result["starCount"] >= 4
        assert result["qsaNative"] is True
        assert result["byClassNative"] is True
        assert result["byTagNative"] is True


def test_dom_anchor_url_properties_implementation_and_media_shims():
    """Test HTMLAnchorElement URL parsing (Axios), document.implementation, innerText setter, and MediaStream/Audio."""
    with DenoContext() as ctx:
        ctx.init_dom("<!DOCTYPE html><html><body><div id='box'>old</div></body></html>", "https://example.com/app/")

        result = ctx.eval(
            """
            (() => {
                const a = document.createElement('a');
                a.setAttribute('href', '../api/items?page=2#top');

                const subDoc = document.implementation.createHTMLDocument('Sub');
                const box = document.getElementById('box');
                box.innerText = 'updated';

                const stream = new MediaStream();
                const audio = new Audio('/ping.mp3');

                return {
                    href: a.href,
                    origin: a.origin,
                    protocol: a.protocol,
                    host: a.host,
                    hostname: a.hostname,
                    pathname: a.pathname,
                    search: a.search,
                    hash: a.hash,
                    subTitle: subDoc.querySelector('title').textContent,
                    boxText: box.textContent,
                    streamTracks: stream.getTracks(),
                    audioSrc: audio.src,
                    hasDialogCtor: typeof HTMLDialogElement === 'function',
                };
            })()
            """
        )

        assert result["href"] == "https://example.com/api/items?page=2#top"
        assert result["origin"] == "https://example.com"
        assert result["protocol"] == "https:"
        assert result["host"] == "example.com"
        assert result["hostname"] == "example.com"
        assert result["pathname"] == "/api/items"
        assert result["search"] == "?page=2"
        assert result["hash"] == "#top"
        assert result["subTitle"] == "Sub"
        assert result["boxText"] == "updated"
        assert result["streamTracks"] == []
        assert result["audioSrc"] == "/ping.mp3"
        assert result["hasDialogCtor"] is True

        # document.baseURI resolves relative <base href="/"> against document.URL (needed by Angular).
        ctx.init_dom(
            '<!DOCTYPE html><html><head><base href="/"></head><body></body></html>',
            "https://example.com/ua/catalog/",
        )
        assert ctx.eval("document.baseURI") == "https://example.com/"
        ctx.init_dom(
            "<!DOCTYPE html><html><head></head><body></body></html>",
            "https://example.com/ua/catalog/",
        )
        assert ctx.eval("document.baseURI") == "https://example.com/ua/catalog/"






