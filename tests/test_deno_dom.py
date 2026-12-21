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

