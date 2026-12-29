"""Native Deno ES-module loader backed by a local loopback HTTP proxy."""

from __future__ import annotations

import asyncio
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
import threading
from typing import Optional
from urllib.parse import urljoin, urlsplit

from phantom_curl.engine.async_deno_context import AsyncDenoContext
from phantom_curl.engine.deno_context import DenoContext
from phantom_curl.exceptions import (
    HTTPError,
    InterceptorError,
    JSRuntimeError,
    NetworkError,
    PhantomError,
)
from phantom_curl.models import OriginPolicy
from phantom_curl.network.async_session import AsyncNetworkSession
from phantom_curl.network.session import NetworkSession
from phantom_curl.utils.request_builder import build_request_options


class _BaseModuleProxy:
    """Shared URL mapping, origin validation, import-map resolution, and inline module registry."""

    _STATIC_IMPORT_RE = re.compile(
        r"""(\b(?:import|export)\b[^;'"]*?\bfrom\s*)(["'])([^"']+)\2""",
    )
    _SIDE_EFFECT_IMPORT_RE = re.compile(
        r"""(\bimport\s*)(["'])([^"']+)\2""",
    )
    _DYNAMIC_IMPORT_RE = re.compile(
        r"""(\bimport\s*\(\s*)(["'])([^"']+)\2(\s*\))""",
    )

    def __init__(self, page_url: str, origin_policy: OriginPolicy) -> None:
        self._page_url = page_url
        self._page_origin = self.origin(page_url)
        self._origin_policy = origin_policy
        self._inline_modules: dict[str, str] = {}
        self._import_map: dict[str, str] = {}
        self.requested_urls: list[str] = []
        self.last_error: Optional[PhantomError] = None
        self.port: int = 0
        self.host: str = ""
        self._base_url: str = ""

    def configure(self, page_url: str, origin_policy: OriginPolicy) -> None:
        """Re-target this proxy server to a new page navigation without restarting it."""
        self._page_url = page_url
        self._page_origin = self.origin(page_url)
        self._origin_policy = origin_policy
        self._inline_modules.clear()
        self._import_map.clear()
        self.last_error = None
        self.requested_urls = []

    def register_import_map(self, raw_json: str) -> None:
        """Parse a ``<script type="importmap">`` JSON payload and register its ``imports`` entries."""
        try:
            parsed = json.loads(raw_json)
        except (ValueError, TypeError):
            return
        if not isinstance(parsed, dict):
            return
        imports = parsed.get("imports")
        if not isinstance(imports, dict):
            return
        for specifier, target in imports.items():
            if not isinstance(specifier, str) or not specifier or not isinstance(target, str) or not target:
                continue
            resolved = urljoin(self._page_url, target)
            if urlsplit(resolved).scheme in {"http", "https"}:
                self._import_map[specifier] = resolved

    def _resolve_mapped_specifier(self, specifier: str) -> Optional[str]:
        """Resolve a bare module specifier through the registered import map to a proxy URL."""
        if not self._import_map:
            return None
        if specifier in self._import_map:
            return self.url_for(self._import_map[specifier])

        best_prefix = ""
        best_target = ""
        for key, target in self._import_map.items():
            if key.endswith("/") and specifier.startswith(key) and len(key) > len(best_prefix):
                best_prefix = key
                best_target = target
        if best_prefix:
            suffix = specifier[len(best_prefix) :]
            return self.url_for(urljoin(best_target, suffix))
        return None

    def rewrite_module_source(self, source: str) -> str:
        """Rewrite bare specifiers declared in ``<script type="importmap">`` to local proxy URLs."""
        if not self._import_map:
            return source

        def _replace_three(match: re.Match[str]) -> str:
            mapped = self._resolve_mapped_specifier(match.group(3))
            if mapped is None:
                return match.group(0)
            return f"{match.group(1)}{match.group(2)}{mapped}{match.group(2)}"

        def _replace_dynamic(match: re.Match[str]) -> str:
            mapped = self._resolve_mapped_specifier(match.group(3))
            if mapped is None:
                return match.group(0)
            return f"{match.group(1)}{match.group(2)}{mapped}{match.group(2)}{match.group(4)}"

        rewritten = self._STATIC_IMPORT_RE.sub(_replace_three, source)
        rewritten = self._SIDE_EFFECT_IMPORT_RE.sub(_replace_three, rewritten)
        rewritten = self._DYNAMIC_IMPORT_RE.sub(_replace_dynamic, rewritten)
        return rewritten

    @staticmethod
    def origin(url: str) -> str:
        """Normalize and return the ``scheme://host[:port]`` origin of an HTTP(S) URL."""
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

    def url_for(self, real_url: str) -> str:
        """Map a real module URL to its local proxy URL (same-origin path or ``/__phantom_origin__/`` prefix)."""
        parsed = urlsplit(real_url)
        path = parsed.path or "/"
        path_and_query = f"{path}?{parsed.query}" if parsed.query else path
        if self.origin(real_url) == self._page_origin:
            return f"{self._base_url}{path_and_query}"
        return f"{self._base_url}/__phantom_origin__/{parsed.scheme}/{parsed.netloc}{path_and_query}"

    def _decode_path(self, raw_path: str) -> str:
        """Translate a local proxy request path back into its target HTTP(S) URL."""
        if raw_path.startswith("/__phantom_origin__/"):
            rest = raw_path.removeprefix("/__phantom_origin__/")
            scheme, netloc, tail = rest.split("/", 2)
            return f"{scheme}://{netloc}/{tail}"
        return f"{self._page_origin}{raw_path}"

    def register_inline(self, node_id: str, source: str) -> str:
        """Store an inline module's source under the page directory and return its proxy URL."""
        fake_url = urljoin(self._page_url, f"__phantom_inline_{node_id}.js")
        inline_path = urlsplit(fake_url).path
        self._inline_modules[inline_path] = self.rewrite_module_source(source)
        return f"{self._base_url}{inline_path}"


