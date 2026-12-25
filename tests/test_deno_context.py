"""
Tests for DenoContext — Deno-based JSContext alternative.
"""
import pytest
from phantom_curl.engine.deno_context import DenoContext
from phantom_curl.exceptions import JSRuntimeError


def test_deno_context_creation():
    """Test that DenoContext can be created and closed."""
    ctx = DenoContext()
    assert ctx is not None
    ctx.close()


def test_eval_simple_math():
    """Test evaluating simple mathematical expressions."""
    ctx = DenoContext()
    try:
        assert ctx.eval("2 + 2") == 4
        assert ctx.eval("10 * 5") == 50
        assert ctx.eval("100 / 4") == 25
    finally:
        ctx.close()


def test_eval_strings():
    """Test string operations."""
    ctx = DenoContext()
    try:
        assert ctx.eval("'hello'.toUpperCase()") == "HELLO"
        assert ctx.eval("'WORLD'.toLowerCase()") == "world"
        assert ctx.eval("'a' + 'b' + 'c'") == "abc"
    finally:
        ctx.close()


def test_eval_arrays():
    """Test array operations."""
    ctx = DenoContext()
    try:
        assert ctx.eval("[1, 2, 3]") == [1, 2, 3]
        assert ctx.eval("[1, 2, 3].map(x => x * 2)") == [2, 4, 6]
        assert ctx.eval("[1, 2, 3].filter(x => x > 1)") == [2, 3]
    finally:
        ctx.close()


def test_eval_objects():
    """Test object creation and manipulation."""
    ctx = DenoContext()
    try:
        result = ctx.eval("({name: 'Test', value: 42})")
        assert result == {"name": "Test", "value": 42}

        result = ctx.eval("({a: 1, b: 2, c: 3})")
        assert result == {"a": 1, "b": 2, "c": 3}
    finally:
        ctx.close()


def test_eval_null_and_undefined():
    """Test null and undefined values."""
    ctx = DenoContext()
    try:
        assert ctx.eval("null") is None
        assert ctx.eval("undefined") is None
    finally:
        ctx.close()


def test_eval_boolean():
    """Test boolean values."""
    ctx = DenoContext()
    try:
        assert ctx.eval("true") is True
        assert ctx.eval("false") is False
        assert ctx.eval("1 > 0") is True
        assert ctx.eval("1 < 0") is False
    finally:
        ctx.close()


def test_eval_error_handling():
    """Test that JS errors are converted to JSRuntimeError."""
    ctx = DenoContext()
    try:
        with pytest.raises(JSRuntimeError) as exc_info:
            ctx.eval("throw new Error('Test error')")

        assert "Test error" in str(exc_info.value)
    finally:
        ctx.close()


def test_eval_syntax_error():
    """Test that syntax errors are handled."""
    ctx = DenoContext()
    try:
        with pytest.raises(JSRuntimeError):
            ctx.eval("this is invalid syntax {{{")
    finally:
        ctx.close()


def test_multiple_evals():
    """Test that multiple evals work sequentially."""
    ctx = DenoContext()
    try:
        assert ctx.eval("1 + 1") == 2
        assert ctx.eval("2 + 2") == 4
        assert ctx.eval("3 + 3") == 6
        assert ctx.eval("4 + 4") == 8
    finally:
        ctx.close()


def test_context_isolation():
    """Test that different contexts are isolated."""
    ctx1 = DenoContext()
    ctx2 = DenoContext()
    try:
        # Set variable in ctx1
        ctx1.eval("globalThis.testVar = 42")

        # Should not be visible in ctx2
        result = ctx2.eval("typeof globalThis.testVar")
        assert result == "undefined"
    finally:
        ctx1.close()
        ctx2.close()


def test_execute_pending_jobs():
    """Test that execute_pending_jobs returns 0 (stub)."""
    ctx = DenoContext()
    try:
        result = ctx.execute_pending_jobs()
        assert result == 0
    finally:
        ctx.close()


def test_eval_enforces_time_limit():
    """Test that an infinite loop is aborted when time_limit is exceeded."""
    ctx = DenoContext(time_limit=0.5)
    try:
        with pytest.raises(JSRuntimeError, match="timed out"):
            ctx.eval("while (true) {}")
        assert ctx._process is None
    finally:
        ctx.close()


def test_eval_survives_unhandled_promise_rejection():
    """Test that unhandled Promise rejections do not crash the Deno process."""
    with DenoContext() as ctx:
        assert ctx.eval("Promise.reject(new Error('boom')); 'ok'") == "ok"
        assert ctx.eval("1 + 1") == 2


def test_eval_does_not_deadlock_on_large_console_output():
    """Test that heavy console output to stderr never fills the pipe and deadlocks."""
    with DenoContext() as ctx:
        result = ctx.eval(
            """
            const chunk = 'x'.repeat(4096);
            for (let i = 0; i < 40; i++) {
                console.log(chunk);
            }
            'completed';
            """
        )
        assert result == "completed"


def test_deno_global_is_hidden_from_page_scripts():
    """Test that the Deno namespace is not exposed to untrusted JavaScript."""
    with DenoContext() as ctx:
        assert ctx.eval("typeof Deno") == "undefined"
        assert ctx.eval("'Deno' in globalThis") is False


def test_eval_handles_circular_plain_objects():
    """Test that circular objects serialize cleanly without overflowing the stack."""
    with DenoContext() as ctx:
        result = ctx.eval("(() => { const obj = { name: 'loop' }; obj.self = obj; return obj; })()")
        assert result == {"name": "loop", "self": "[Circular]"}


def test_deno_context_manager_closes_subprocess():
    """Test that exiting a `with DenoContext()` block closes the subprocess."""
    with DenoContext() as ctx:
        assert ctx.eval("40 + 2") == 42
        assert ctx._process is not None
    assert ctx._process is None


def test_global_this_does_not_leak_phantom_bridge_helpers():
    """Test that internal RPC bridge helpers are not exposed on globalThis."""
    with DenoContext() as ctx:
        ctx.init_dom("<html><body><h1>Clean</h1></body></html>", "https://example.com")
        ctx.call("page.init", {"cookieString": "", "localStorageEntries": [], "sessionStorageEntries": []})
        leaked = ctx.eval("Object.getOwnPropertyNames(globalThis).filter(k => k.startsWith('__phantom'))")
        assert leaked == []


def test_call_validates_method_and_reports_unknown_rpc():
    """Test that DenoContext.call rejects empty names and unknown RPC methods."""
    with DenoContext() as ctx:
        with pytest.raises(ValueError):
            ctx.call("")
        with pytest.raises(JSRuntimeError, match="Unknown RPC method"):
            ctx.call("nonexistent.method")


def test_reset_swaps_to_clean_v8_worker_isolate():
    """Test that reset() clears globalThis and lexical const/let state in one OS process."""
    with DenoContext(warm_standby=True) as ctx:
        assert ctx._process is not None
        pid = ctx._process.pid
        ctx.eval("globalThis.persisted = 'yes'; const isolatedConst = 1;")
        assert ctx.eval("globalThis.persisted") == "yes"

        ctx.reset()
        assert ctx._process is not None
        assert ctx._process.pid == pid
        assert ctx.eval("typeof globalThis.persisted") == "undefined"
        assert ctx.eval("const isolatedConst = 2; isolatedConst") == 2


