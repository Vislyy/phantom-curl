"""A small static ES-module loader with explicit cross-origin controls."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading
from urllib.parse import urljoin, urlsplit

from typing import Optional

from phantom_curl.engine.deno_context import DenoContext
from phantom_curl.exceptions import (
    HTTPError,
    InterceptorError,
    JSRuntimeError,
    NetworkError,
    PhantomError,
)
from phantom_curl.models import OriginPolicy
from phantom_curl.network.session import NetworkSession
from phantom_curl.utils.request_builder import build_request_options


class ModuleLoader:
    """"""
    def __init__(self, context: DenoContext, proxy: ModuleProxyServer, page_url: str, origin_policy: OriginPolicy):
        self._context = context
        self._proxy = proxy
        self._page_url = page_url
        self._page_origin = self._proxy.origin(self._page_url)
        self._origin_policy = origin_policy

    def execute_inline(self, source: str, node_id: str) -> None:
        proxy_url = self._proxy.register_inline(node_id, source)
        self._import(proxy_url, entry_url=f"{self._page_url}#inline-{node_id}")

    def execute_external(self, source_url: str) -> None:
        real_url = urljoin(self._page_url, source_url)
        target_origin = self._proxy.origin(real_url)
        if not self._origin_policy.allows(self._page_origin, target_origin):
            raise InterceptorError(
                f"Module {real_url!r} imported by {self._page_url!r} is outside the page's same-origin boundary "
                "unless OriginPolicy allows the target origin"
            )
        proxy_url = self._proxy.url_for(real_url)
        self._import(proxy_url, entry_url=real_url)

    def _import(self, proxy_url: str, entry_url: str) -> None:
        self._proxy.last_error = None
        try:
            self._proxy.requested_urls = []
            self._context.call("module.import", proxy_url)
        except JSRuntimeError as error:
            if self._proxy.last_error is not None:
                raise self._proxy.last_error from error
            chain = " -> ".join(self._proxy.requested_urls) or entry_url
            raise JSRuntimeError(
                f"Module execution failed for {entry_url!r} (load chain: {chain}): {error.message}\n{error.js_stack or ''}",
                js_stack=error.js_stack,
            ) from error


class ModuleProxyServer:
    """"""
    def __init__(
        self,
        session: NetworkSession,
        page_url: str,
        origin_policy: OriginPolicy,
    ) -> None:
        proxy = self

        self._session = session
        self._page_url = page_url
        self._page_origin = self.origin(page_url)
        self._origin_policy = origin_policy
        self._inline_modules: dict[str, str] = {}
        self.requested_urls: list[str] = []

        class _RequestHandler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                proxy._handle_get(self)

            def log_message(self, format: str, *args: object) -> None:
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _RequestHandler)
        self.port = self._server.server_address[1]
        self.host = f"127.0.0.1:{self.port}"
        self._base_url = f"http://{self.host}"
        self._thread = threading.Thread(target=self._server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        self._thread.start()

        self.last_error: Optional[PhantomError] = None

    def configure(self, page_url: str, origin_policy: OriginPolicy) -> None:
        """Re-target this proxy server to a new page navigation without restarting it."""
        self._page_url = page_url
        self._page_origin = self.origin(page_url)
        self._origin_policy = origin_policy
        self._inline_modules.clear()
        self.last_error = None
        self.requested_urls = []

    @staticmethod
    def origin(url: str) -> str:
        parsed = urlsplit(url)
        if parsed.scheme not in {"http", "https"} or parsed.hostname is None:
            raise InterceptorError("Module URLs must resolve to an HTTP or HTTPS origin")
        try:
            port = parsed.port
        except ValueError as error:
            raise InterceptorError("Module URL contains an invalid port") from error

        scheme = parsed.scheme.lower()
        hostname = parsed.hostname.lower()
        host = f"[{hostname}]" if ":" in hostname else hostname
        default_port = 443 if scheme == "https" else 80
        if port in {None, default_port}:
            return f"{scheme}://{host}"
        return f"{scheme}://{host}:{port}"

    def _send_text(self, handler: BaseHTTPRequestHandler, status: int, body: str, content_type: str = "application/javascript; charset=utf-8") -> None:
        encoded = body.encode("utf-8")
        handler.send_response(status)
        handler.send_header("Content-Type", content_type)
        handler.send_header("Content-Length", str(len(encoded)))
        handler.end_headers()
        handler.wfile.write(encoded)

    def url_for(self, real_url: str) -> str:
        """Returns a real URL if it is page-same-origin, otherwise returns a proxy URL that will fetch it."""
        parsed = urlsplit(real_url)
        path = parsed.path or "/"
        path_and_query = f"{path}?{parsed.query}" if parsed.query else path
        if self.origin(real_url) == self._page_origin:
            return f"{self._base_url}{path_and_query}"
        else:
            return f"{self._base_url}/__phantom_origin__/{parsed.scheme}/{parsed.netloc}{path_and_query}"

    def _decode_path(self, raw_path: str) -> str:
        if raw_path.startswith("/__phantom_origin__/"):
            rest = raw_path.removeprefix("/__phantom_origin__/")
            scheme, netloc, tail = rest.split("/", 2)
            return f"{scheme}://{netloc}/{tail}"
        else:
            return f"{self._page_origin}{raw_path}"

    def register_inline(self, node_id: str, source: str) -> str:
        fake_url = urljoin(self._page_url, f"__phantom_inline_{node_id}.js")
        inline_path = urlsplit(fake_url).path
        self._inline_modules[inline_path] = source
        return f"{self._base_url}{inline_path}"

    def _handle_get(self, handler: BaseHTTPRequestHandler) -> None:
        if handler.path in self._inline_modules:
            self._send_text(handler, 200, self._inline_modules[handler.path])
            return

        real_url = self._decode_path(handler.path)
        try:
            target_origin = self.origin(real_url)
        except InterceptorError as error:
            self.last_error = error
            self._send_text(handler, 400, body=error.message, content_type="text/plain; charset=utf-8")
            return

        if not self._origin_policy.allows(self._page_origin, target_origin):
            self.last_error = InterceptorError(
                f"Module {real_url!r} imported by {self._page_url!r} is outside the page's same-origin boundary "
                "unless OriginPolicy allows the target origin"
            )
            self._send_text(handler, 403, body=self.last_error.message, content_type="text/plain; charset=utf-8")
            return

        try:
            self.requested_urls.append(real_url)
            response = self._session.request(
                build_request_options(
                    "GET",
                    url=real_url,
                    headers={
                        "Referer": self._page_url,
                    },
                    allow_redirects=False,
                )
            )
        except PhantomError as error:
            self.last_error = error
            self._send_text(handler, 502, body=error.message, content_type="text/plain; charset=utf-8")
            return
        except Exception as error:
            self.last_error = NetworkError(
                f"Failed to load module {real_url!r} imported by {self._page_url!r}: {error}",
            )
            self._send_text(handler, 502, body=self.last_error.message, content_type="text/plain; charset=utf-8")
            return

        if response.status_code >= 400:
            self.last_error = HTTPError(
                f"Failed to load module {real_url!r} imported by {self._page_url!r}: HTTP {response.status_code}",
                status_code=response.status_code,
                url=real_url,
            )
            self._send_text(
                handler,
                response.status_code,
                body=self.last_error.message,
                content_type="text/plain; charset=utf-8",
            )
            return

        self._send_text(handler, status=200, body=response.text)

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()