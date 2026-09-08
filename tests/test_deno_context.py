"""
Tests for DenoContext — Deno-based JSContext alternative.
"""
import pytest
from phantom_curl.engine.deno_context import DenoContext
from phantom_curl.exceptions import JSRuntimeError, EngineInitError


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


def test_add_callable_not_implemented():
    """Test that add_callable raises NotImplementedError."""
    ctx = DenoContext()
    try:
        with pytest.raises(NotImplementedError):
            ctx.add_callable("test", lambda: None)
    finally:
        ctx.close()


def test_execute_pending_jobs():
    """Test that execute_pending_jobs returns 0 (stub)."""
    ctx = DenoContext()
    try:
        result = ctx.execute_pending_jobs()
        assert result == 0
    finally:
        ctx.close()