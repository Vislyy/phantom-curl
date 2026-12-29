"""
phantom_curl.engine.async_deno_context
======================================

Asynchronous Deno JavaScript execution context using native ``asyncio``
subprocesses (``asyncio.create_subprocess_exec``) and newline-delimited JSON
IPC over stdin/stdout pipes.
"""

from __future__ import annotations

import asyncio
from collections import deque
from typing import Any, Optional

from phantom_curl.engine.deno_ipc import (
    CONFIG_PATH,
    RUNTIME_DIR,
    RUNTIME_PATH,
    build_deno_command,
    encode_ipc_request,
    parse_ipc_response,
    validate_context_limits,
)
from phantom_curl.exceptions import EngineInitError, JSRuntimeError


class AsyncDenoContext:
    """Wraps a sandboxed Deno subprocess with non-blocking ``asyncio`` IPC.

    Key design properties:
    - Uses ``asyncio.create_subprocess_exec`` instead of blocking OS threads
      and ``queue.Queue``, so many ``AsyncDenoContext`` instances can execute
      concurrently in a single event loop.
    - Serializes JSON-RPC requests over a context's single stdin/stdout pipe
      using an ``asyncio.Lock`` so concurrent coroutines on the same context
      never collide on ``StreamReader.readline()``.
    - Raises the ``StreamReader`` buffer limit (default ``asyncio`` limit is
      64 KiB) to 32 MiB so large serialized DOM snapshots never trigger
      ``LimitOverrunError``.
    - Continuously drains ``stderr`` in a background ``asyncio.Task`` so the
      child process can never deadlock on a full OS pipe buffer.
    """

    _RUNTIME_DIR = RUNTIME_DIR
    _RUNTIME_PATH = RUNTIME_PATH
    _CONFIG_PATH = CONFIG_PATH
    _STREAM_LIMIT = 32 * 1024 * 1024  # 32 MiB max single JSON-RPC line

    def __init__(
        self,
        time_limit: float = 5.0,
        memory_limit: int = 64 * 1024 * 1024,  # 64 MB
        import_host: Optional[str] = None,
        warm_standby: bool = False,
    ) -> None:
        """Create a new ``AsyncDenoContext`` configuration.

        The underlying Deno subprocess is started either explicitly via
        ``await ctx.start()``, on entry to ``async with AsyncDenoContext()``,
        or lazily on the first RPC call.

        Args:
            time_limit: Maximum time (in seconds) a single ``eval()`` or
                ``call()`` operation may run before the subprocess is killed.
            memory_limit: Maximum V8 old-space memory (in bytes) allocated to
                the Deno runtime.
            import_host: Optional ``host:port`` allowlisted for ``--allow-import``.
            warm_standby: When ``True``, keeps one pre-warmed standby Web Worker
                inside the Deno supervisor for fast ``reset()`` swaps.
        """
        validate_context_limits(time_limit, memory_limit)

        self._time_limit = time_limit
        self._memory_limit = memory_limit
        self._request_id = 0
        self._closed = False
        self._process: Optional[asyncio.subprocess.Process] = None
        self._stderr_task: Optional[asyncio.Task[None]] = None
        self._stderr_lines: deque[str] = deque(maxlen=50)
        self._start_lock = asyncio.Lock()
        self._ipc_lock = asyncio.Lock()

        self._command = build_deno_command(
            memory_limit=memory_limit,
            import_host=import_host,
            warm_standby=warm_standby,
            runtime_dir=self._RUNTIME_DIR,
            runtime_path=self._RUNTIME_PATH,
            config_path=self._CONFIG_PATH,
        )

    async def start(self) -> None:
        """Spawn the underlying Deno subprocess if it is not already running."""
        async with self._start_lock:
            if self._closed:
                raise JSRuntimeError("Deno process is not running (context is closed)")
            if self._process is not None and self._process.returncode is None:
                return

            try:
                process = await asyncio.create_subprocess_exec(
                    *self._command,
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                    limit=self._STREAM_LIMIT,
                )
            except FileNotFoundError as e:
                raise EngineInitError(
                    "Deno is not installed or not in PATH. "
                    "Install it from https://deno.land/"
                ) from e
            except Exception as e:
                raise EngineInitError(f"Failed to start Deno subprocess: {e}") from e

            if process.stdin is None or process.stdout is None or process.stderr is None:
                self._process = process
                await self.close(force=True)
                raise EngineInitError("Failed to attach stdin/stdout/stderr pipes to Deno subprocess")

            self._process = process
            self._stderr_task = asyncio.create_task(
                self._drain_stderr_loop(process.stderr),
                name="phantom-deno-stderr",
            )

    async def _drain_stderr_loop(self, stream: asyncio.StreamReader) -> None:
        """Continuously drain stderr so the OS pipe buffer can never deadlock."""
        try:
            while True:
                raw_line = await stream.readline()
                if not raw_line:
                    break
                cleaned = raw_line.decode("utf-8", errors="replace").rstrip()
                if cleaned:
                    self._stderr_lines.append(cleaned)
        except (asyncio.CancelledError, OSError, ValueError):
            pass

    def _recent_stderr(self) -> str:
        """Return a short diagnostic tail of recent Deno stderr lines."""
        if not self._stderr_lines:
            return ""
        return "\n".join(list(self._stderr_lines)[-10:])

    async def _send_request(
        self,
        payload: dict[str, Any],
        *,
        timeout: float,
        source: Optional[str] = None,
        operation: str = "eval",
    ) -> Any:
        """Send one JSON-RPC request to Deno and await its matching response."""
        if self._closed:
            raise JSRuntimeError(
                f"Deno process is not running during {operation}",
                source=source,
            )

        if self._process is None:
            await self.start()

        async with self._ipc_lock:
            process = self._process
            if (
                self._closed
                or process is None
                or process.stdin is None
                or process.stdout is None
                or process.returncode is not None
            ):
                raise JSRuntimeError(
                    f"Deno process is not running during {operation}",
                    source=source,
                )

            request_id = self._request_id
            self._request_id += 1
            request_bytes = encode_ipc_request(payload, request_id).encode("utf-8")

            try:
                process.stdin.write(request_bytes)
                await process.stdin.drain()
            except Exception as e:
                raise JSRuntimeError(
                    f"Failed to send {operation} request to Deno: {e}",
                    source=source,
                ) from e

            try:
                raw_line = await asyncio.wait_for(process.stdout.readline(), timeout=timeout)
            except asyncio.TimeoutError as e:
                await self.close(force=True)
                raise JSRuntimeError(
                    f"Deno {operation} timed out after {timeout}s",
                    source=source,
                ) from e
            except asyncio.CancelledError:
                await self.close(force=True)
                raise
            except ValueError as e:
                await self.close(force=True)
                raise JSRuntimeError(
                    f"Deno response exceeded stream buffer limit during {operation}: {e}",
                    source=source,
                ) from e

            if not raw_line:
                # Let the stderr drain task flush any final lines emitted before exit.
                await asyncio.sleep(0)
                stderr_tail = self._recent_stderr()
                details = f" (stderr: {stderr_tail})" if stderr_tail else ""
                raise JSRuntimeError(
                    f"Deno subprocess closed unexpectedly during {operation}{details}",
                    source=source,
                )

            response_line = raw_line.decode("utf-8", errors="replace")
            return parse_ipc_response(response_line, operation=operation, source=source)

    async def eval(self, code: str) -> Any:
        """Execute a JavaScript expression/statement asynchronously and return its result."""
        return await self._send_request(
            {"type": "eval", "code": code},
            timeout=self._time_limit,
            source=code,
            operation="eval",
        )

    async def call(self, method: str, *args: Any) -> Any:
        """Call a registered Deno runtime RPC method asynchronously."""
        if not method or not method.strip():
            raise ValueError("method name must be a non-empty string")
        return await self._send_request(
            {"type": "call", "method": method, "args": args},
            timeout=self._time_limit,
            source=f"{method}({args})",
            operation=f"call:{method}",
        )

    async def init_dom(self, html: str, url: str, referrer: Optional[str] = None) -> None:
        """Initialize the Linkedom DOM inside the Deno worker."""
        init_timeout = max(self._time_limit, 10.0)
        try:
            await self._send_request(
                {"type": "initDOM", "html": html, "url": url, "referrer": referrer},
                timeout=init_timeout,
                operation="initDOM",
            )
        except JSRuntimeError as e:
            raise JSRuntimeError(
                f"DOM initialization failed: {e.message}",
                js_stack=e.js_stack,
            ) from e

    @property
    def is_alive(self) -> bool:
        """Whether the underlying Deno supervisor subprocess is currently running."""
        return self._process is not None and self._process.returncode is None

    async def reset(self) -> None:
        """Swap to a fresh V8 Web Worker isolate inside the existing Deno process."""
        reset_timeout = max(self._time_limit, 10.0)
        await self._send_request(
            {"type": "reset"},
            timeout=reset_timeout,
            operation="reset",
        )

    def execute_pending_jobs(self) -> int:
        """Run queued Promise jobs (Deno drains microtasks automatically between IPC messages)."""
        return 0

    async def close(self, *, force: bool = False) -> None:
        """Close the Deno subprocess and cancel background stream tasks."""
        self._closed = True
        process = self._process
        self._process = None
        stderr_task = self._stderr_task
        self._stderr_task = None

        if process is not None:
            if process.stdin is not None:
                try:
                    process.stdin.close()
                except OSError:
                    pass

            if force:
                try:
                    process.kill()
                except ProcessLookupError:
                    pass
            elif process.returncode is None:
                try:
                    await asyncio.wait_for(process.wait(), timeout=0.5)
                except asyncio.TimeoutError:
                    try:
                        process.terminate()
                    except ProcessLookupError:
                        pass

            if process.returncode is None:
                try:
                    await asyncio.wait_for(process.wait(), timeout=2.0)
                except asyncio.TimeoutError:
                    try:
                        process.kill()
                    except ProcessLookupError:
                        pass
                    try:
                        await asyncio.wait_for(process.wait(), timeout=2.0)
                    except asyncio.TimeoutError:
                        pass

        if stderr_task is not None:
            if not stderr_task.done():
                stderr_task.cancel()
            try:
                await stderr_task
            except (asyncio.CancelledError, Exception):
                pass

    async def __aenter__(self) -> AsyncDenoContext:
        """Start the Deno subprocess and return this context."""
        await self.start()
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        """Close the Deno subprocess when exiting the ``async with`` block."""
        await self.close()
