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
