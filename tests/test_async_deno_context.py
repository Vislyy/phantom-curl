"""Tests for AsyncDenoContext — asyncio-native Deno subprocess IPC."""

from __future__ import annotations

import asyncio

import pytest

from phantom_curl.engine.async_deno_context import AsyncDenoContext
from phantom_curl.exceptions import JSRuntimeError


def test_async_deno_context_validates_limits_synchronously() -> None:
    with pytest.raises(ValueError, match="time_limit"):
        AsyncDenoContext(time_limit=0)
    with pytest.raises(ValueError, match="memory_limit"):
        AsyncDenoContext(memory_limit=-1)


@pytest.mark.asyncio
async def test_async_deno_context_eval_types_and_lazy_start() -> None:
    ctx = AsyncDenoContext()
    assert not ctx.is_alive
    try:
        # First eval triggers lazy start() automatically.
        assert await ctx.eval("2 + 2") == 4
        assert ctx.is_alive
        assert await ctx.eval("'hello'.toUpperCase()") == "HELLO"
        assert await ctx.eval("[1, 2, 3].map(x => x * 2)") == [2, 4, 6]
        assert await ctx.eval("({ name: 'Async', ok: true })") == {"name": "Async", "ok": True}
        assert await ctx.eval("null") is None
        assert await ctx.eval("undefined") is None
        assert ctx.execute_pending_jobs() == 0
    finally:
        await ctx.close()

    assert not ctx.is_alive


@pytest.mark.asyncio
async def test_async_deno_context_serializes_concurrent_calls_on_same_context() -> None:
    """Multiple concurrent eval() calls on one context must serialize cleanly via asyncio.Lock."""
    async with AsyncDenoContext() as ctx:
        assert ctx.is_alive
        results = await asyncio.gather(
            *(ctx.eval(f"{i} * {i}") for i in range(1, 11))
        )
        assert results == [i * i for i in range(1, 11)]


@pytest.mark.asyncio
async def test_async_deno_context_runs_multiple_contexts_concurrently_and_isolated() -> None:
    async with AsyncDenoContext() as ctx1, AsyncDenoContext() as ctx2:
        await asyncio.gather(
            ctx1.eval("globalThis.owner = 'ctx1'"),
            ctx2.eval("globalThis.owner = 'ctx2'"),
        )
        res1, res2 = await asyncio.gather(
            ctx1.eval("globalThis.owner"),
            ctx2.eval("globalThis.owner"),
        )
        assert res1 == "ctx1"
        assert res2 == "ctx2"


@pytest.mark.asyncio
async def test_async_deno_context_handles_large_payload_above_default_64k_stream_limit() -> None:
    """Responses larger than asyncio's default 64 KiB StreamReader limit must succeed."""
    async with AsyncDenoContext() as ctx:
        big = await ctx.eval("'A'.repeat(200000)")
        assert isinstance(big, str)
        assert len(big) == 200_000


@pytest.mark.asyncio
async def test_async_deno_context_does_not_deadlock_on_large_stderr_output() -> None:
    async with AsyncDenoContext() as ctx:
        result = await ctx.eval(
            """
            const chunk = 'x'.repeat(4096);
            for (let i = 0; i < 40; i++) {
                console.log(chunk);
            }
            'completed';
            """
        )
        assert result == "completed"


@pytest.mark.asyncio
async def test_async_deno_context_errors_sandbox_and_call_validation() -> None:
    async with AsyncDenoContext() as ctx:
        assert await ctx.eval("typeof Deno") == "undefined"
        assert await ctx.eval("'Deno' in globalThis") is False

        with pytest.raises(JSRuntimeError, match="Boom"):
            await ctx.eval("throw new Error('Boom')")

        with pytest.raises(ValueError):
            await ctx.call("")

        with pytest.raises(JSRuntimeError, match="Unknown RPC method"):
            await ctx.call("nonexistent.method")

        # Context remains healthy after handled JS errors.
        assert await ctx.eval("10 + 5") == 15


@pytest.mark.asyncio
async def test_async_deno_context_init_dom_and_warm_reset() -> None:
    async with AsyncDenoContext(warm_standby=True) as ctx:
        assert ctx._process is not None
        pid = ctx._process.pid

        await ctx.init_dom("<html><body><h1>Hello Async</h1></body></html>", "https://example.com")
        assert await ctx.eval("document.querySelector('h1').textContent") == "Hello Async"
        await ctx.eval("globalThis.persisted = 'yes'; const scopedVal = 1;")

        await ctx.reset()
        assert ctx._process is not None
        assert ctx._process.pid == pid
        assert await ctx.eval("typeof globalThis.persisted") == "undefined"
        assert await ctx.eval("const scopedVal = 2; scopedVal") == 2


@pytest.mark.asyncio
async def test_async_deno_context_enforces_time_limit_and_rejects_after_close() -> None:
    ctx = AsyncDenoContext(time_limit=0.5)
    try:
        with pytest.raises(JSRuntimeError, match="timed out"):
            await ctx.eval("while (true) {}")

        assert not ctx.is_alive
        assert ctx._process is None

        with pytest.raises(JSRuntimeError, match="not running"):
            await ctx.eval("1 + 1")
    finally:
        await ctx.close()
        await ctx.close()  # Idempotent close


@pytest.mark.asyncio
async def test_async_deno_context_cancellation_kills_stuck_subprocess() -> None:
    ctx = AsyncDenoContext(time_limit=10.0)
    await ctx.start()
    task = asyncio.create_task(ctx.eval("while (true) {}"))
    await asyncio.sleep(0.1)
    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await task

    assert not ctx.is_alive
    assert ctx._process is None
    await ctx.close()
