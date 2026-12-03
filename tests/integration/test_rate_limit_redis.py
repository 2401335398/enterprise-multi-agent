"""
真实 Redis 的分布式限流集成测试。

默认跳过；需要显式提供测试实例：

    REDIS_TEST_URL=redis://127.0.0.1:6379/15 \
        python -m pytest tests/integration/test_rate_limit_redis.py -v

建议指向单独的 DB（例如 /15），不要指向应用正在使用的 DB。
测试只操作自己唯一的 key 前缀，结束后删除这些 key。
"""

from __future__ import annotations

import asyncio
import itertools
import os
import uuid

import pytest
from redis.asyncio import Redis

from app.core.config import settings
from app.security import rate_limit as rate_limit_module
from app.security.auth import Principal
from app.security.rate_limit import (
    build_chat_rate_limit_key,
    check_chat_rate_limit,
)


REDIS_TEST_URL = os.getenv("REDIS_TEST_URL", "").strip()

pytestmark = pytest.mark.skipif(
    not REDIS_TEST_URL,
    reason="REDIS_TEST_URL is not set",
)


def _configure(monkeypatch, limit: int, window_seconds: int = 60) -> str:
    prefix = f"ema-test-{uuid.uuid4().hex[:8]}"

    monkeypatch.setattr(settings, "app_mode", "test")
    monkeypatch.setattr(settings, "redis_key_prefix", prefix)
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(settings, "rate_limit_per_minute", limit)
    monkeypatch.setattr(
        settings, "rate_limit_window_seconds", window_seconds
    )

    rate_limit_module.reset_rate_limit_state()

    return prefix


async def _delete_test_keys(client: Redis, prefix: str) -> None:
    keys = [
        key
        async for key in client.scan_iter(
            match=f"{prefix}:*"
        )
    ]

    if keys:
        await client.delete(*keys)


def _client() -> Redis:
    return Redis.from_url(
        REDIS_TEST_URL,
        decode_responses=True,
    )


def test_sliding_window_allows_exact_limit(monkeypatch):
    async def scenario():
        prefix = _configure(monkeypatch, limit=3)
        client = _client()
        monkeypatch.setattr(
            rate_limit_module, "get_redis", lambda: client
        )
        principal = Principal(
            name="alice",
            auth_method="api_key",
        )

        try:
            decisions = [
                await check_chat_rate_limit(principal)
                for _ in range(4)
            ]

            assert [d.allowed for d in decisions] == [
                True,
                True,
                True,
                False,
            ]
            assert decisions[0].remaining == 2
            assert decisions[1].remaining == 1
            assert decisions[2].remaining == 0
            assert decisions[3].retry_after >= 1

            keys = [
                key
                async for key in client.scan_iter(
                    match=f"{prefix}:*"
                )
            ]

            assert keys == [
                build_chat_rate_limit_key(principal)
            ]
        finally:
            await _delete_test_keys(client, prefix)
            await client.aclose()
            rate_limit_module.reset_rate_limit_state()

    asyncio.run(scenario())


def test_window_resets_after_expiry(monkeypatch):
    async def scenario():
        prefix = _configure(
            monkeypatch,
            limit=1,
            window_seconds=1,
        )
        client = _client()
        monkeypatch.setattr(
            rate_limit_module, "get_redis", lambda: client
        )
        principal = Principal(
            name="alice",
            auth_method="api_key",
        )

        try:
            assert (
                await check_chat_rate_limit(principal)
            ).allowed is True

            denied = await check_chat_rate_limit(principal)
            assert denied.allowed is False
            assert denied.retry_after >= 1

            await asyncio.sleep(1.2)

            assert (
                await check_chat_rate_limit(principal)
            ).allowed is True
        finally:
            await _delete_test_keys(client, prefix)
            await client.aclose()
            rate_limit_module.reset_rate_limit_state()

    asyncio.run(scenario())


def test_concurrent_requests_share_one_quota(monkeypatch):
    async def scenario():
        prefix = _configure(monkeypatch, limit=50)
        client = _client()
        monkeypatch.setattr(
            rate_limit_module, "get_redis", lambda: client
        )
        principal = Principal(
            name="alice",
            auth_method="api_key",
        )

        try:
            decisions = await asyncio.gather(
                *[
                    check_chat_rate_limit(principal)
                    for _ in range(200)
                ]
            )

            allowed = sum(
                1 for decision in decisions
                if decision.allowed
            )

            # Lua 脚本原子执行：200 个并发请求最多放行 50 个。
            assert allowed == 50
        finally:
            await _delete_test_keys(client, prefix)
            await client.aclose()
            rate_limit_module.reset_rate_limit_state()

    asyncio.run(scenario())


def test_two_clients_share_one_quota(monkeypatch):
    async def scenario():
        prefix = _configure(monkeypatch, limit=40)
        first_client = _client()
        second_client = _client()

        clients = [first_client, second_client]
        rotation = itertools.count()

        monkeypatch.setattr(
            rate_limit_module,
            "get_redis",
            lambda: clients[next(rotation) % 2],
        )

        principal = Principal(
            name="alice",
            auth_method="api_key",
        )

        try:
            decisions = await asyncio.gather(
                *[
                    check_chat_rate_limit(principal)
                    for _ in range(100)
                ]
            )

            allowed = sum(
                1 for decision in decisions
                if decision.allowed
            )

            # 两个独立客户端/连接池，但共享同一个 Redis key。
            assert allowed == 40
        finally:
            await _delete_test_keys(first_client, prefix)
            await first_client.aclose()
            await second_client.aclose()
            rate_limit_module.reset_rate_limit_state()

    asyncio.run(scenario())


def test_identity_does_not_leak_credentials(monkeypatch):
    async def scenario():
        prefix = _configure(monkeypatch, limit=10)
        client = _client()
        monkeypatch.setattr(
            rate_limit_module, "get_redis", lambda: client
        )
        principal = Principal(
            name="alice",
            user_id="11111111-1111-1111-1111-111111111111",
            auth_method="jwt",
        )

        try:
            await check_chat_rate_limit(principal)

            keys = [
                key
                async for key in client.scan_iter(
                    match=f"{prefix}:*"
                )
            ]

            assert len(keys) == 1
            assert keys[0].endswith(
                ":rl:chat:user:"
                "11111111-1111-1111-1111-111111111111"
            )
            assert "alice" not in keys[0]
        finally:
            await _delete_test_keys(client, prefix)
            await client.aclose()
            rate_limit_module.reset_rate_limit_state()

    asyncio.run(scenario())
