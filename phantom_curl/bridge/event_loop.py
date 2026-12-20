"""A small timer bridge for one Deno page context."""

from __future__ import annotations

import json
from typing import Optional

from phantom_curl.engine.deno_context import DenoContext


class TimerBridge:
    """Install JavaScript timer APIs and expose due callbacks to ``Page``."""

    def __init__(self, context: DenoContext) -> None:
        self._context = context
        self._context.eval("globalThis.__phantom_install_timers();")

    def run_due_timers(self) -> bool:
        """Run every timer due at the current instant and report whether any ran."""
        timer_ids = json.loads(self._context.eval("globalThis.__phantom_take_due_timers()"))
        for timer_id in timer_ids:
            self._context.eval(f"globalThis.__phantom_run_timer({int(timer_id)});")
        return bool(timer_ids)

    def milliseconds_until_next_timer(self) -> Optional[float]:
        """Return the delay before the next timer, or ``None`` when idle."""
        result = self._context.eval("globalThis.__phantom_next_timer_delay()")
        return None if result is None else float(result)
