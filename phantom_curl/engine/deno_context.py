"""
phantom_curl.engine.deno_context
==================================

A Deno-based JavaScript execution context using newline-delimited JSON IPC
over stdin/stdout pipes.
"""

from __future__ import annotations

from collections import deque
import json
import math
import os
import queue
import subprocess
import threading
from typing import IO, Any, Optional

import deno

from phantom_curl.exceptions import EngineInitError, JSRuntimeError


class DenoContext:
    """
    Wraps a sandboxed Deno subprocess communicating via JSON over stdin/stdout.

    Key design properties:
    - Runs Deno with `--no-prompt`, `--no-lock`, and read access restricted to
      the bundled `deno_runtime` directory (needed to spawn `worker.ts`), plus
      an optional `--allow-import=<host:port>` for the page's local module
      proxy. Untrusted page JavaScript has no filesystem, environment,
      subprocess, or `--allow-net` permissions, and `globalThis.Deno` is removed
      inside each Web Worker isolate.
    - Supports `reset()` to swap to a clean V8 Web Worker isolate (optionally
      pre-warmed via `warm_standby=True`) without spawning a new OS process.
    - Reads `stdout` and `stderr` in background daemon threads so:
      1. `stderr` never fills the OS pipe buffer and deadlocks the child process.
      2. IPC calls enforce a real cross-platform timeout via `queue.Queue.get`.
    """

    _RUNTIME_DIR = os.path.join(os.path.dirname(__file__), "deno_runtime")
    _RUNTIME_PATH = os.path.join(_RUNTIME_DIR, "runtime.ts")
    _CONFIG_PATH = os.path.join(_RUNTIME_DIR, "deno.json")

    def __init__(
        self,
        time_limit: float = 5.0,
        memory_limit: int = 64 * 1024 * 1024,  # 64 MB
        import_host: Optional[str] = None,
        warm_standby: bool = False,
    ) -> None:
        """
        Creates a new isolated Deno execution context.

        Args:
            time_limit: Maximum time (in seconds) a single `eval()` call is
                allowed to run before the Deno subprocess is terminated.
            memory_limit: Maximum V8 old-space memory (in bytes) the runtime is
                allowed to allocate.
            import_host: Optional `host:port` allowlisted for `--allow-import`.
            warm_standby: When True, keeps one pre-warmed standby Web Worker
                ready inside the Deno supervisor so `reset()` swaps cleanly to
                a fresh V8 isolate without spawning a new OS process.
        """
        if time_limit <= 0:
            raise ValueError("time_limit must be positive")
        if memory_limit <= 0:
            raise ValueError("memory_limit must be positive")

        self._time_limit = time_limit
        self._memory_limit = memory_limit
        self._request_id = 0
        self._process: Optional[subprocess.Popen[str]] = None
        self._stdout_queue: queue.Queue[Optional[str]] = queue.Queue()
        self._stderr_lines: deque[str] = deque(maxlen=50)
        self._stderr_lock = threading.Lock()

        if not os.path.exists(self._RUNTIME_PATH):
            raise EngineInitError(f"Deno runtime not found at {self._RUNTIME_PATH}")

        try:
            deno_bin = deno.find_deno_bin()
        except Exception as e:
            raise EngineInitError(
                "Deno binary could not be located. Ensure the `deno` package is installed."
            ) from e

        memory_mb = max(16, math.ceil(memory_limit / (1024 * 1024)))
        command = [
            deno_bin,
            "run",
            "--no-prompt",
            "--config",
            self._CONFIG_PATH,
            "--no-lock",
            f"--allow-read={self._RUNTIME_DIR}",
            f"--v8-flags=--max-old-space-size={memory_mb}",
        ]
        if import_host is not None:
            command.append(f"--allow-import={import_host}")
        command.append(self._RUNTIME_PATH)
        if warm_standby:
            command.append("--prewarm")

        try:
            self._process = subprocess.Popen(
                command,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
                encoding="utf-8",
                errors="replace",
            )
        except FileNotFoundError as e:
            raise EngineInitError(
                "Deno is not installed or not in PATH. "
                "Install it from https://deno.land/"
            ) from e
        except Exception as e:
            raise EngineInitError(f"Failed to start Deno subprocess: {e}") from e

        if self._process.stdout is None or self._process.stderr is None:
            self.close(force=True)
            raise EngineInitError("Failed to attach stdout/stderr pipes to Deno subprocess")

        self._stdout_thread = threading.Thread(
            target=self._read_stdout_loop,
            args=(self._process.stdout,),
            name="phantom-deno-stdout",
            daemon=True,
        )
        self._stderr_thread = threading.Thread(
            target=self._drain_stderr_loop,
            args=(self._process.stderr,),
            name="phantom-deno-stderr",
            daemon=True,
        )
        self._stdout_thread.start()
        self._stderr_thread.start()

    def _read_stdout_loop(self, stream: IO[str]) -> None:
        """Continuously forward stdout lines into the IPC queue until EOF."""
        try:
            for line in stream:
                self._stdout_queue.put(line)
        except (OSError, ValueError):
            pass
        finally:
            self._stdout_queue.put(None)

    def _drain_stderr_loop(self, stream: IO[str]) -> None:
        """Continuously drain stderr so the OS pipe buffer can never deadlock."""
        try:
            for line in stream:
                cleaned = line.rstrip()
                if cleaned:
                    with self._stderr_lock:
                        self._stderr_lines.append(cleaned)
        except (OSError, ValueError):
            pass

    def _recent_stderr(self) -> str:
        """Return a short diagnostic tail of recent Deno stderr lines."""
        with self._stderr_lock:
            if not self._stderr_lines:
                return ""
            return "\n".join(list(self._stderr_lines)[-10:])

    def _send_request(
        self,
        payload: dict[str, Any],
        *,
        timeout: float,
        source: Optional[str] = None,
        operation: str = "eval",
    ) -> Any:
        """Send one JSON request to Deno and wait for its matching response."""
        process = self._process
        if process is None or process.stdin is None or process.poll() is not None:
            raise JSRuntimeError(
                f"Deno process is not running during {operation}",
                source=source,
            )

        request_id = self._request_id
        self._request_id += 1
        request = {**payload, "id": request_id}

        try:
            request_json = json.dumps(request) + "\n"
            process.stdin.write(request_json)
            process.stdin.flush()
        except Exception as e:
            raise JSRuntimeError(
                f"Failed to send {operation} request to Deno: {e}",
                source=source,
            ) from e

        try:
            response_line = self._stdout_queue.get(timeout=timeout)
        except queue.Empty as e:
            self.close(force=True)
            raise JSRuntimeError(
                f"Deno {operation} timed out after {timeout}s",
                source=source,
            ) from e

        if response_line is None or not response_line:
            stderr_tail = self._recent_stderr()
            details = f" (stderr: {stderr_tail})" if stderr_tail else ""
            raise JSRuntimeError(
                f"Deno subprocess closed unexpectedly during {operation}{details}",
                source=source,
            )

        try:
            response = json.loads(response_line)
        except json.JSONDecodeError as e:
            raise JSRuntimeError(
                f"Invalid JSON response from Deno during {operation}: {response_line!r}",
                source=source,
            ) from e

        response_type = response.get("type")
        if response_type == "error":
            raise JSRuntimeError(
                str(response.get("message", "Unknown JS error")),
                js_stack=response.get("stack"),
                source=source,
            )
        if response_type == "result":
            return response.get("value")

        raise JSRuntimeError(
            f"Unknown response type from Deno during {operation}: {response_type!r}",
            source=source,
        )

    def eval(self, code: str) -> Any:
        """
        Executes a JavaScript expression/statement and returns its result.

        Args:
            code: JavaScript source code to execute.

        Returns:
            The result of the evaluation, converted to a Python value.

        Raises:
            JSRuntimeError: If the JS code raises an exception, contains a
                syntax error, or exceeds `time_limit`.
        """
        return self._send_request(
            {"type": "eval", "code": code},
            timeout=self._time_limit,
            source=code,
            operation="eval",
        )

    def call(self, method: str, *args: Any) -> Any:
        """
        Calls a JS function by name with the given arguments.

        Args:
            method: The name of the JS function to call.
            args: A list of arguments to pass to the function.

        Returns:
            The result of the function call, converted to a Python value.

        Raises:
            JSRuntimeError: If the JS code raises an exception, contains a
                syntax error, or exceeds `time_limit`.
        """
        if not method or not method.strip():
            raise ValueError("method name must be a non-empty string")
        return self._send_request(
            {"type": "call", "method": method, "args": args},
            timeout=self._time_limit,
            source=f"{method}({args})",
            operation=f"call:{method}",
        )

    def init_dom(self, html: str, url: str, referrer: Optional[str] = None) -> None:
        """Initialize DOM from HTML using Linkedom via the Deno subprocess."""
        # Allow a slightly larger minimum timeout on initial DOM setup in case
        # the Deno subprocess is still warming up on a cold start.
        init_timeout = max(self._time_limit, 10.0)
        try:
            self._send_request(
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
        """Whether the underlying Deno supervisor subprocess is still running."""
        return self._process is not None and self._process.poll() is None

    def reset(self) -> None:
        """Swap to a fresh V8 Worker isolate inside the existing Deno process."""
        reset_timeout = max(self._time_limit, 10.0)
        self._send_request(
            {"type": "reset"},
            timeout=reset_timeout,
            operation="reset",
        )

    def execute_pending_jobs(self) -> int:
        """
        Run queued Promise jobs.

        Deno drains microtasks automatically between IPC messages.
        """
        return 0

    def close(self, *, force: bool = False) -> None:
        """Closes the Deno subprocess and releases all pipe resources."""
        process = self._process
        if process is None:
            return
        self._process = None

        if process.stdin is not None:
            try:
                process.stdin.close()
            except OSError:
                pass

        if force:
            process.kill()
        elif process.poll() is None:
            try:
                process.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                process.terminate()

        if process.poll() is None:
            try:
                process.wait(timeout=2.0)
            except subprocess.TimeoutExpired:
                process.kill()
                try:
                    process.wait(timeout=2.0)
                except subprocess.TimeoutExpired:
                    pass

        for stream in (process.stdout, process.stderr):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass

    def __enter__(self) -> DenoContext:
        """Enter the context manager and return this DenoContext."""
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        """Close the Deno subprocess when exiting the context manager."""
        self.close()

    def __del__(self) -> None:
        """Best-effort cleanup on garbage collection."""
        try:
            self.close()
        except Exception:
            pass
