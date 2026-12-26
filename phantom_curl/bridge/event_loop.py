"""A small timer bridge for one Deno page context."""

from __future__ import annotations

from typing import Optional

from phantom_curl.engine.deno_context import DenoContext


class TimerBridge:
    """Install JavaScript timer APIs and expose due callbacks to ``Page``."""

    def __init__(self, context: DenoContext, install: bool = True) -> None:
        """Create a timer bridge for ``context``, optionally installing JS timer APIs."""
        self._context = context
        if install:
            self._context.call("timers.install")

    def run_due_timers(self) -> bool:
        """Run every timer due at the current instant and report whether any ran."""
        timer_ids = self._context.call("timers.takeDue")
        for timer_id in timer_ids:
            self._context.call("timers.run", timer_id)
        return bool(timer_ids)

    def milliseconds_until_next_timer(self) -> Optional[float]:
        """Return the delay before the next timer, or ``None`` when idle."""
        result = self._context.call("timers.nextDelay")
        return None if result is None else float(result)
