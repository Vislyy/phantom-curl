"""
phantom_curl.engine.deno_ipc
============================

Shared, I/O-independent helpers for the synchronous ``DenoContext`` and
asynchronous ``AsyncDenoContext`` subprocess wrappers.

Contains path resolution, resource-limit validation, sandboxed Deno CLI command
construction, and newline-delimited JSON-RPC encoding/decoding.
"""

from __future__ import annotations

import json
import math
import os
from typing import Any, Optional

import deno

from phantom_curl.exceptions import EngineInitError, JSRuntimeError

RUNTIME_DIR = os.path.join(os.path.dirname(__file__), "deno_runtime")
RUNTIME_PATH = os.path.join(RUNTIME_DIR, "runtime.ts")
CONFIG_PATH = os.path.join(RUNTIME_DIR, "deno.json")


def validate_context_limits(time_limit: float, memory_limit: int) -> None:
    """Validate execution timeout and V8 memory limit values."""
    if time_limit <= 0:
        raise ValueError("time_limit must be positive")
    if memory_limit <= 0:
        raise ValueError("memory_limit must be positive")


def build_deno_command(
    *,
    memory_limit: int,
    import_host: Optional[str] = None,
    warm_standby: bool = False,
    runtime_dir: str = RUNTIME_DIR,
    runtime_path: str = RUNTIME_PATH,
    config_path: str = CONFIG_PATH,
) -> list[str]:
    """Build the sandboxed Deno CLI command for launching ``runtime.ts``.

    Raises:
        EngineInitError: If ``runtime.ts`` or the ``deno`` binary cannot be found.
    """
    if not os.path.exists(runtime_path):
        raise EngineInitError(f"Deno runtime not found at {runtime_path}")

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
        config_path,
        "--no-lock",
        f"--allow-read={runtime_dir}",
        f"--v8-flags=--max-old-space-size={memory_mb}",
    ]
    if import_host is not None:
        command.append(f"--allow-import={import_host}")
    command.append(runtime_path)
    if warm_standby:
        command.append("--prewarm")
    return command


def encode_ipc_request(payload: dict[str, Any], request_id: int) -> str:
    """Serialize one JSON-RPC request line terminated with a newline."""
    return json.dumps({**payload, "id": request_id}) + "\n"


def parse_ipc_response(
    response_line: str,
    *,
    operation: str,
    source: Optional[str] = None,
) -> Any:
    """Decode a single JSON-RPC response line from the Deno runtime.

    Raises:
        JSRuntimeError: If the response is invalid JSON, carries a JS error
            payload, or has an unrecognized ``type``.
    """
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