class ModuleLoader:
    """Executes inline and external ES modules natively in Deno via ``ModuleProxyServer``."""

    def __init__(self, context: DenoContext, proxy: ModuleProxyServer, page_url: str, origin_policy: OriginPolicy):
        """Bind a module loader to one page's Deno context, proxy server, and origin policy."""
        self._context = context
        self._proxy = proxy
        self._page_url = page_url
        self._page_origin = self._proxy.origin(self._page_url)
        self._origin_policy = origin_policy

    def execute_inline(self, source: str, node_id: str) -> None:
        """Register an inline ``<script type="module">`` in the proxy and import it in V8."""
        proxy_url = self._proxy.register_inline(node_id, source)
        self._import(proxy_url, entry_url=f"{self._page_url}#inline-{node_id}")

    def execute_external(self, source_url: str) -> None:
        """Validate ``source_url`` against ``OriginPolicy`` and import it through the proxy."""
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
        """Invoke Deno's native ``import()`` and surface proxy or JS execution errors."""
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


class ModuleProxyServer(_BaseModuleProxy):
    """Loopback HTTP server that proxies Deno ``import()`` requests through ``NetworkSession``."""

    def __init__(
        self,
        session: NetworkSession,
        page_url: str,
        origin_policy: OriginPolicy,
    ) -> None:
        """Start a daemon ``ThreadingHTTPServer`` on an ephemeral ``127.0.0.1`` port."""
        super().__init__(page_url=page_url, origin_policy=origin_policy)
        proxy = self
        self._session = session

        class _RequestHandler(BaseHTTPRequestHandler):
            """Internal HTTP handler forwarding GET requests to ``ModuleProxyServer``."""

            def do_GET(self) -> None:
                """Serve a requested inline or proxied ES module."""
                proxy._handle_get(self)

            def log_message(self, format: str, *args: object) -> None:
                """Silence default stderr request logging."""
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _RequestHandler)
        self.port = self._server.server_address[1]
        self.host = f"127.0.0.1:{self.port}"
        self._base_url = f"http://{self.host}"
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            kwargs={"poll_interval": 0.01},
            daemon=True,
        )
        self._thread.start()

    def _send_text(
        self,
        handler: BaseHTTPRequestHandler,
        status: int,
        body: str,
        content_type: str = "application/javascript; charset=utf-8",
    ) -> None:
        """Write a UTF-8 HTTP response with ``Content-Type`` and ``Content-Length`` headers."""
        encoded = body.encode("utf-8")
        handler.send_response(status)
        handler.send_header("Content-Type", content_type)
        handler.send_header("Content-Length", str(len(encoded)))
        handler.end_headers()
        handler.wfile.write(encoded)

    def _handle_get(self, handler: BaseHTTPRequestHandler) -> None:
        """Serve an inline module or fetch an allowed remote module through ``NetworkSession``."""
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
                    headers={"Referer": self._page_url},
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

        self._send_text(handler, status=200, body=self.rewrite_module_source(response.text))

    def close(self) -> None:
        """Stop the local HTTP server and release its listening socket."""
        self._server.shutdown()
        self._server.server_close()


