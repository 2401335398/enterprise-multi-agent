"""
RAG Cache Aside 单元测试。

不连接真实 Redis，也不加载 embedding / reranker。
"""

from __future__ import annotations

import asyncio
import json

import pytest
from redis.exceptions import ConnectionError as RedisConnectionError

from app.cache import rag as cache_module
from app.cache.keys import build_retrieval_cache_key
from app.cache.rag import (
    get_or_compute_retrieval,
)
from app.core.config import settings


class FakeRedis:
    def __init__(self):
        self.data: dict[str, str] = {}
        self.ttls: dict[str, int | None] = {}
        self.get_calls = 0
        self.set_calls = 0
        self.get_error: Exception | None = None
        self.set_error: Exception | None = None

    async def get(self, key: str):
        self.get_calls += 1
        if self.get_error is not None:
            raise self.get_error
        return self.data.get(key)

    async def set(
        self,
        key: str,
        value: str,
        ex: int | None = None,
    ):
        self.set_calls += 1
        if self.set_error is not None:
            raise self.set_error
        self.data[key] = value
        self.ttls[key] = ex
        return True


@pytest.fixture
def cache_settings(monkeypatch):
    monkeypatch.setattr(settings, "redis_key_prefix", "ema")
    monkeypatch.setattr(settings, "app_mode", "dev")
    monkeypatch.setattr(settings, "rag_cache_enabled", True)
    monkeypatch.setattr(settings, "rag_cache_ttl_seconds", 300)


@pytest.fixture
def fake_redis(monkeypatch, cache_settings):
    fake = FakeRedis()
    monkeypatch.setattr(
        cache_module,
        "get_redis",
        lambda: fake,
    )
    return fake


def _result(text: str = "public knowledge") -> list[dict]:
    return [
        {
            "id": "chunk-1",
            "text": text,
            "metadata": {"file_name": "handbook.md"},
        }
    ]


# ============================================================
# key 规范
# ============================================================

def test_cache_key_does_not_contain_raw_query(cache_settings):
    key = build_retrieval_cache_key(
        rewritten_query="alice private question",
        filters=None,
        index_version="v1",
    )

    assert "alice" not in key
    assert "private" not in key
    assert "question" not in key


def test_cache_key_normalizes_filter_order(cache_settings):
    first = build_retrieval_cache_key(
        "query",
        {"b": 2, "a": 1},
        "v1",
    )
    second = build_retrieval_cache_key(
        "query",
        {"a": 1, "b": 2},
        "v1",
    )

    assert first == second


def test_cache_key_changes_with_index_version(cache_settings):
    first = build_retrieval_cache_key("q", None, "v1")
    second = build_retrieval_cache_key("q", None, "v2")

    assert first != second


# ============================================================
# Cache Aside
# ============================================================

def test_hit_skips_compute(fake_redis):
    calls = 0

    def compute():
        nonlocal calls
        calls += 1
        return _result()

    async def scenario():
        first = await get_or_compute_retrieval(
            "q", None, "v1", compute
        )
        second = await get_or_compute_retrieval(
            "q", None, "v1", compute
        )
        return first, second

    first, second = asyncio.run(scenario())

    assert calls == 1
    assert first == second
    assert fake_redis.set_calls == 1
    assert list(fake_redis.ttls.values()) == [300]


def test_empty_result_is_cached(fake_redis):
    calls = 0

    def compute():
        nonlocal calls
        calls += 1
        return []

    async def scenario():
        first = await get_or_compute_retrieval(
            "q", None, "v1", compute
        )
        second = await get_or_compute_retrieval(
            "q", None, "v1", compute
        )
        return first, second

    first, second = asyncio.run(scenario())

    assert first == []
    assert second == []
    assert calls == 1


def test_cache_disabled_bypasses_redis(
    monkeypatch,
    fake_redis,
):
    monkeypatch.setattr(
        settings,
        "rag_cache_enabled",
        False,
    )

    calls = 0

    def compute():
        nonlocal calls
        calls += 1
        return _result()

    async def scenario():
        await get_or_compute_retrieval(
            "q", None, "v1", compute
        )
        await get_or_compute_retrieval(
            "q", None, "v1", compute
        )

    asyncio.run(scenario())

    assert calls == 2
    assert fake_redis.get_calls == 0
    assert fake_redis.set_calls == 0


def test_zero_ttl_disables_cache(
    monkeypatch,
    fake_redis,
):
    monkeypatch.setattr(
        settings,
        "rag_cache_ttl_seconds",
        0,
    )

    calls = 0

    def compute():
        nonlocal calls
        calls += 1
        return _result()

    async def scenario():
        await get_or_compute_retrieval(
            "q", None, "v1", compute
        )
        await get_or_compute_retrieval(
            "q", None, "v1", compute
        )

    asyncio.run(scenario())

    assert calls == 2
    assert fake_redis.get_calls == 0


def test_read_error_falls_back_to_compute(
    fake_redis,
):
    fake_redis.get_error = RedisConnectionError(
        "redis down"
    )

    calls = 0

    def compute():
        nonlocal calls
        calls += 1
        return _result("from source")

    async def scenario():
        return await get_or_compute_retrieval(
            "q", None, "v1", compute
        )

    result = asyncio.run(scenario())

    assert calls == 1
    assert result[0]["text"] == "from source"


def test_write_error_does_not_break_result(
    fake_redis,
):
    fake_redis.set_error = RedisConnectionError(
        "redis down"
    )

    async def scenario():
        return await get_or_compute_retrieval(
            "q",
            None,
            "v1",
            lambda: _result("still works"),
        )

    result = asyncio.run(scenario())

    assert result[0]["text"] == "still works"


def test_corrupt_cache_value_is_treated_as_miss(
    fake_redis,
):
    key = build_retrieval_cache_key("q", None, "v1")
    fake_redis.data[key] = "not-json"

    calls = 0

    def compute():
        nonlocal calls
        calls += 1
        return _result()

    async def scenario():
        return await get_or_compute_retrieval(
            "q", None, "v1", compute
        )

    result = asyncio.run(scenario())

    assert calls == 1
    assert result == _result()
    assert json.loads(fake_redis.data[key]) == _result()


def test_invalid_cache_shape_is_treated_as_miss(
    fake_redis,
):
    key = build_retrieval_cache_key("q", None, "v1")
    fake_redis.data[key] = json.dumps(
        [{"id": "missing-text"}]
    )

    calls = 0

    def compute():
        nonlocal calls
        calls += 1
        return _result()

    asyncio.run(
        get_or_compute_retrieval(
            "q", None, "v1", compute
        )
    )

    assert calls == 1


def test_unserializable_filters_bypass_cache(
    fake_redis,
):
    calls = 0

    def compute():
        nonlocal calls
        calls += 1
        return _result()

    async def scenario():
        return await get_or_compute_retrieval(
            "q",
            {"unsupported": {1, 2, 3}},
            "v1",
            compute,
        )

    result = asyncio.run(scenario())

    assert calls == 1
    assert result == _result()
    assert fake_redis.get_calls == 0
    assert fake_redis.set_calls == 0
