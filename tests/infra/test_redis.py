"""
Redis 基础设施单元测试。

不连接真实 Redis：客户端用 Fake 替换。
真实 Redis 的集成测试会放在 tests/integration。
"""

from __future__ import annotations

import asyncio

import pytest
from redis.exceptions import ConnectionError as RedisConnectionError

from app.core.config import settings
from app.infra import redis as redis_module


class FakeRedis:
    def __init__(self, ping_error: Exception | None = None):
        self.ping_error = ping_error
        self.closed = False
        self.ping_count = 0

    async def ping(self):
        self.ping_count += 1
        if self.ping_error is not None:
            raise self.ping_error
        return True

    async def aclose(self):
        self.closed = True


@pytest.fixture(autouse=True)
def reset_redis_client():
    """每个测试都从"未初始化"开始，避免模块级单例互相影响。"""

    redis_module._redis = None
    yield
    redis_module._redis = None


def test_namespace_includes_prefix_and_mode(monkeypatch):
    monkeypatch.setattr(settings, "redis_key_prefix", "ema")
    monkeypatch.setattr(settings, "app_mode", "demo")

    assert settings.redis_namespace == "ema:demo"


def test_redis_disabled_when_url_is_empty(monkeypatch):
    monkeypatch.setattr(settings, "redis_url", "")

    async def scenario():
        assert await redis_module.init_redis() is None
        assert redis_module.get_redis() is None
        assert await redis_module.redis_status() == "disabled"

    asyncio.run(scenario())


def test_init_keeps_client_when_ping_fails(monkeypatch):
    """
    Redis 当前不可达时仍保留客户端：
    Redis 恢复后可以自动重连，不需要重启应用。
    """

    fake = FakeRedis(
        ping_error=RedisConnectionError("redis is down")
    )

    monkeypatch.setattr(
        settings,
        "redis_url",
        "redis://127.0.0.1:6379/0",
    )
    monkeypatch.setattr(
        redis_module,
        "_create_client",
        lambda url: fake,
    )

    async def scenario():
        client = await redis_module.init_redis()

        assert client is fake
        assert redis_module.get_redis() is fake
        assert await redis_module.redis_status() == "unavailable"

        await redis_module.close_redis()

    asyncio.run(scenario())

    assert fake.closed is True
    assert redis_module.get_redis() is None


def test_redis_status_is_ok_when_ping_succeeds(monkeypatch):
    fake = FakeRedis()

    monkeypatch.setattr(
        settings,
        "redis_url",
        "redis://127.0.0.1:6379/0",
    )
    monkeypatch.setattr(
        redis_module,
        "_create_client",
        lambda url: fake,
    )

    async def scenario():
        await redis_module.init_redis()
        assert await redis_module.redis_status() == "ok"
        await redis_module.close_redis()

    asyncio.run(scenario())


def test_invalid_client_config_disables_redis(monkeypatch):
    """
    URL 格式错误属于配置问题：记录日志并关闭功能，
    不阻塞应用启动。
    """

    monkeypatch.setattr(
        settings,
        "redis_url",
        "not-a-redis-url",
    )

    def raise_value_error(url: str):
        raise ValueError("invalid redis url")

    monkeypatch.setattr(
        redis_module,
        "_create_client",
        raise_value_error,
    )

    async def scenario():
        assert await redis_module.init_redis() is None
        assert redis_module.get_redis() is None

    asyncio.run(scenario())