class AsyncModuleLoader:
    """Executes inline and external ES modules natively in ``AsyncDenoContext``."""

    def __init__(
        self,
        context: AsyncDenoContext,
        proxy: AsyncModuleProxyServer,
        page_url: str,
        origin_policy: OriginPolicy,
    ) -> None:
        """Bind an async module loader to one page's Deno context, proxy server, and origin policy."""
        self._context = context
        self._proxy = proxy
        self._page_url = page_url
        self._page_origin = self._proxy.origin(self._page_url)
        self._origin_policy = origin_policy

    async def execute_inline(self, source: str, node_id: str) -> None:
        """Register an inline ``<script type="module">`` in the proxy and import it in V8."""
        proxy_url = self._proxy.register_inline(node_id, source)
        await self._import(proxy_url, entry_url=f"{self._page_url}#inline-{node_id}")

    async def execute_external(self, source_url: str) -> None:
        """Validate ``source_url`` against ``OriginPolicy`` and import it through the proxy."""
        real_url = urljoin(self._page_url, source_url)
        target_origin = self._proxy.origin(real_url)
        if not self._origin_policy.allows(self._page_origin, target_origin):
            raise InterceptorError(
                f"Module {real_url!r} imported by {self._page_url!r} is outside the page's same-origin boundary "
                "unless OriginPolicy allows the target origin"
            )
        proxy_url = self._proxy.url_for(real_url)
        await self._import(proxy_url, entry_url=real_url)

    async def _import(self, proxy_url: str, entry_url: str) -> None:
        """Invoke Deno's native ``import()`` asynchronously and surface proxy or JS errors."""
        self._proxy.last_error = None
        try:
            self._proxy.requested_urls = []
            await self._context.call("module.import", proxy_url)
        except JSRuntimeError as error:
            if self._proxy.last_error is not None:
                raise self._proxy.last_error from error
            chain = " -> ".join(self._proxy.requested_urls) or entry_url
            raise JSRuntimeError(
                f"Module execution failed for {entry_url!r} (load chain: {chain}): {error.message}\n{error.js_stack or ''}",
                js_stack=error.js_stack,
            ) from error


