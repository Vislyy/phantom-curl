"""
phantom_curl.engine.deno_context
==================================

A Deno-based alternative to JSContext using subprocess IPC.
API-compatible with JSContext for easy migration.
"""

from __future__ import annotations

import json
import deno
import os
import subprocess

from typing import Any, Callable, Optional

from phantom_curl.exceptions import JSRuntimeError, EngineInitError


class DenoContext:
    """
    Wraps a Deno subprocess, providing the same API as JSContext.

    Communicates with Deno via JSON over stdin/stdout.
    """
    deno_bin = deno.find_deno_bin()

    def __init__(
        self,
        time_limit: float = 5.0,
        memory_limit: int = 64 * 1024 * 1024,  # 64 MB
    ) -> None:
        """
        Creates a new Deno execution context.

        Args:
            time_limit: Maximum time (in seconds) a single eval() call
                is allowed to run. Currently not enforced in Deno.
            memory_limit: Maximum memory (in bytes) the runtime is
                allowed to allocate. Currently not enforced in Deno.
        """
        self._time_limit = time_limit
        self._memory_limit = memory_limit
        self._request_id = 0

        # Find the runtime.ts file
        runtime_path = os.path.join(
            os.path.dirname(__file__),
            "deno_runtime",
            "runtime.ts"
        )

        if not os.path.exists(runtime_path):
            raise EngineInitError(f"Deno runtime not found at {runtime_path}")

        # Start Deno subprocess
        try:
            self._process: Optional[subprocess.Popen[str]] = subprocess.Popen(
                [self.deno_bin, "run", "--allow-all", runtime_path],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,  # Line buffered
            )
        except FileNotFoundError as e:
            raise EngineInitError(
                "Deno is not installed or not in PATH. "
                "Install it from https://deno.land/"
            ) from e
        except Exception as e:
            raise EngineInitError(
                f"Failed to start Deno subprocess: {e}"
            ) from e

    def eval(self, code: str) -> Any:
        """
        Executes a JavaScript expression/statement and returns its result.

        Args:
            code: JavaScript source code to execute.

        Returns:
            The result of the evaluation, converted to a Python value.

        Raises:
            JSRuntimeError: If the JS code raises an exception or
                contains a syntax error.
        """
        request_id = self._request_id
        self._request_id += 1

        # Send request to Deno
        request = {
            "type": "eval",
            "code": code,
            "id": request_id
        }

        try:
            request_json = json.dumps(request) + "\n"
            if self._process is not None and self._process.stdin is not None:
                self._process.stdin.write(request_json)
                self._process.stdin.flush()
            else:
                raise JSRuntimeError("Deno process is not running or stdin is closed")
        except Exception as e:
            raise JSRuntimeError(
                f"Failed to send request to Deno: {e}",
                source=code
            ) from e

        # Read response from Deno
        try:
            if self._process is None or self._process.stdout is None:
                raise JSRuntimeError("Deno process is not running or stdin is closed")
            response_line = self._process.stdout.readline()
            if not response_line:
                raise JSRuntimeError(
                    "Deno subprocess closed unexpectedly",
                    source=code
                )

            response = json.loads(response_line)
        except json.JSONDecodeError as e:
            raise JSRuntimeError(
                f"Invalid JSON response from Deno: {response_line}",
                source=code
            ) from e
        except Exception as e:
            raise JSRuntimeError(
                f"Failed to read response from Deno: {e}",
                source=code
            ) from e

        # Handle response
        if response["type"] == "error":
            raise JSRuntimeError(
                response["message"],
                js_stack=response.get("stack"),
                source=code
            )
        elif response["type"] == "result":
            return response["value"]
        else:
            raise JSRuntimeError(
                f"Unknown response type: {response['type']}",
                source=code
            )

    def init_dom(self, html: str, url: str) -> None:
        """Initialize DOM from HTML using Linkedom via Deno subprocess."""
        request_id = self._request_id
        self._request_id += 1

        request = {"type": "initDOM", "html": html, "url": url, "id": request_id}

        try:
            request_json = json.dumps(request) + "\n"
            self._process.stdin.write(request_json)
            self._process.stdin.flush()
        except Exception as e:
            raise JSRuntimeError(f"Failed to send initDOM request: {e}") from e

        try:
            response_line = self._process.stdout.readline()
            if not response_line:
                raise JSRuntimeError("Deno subprocess closed during initDOM")

            response = json.loads(response_line)
        except json.JSONDecodeError as e:
            raise JSRuntimeError(f"Invalid JSON response: {response_line}") from e
        except Exception as e:
            raise JSRuntimeError(f"Failed to read initDOM response: {e}") from e

        if response["type"] == "error":
            raise JSRuntimeError(
                f"DOM initialization failed: {response['message']}",
                js_stack=response.get("stack")
            )

    def add_callable(self, func_name: str, function: Callable[..., Any]) -> None:
        """
        Registers a Python callable into the Deno environment.

        NOT YET IMPLEMENTED - will be added in a later phase.

        Args:
            func_name: The name the function will be exposed under.
            function: The Python callable to expose.

        Raises:
            NotImplementedError: This feature is not yet implemented.
        """
        raise NotImplementedError(
            "add_callable() is not yet implemented for DenoContext. "
            "This will be added when we port the bridge layer."
        )

    def execute_pending_jobs(self) -> int:
        """
        Run queued Promise jobs.

        Currently a stub - Deno handles Promise jobs automatically.

        Returns:
            Always returns 0 (no explicit job execution needed).
        """
        # Deno handles Promise microtasks automatically
        # We'll implement explicit control in a later phase if needed
        return 0

    def close(self) -> None:
        """Closes the Deno subprocess and releases resources."""
        if self._process:
            if self._process.stdin is not None:
                self._process.stdin.close()
            if self._process.stdout is not None:
                self._process.stdout.close()

            self._process.terminate()
            self._process.wait(timeout=5)
            self._process = None    # type: ignore[assignment]

    def __del__(self):
        """Cleanup on garbage collection."""
        try:
            self.close()
        except Exception:
            pass 