class AsyncModuleProxyServer(_BaseModuleProxy):
    """Pure ``asyncio`` loopback HTTP server proxying Deno ``import()`` through ``AsyncNetworkSession``.

    Runs directly on the active event loop via ``asyncio.start_server`` with
    zero background OS threads.
    """

    def __init__(
        self,
        session: AsyncNetworkSession,
        page_url: str,
        origin_policy: OriginPolicy,
    ) -> None:
        super().__init__(page_url=page_url, origin_policy=origin_policy)
        self._session = session
        self._server: Optional[asyncio.AbstractServer] = None

    async def start(self) -> None:
        """Bind to an ephemeral ``127.0.0.1`` port on the running event loop."""
        if self._server is not None:
            return
        self._server = await asyncio.start_server(self._handle_client, "127.0.0.1", 0)
        sockets = self._server.sockets
        if not sockets:
            await self.close()
            raise NetworkError("AsyncModuleProxyServer failed to bind a loopback socket")
        self.port = int(sockets[0].getsockname()[1])
        self.host = f"127.0.0.1:{self.port}"
        self._base_url = f"http://{self.host}"

    @staticmethod
    async def _send_text(
        writer: asyncio.StreamWriter,
        status: int,
        body: str,
        content_type: str = "application/javascript; charset=utf-8",
    ) -> None:
        """Write an HTTP/1.1 UTF-8 response and close the connection cleanly."""
        try:
            reason = HTTPStatus(status).phrase
        except ValueError:
            reason = "OK"
        encoded = body.encode("utf-8")
        headers = (
            f"HTTP/1.1 {status} {reason}\r\n"
            f"Content-Type: {content_type}\r\n"
            f"Content-Length: {len(encoded)}\r\n"
            "Connection: close\r\n"
            "\r\n"
        ).encode("ascii")
        writer.write(headers + encoded)
        await writer.drain()

    async def _handle_client(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        """Handle a single HTTP GET request from Deno's module loader."""
        try:
            request_line_bytes = await reader.readline()
            if not request_line_bytes:
                return
            request_line = request_line_bytes.decode("latin-1", errors="replace").strip()
            parts = request_line.split(" ")
            if len(parts) < 2:
                await self._send_text(writer, 400, "Bad Request", content_type="text/plain; charset=utf-8")
                return
            method, raw_path = parts[0].upper(), parts[1]

            # Drain HTTP request headers until the blank line.
            while True:
                header_line = await reader.readline()
                if not header_line or header_line in (b"\r\n", b"\n"):
                    break

            if method != "GET":
                await self._send_text(writer, 405, "Method Not Allowed", content_type="text/plain; charset=utf-8")
                return

            await self._handle_get(raw_path, writer)
        except (ConnectionResetError, BrokenPipeError, OSError):
            pass
        finally:
            try:
                writer.close()
                await writer.wait_closed()
            except OSError:
                pass

    async def _handle_get(self, path: str, writer: asyncio.StreamWriter) -> None:
        """Serve an inline module or fetch an allowed remote module through ``AsyncNetworkSession``."""
        if path in self._inline_modules:
            await self._send_text(writer, 200, self._inline_modules[path])
            return

        real_url = self._decode_path(path)
        try:
            target_origin = self.origin(real_url)
        except InterceptorError as error:
            self.last_error = error
            await self._send_text(writer, 400, error.message, content_type="text/plain; charset=utf-8")
            return

        if not self._origin_policy.allows(self._page_origin, target_origin):
            self.last_error = InterceptorError(
                f"Module {real_url!r} imported by {self._page_url!r} is outside the page's same-origin boundary "
                "unless OriginPolicy allows the target origin"
            )
            await self._send_text(writer, 403, self.last_error.message, content_type="text/plain; charset=utf-8")
            return

        try:
            self.requested_urls.append(real_url)
            response = await self._session.request(
                build_request_options(
                    "GET",
                    url=real_url,
                    headers={"Referer": self._page_url},
                    allow_redirects=False,
                )
            )
        except PhantomError as error:
            self.last_error = error
            await self._send_text(writer, 502, error.message, content_type="text/plain; charset=utf-8")
            return
        except Exception as error:
            self.last_error = NetworkError(
                f"Failed to load module {real_url!r} imported by {self._page_url!r}: {error}",
            )
            await self._send_text(writer, 502, self.last_error.message, content_type="text/plain; charset=utf-8")
            return

        if response.status_code >= 400:
            self.last_error = HTTPError(
                f"Failed to load module {real_url!r} imported by {self._page_url!r}: HTTP {response.status_code}",
                status_code=response.status_code,
                url=real_url,
            )
            await self._send_text(
                writer,
                response.status_code,
                self.last_error.message,
                content_type="text/plain; charset=utf-8",
            )
            return

        await self._send_text(writer, 200, self.rewrite_module_source(response.text))

    async def close(self) -> None:
        """Stop the local asyncio server and wait for its listening socket to close."""
        server = self._server
        if server is None:
            return
        self._server = None
        server.close()
        await server.wait_closed()
