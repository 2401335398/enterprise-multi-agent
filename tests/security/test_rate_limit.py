"""
分布式限流单元测试。

不依赖真实 Redis：
  - Redis 主路径用假的 register_script 客户端验证参数与结果映射；
  - 降级路径用进程内 RateLimiter；
  - HTTP 用例验证依赖接线和响应头。
"""

from __future__ import annotations

import asyncio

import pytest

from app.core.config import settings
from app.security import rate_limit as rate_limit_module
from app.security.auth import Principal
from app.security.rate_limit import (
    build_chat_rate_limit_key,
    build_rate_limit_identity,
    check_chat_rate_limit,
)


ALICE_KEY = "test-key-alice"
BOB_KEY = "test-key-bob"


class FakeScriptClient:
    """模拟 redis-py 的 Script 对象。"""

    def __init__(self, result=None, error=None):
        self.result = result
        self.error = error
        self.calls: list[tuple] = []

    def register_script(self, script):
        return self

    async def __call__(self, *, keys, args):
        self.calls.append((keys, args))
        if self.error is not None:
            raise self.error
        return self.result


@pytest.fixture(autouse=True)
def reset_rate_limit_state():
    rate_limit_module.reset_rate_limit_state()
    yield
    rate_limit_module.reset_rate_limit_state()


# ============================================================
# 1. 身份键
# ============================================================

def test_jwt_identity_uses_user_id_not_token(demo_mode):
    principal = Principal(
        name="alice",
        user_id="11111111-1111-1111-1111-111111111111",
        auth_method="jwt",
    )

    identity = build_rate_limit_identity(principal)

    assert identity == (
        "user:11111111-1111-1111-1111-111111111111"
    )
    assert "bearer" not in identity.lower()
    assert "token" not in identity.lower()


def test_api_key_identity_uses_principal_name(demo_mode):
    principal = Principal(
        name="alice",
        auth_method="api_key",
    )

    assert build_rate_limit_identity(principal) == "key:alice"


def test_local_identity_is_stable(demo_mode):
    principal = Principal(
        name="local",
        auth_method="local",
    )

    assert build_rate_limit_identity(principal) == "local"


def test_key_contains_namespace_route_and_identity(demo_mode):
    principal = Principal(
        name="alice",
        auth_method="api_key",
    )

    key = build_chat_rate_limit_key(principal)

    assert key == (
        f"{settings.redis_namespace}"
        ":rl:chat:key:alice"
    )


# ============================================================
# 2. Redis 主路径
# ============================================================

def test_redis_allowed_result_maps_to_decision(
    demo_mode, monkeypatch
):
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(settings, "rate_limit_per_minute", 10)
    monkeypatch.setattr(settings, "rate_limit_window_seconds", 60)

    client = FakeScriptClient(result=[1, 4, 0])
    monkeypatch.setattr(
        rate_limit_module, "get_redis", lambda: client
    )

    decision = asyncio.run(
        check_chat_rate_limit(
            Principal(name="alice", auth_method="api_key")
        )
    )

    assert decision.allowed is True
    assert decision.limit == 10
    assert decision.remaining == 4
    assert decision.retry_after == 0

    keys, args = client.calls[0]
    assert keys == [
        f"{settings.redis_namespace}:rl:chat:key:alice"
    ]
    assert args[0] == 60000
    assert args[1] == 10
    assert len(args[2]) == 32


def test_redis_denied_result_maps_to_decision(
    demo_mode, monkeypatch
):
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(settings, "rate_limit_per_minute", 10)
    monkeypatch.setattr(settings, "rate_limit_window_seconds", 60)

    client = FakeScriptClient(result=[0, 0, 7])
    monkeypatch.setattr(
        rate_limit_module, "get_redis", lambda: client
    )

    decision = asyncio.run(
        check_chat_rate_limit(
            Principal(name="alice", auth_method="api_key")
        )
    )

    assert decision.allowed is False
    assert decision.remaining == 0
    assert decision.retry_after == 7


def test_invalid_script_result_falls_back_to_local(
    demo_mode, monkeypatch
):
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(settings, "rate_limit_per_minute", 1)
    monkeypatch.setattr(settings, "rate_limit_window_seconds", 60)

    client = FakeScriptClient(result=["unexpected"])
    monkeypatch.setattr(
        rate_limit_module, "get_redis", lambda: client
    )

    principal = Principal(
        name="alice",
        auth_method="api_key",
    )

    first = asyncio.run(check_chat_rate_limit(principal))
    second = asyncio.run(check_chat_rate_limit(principal))

    assert first.allowed is True
    assert second.allowed is False
    assert second.retry_after >= 1


# ============================================================
# 3. 降级路径
# ============================================================

def test_redis_unavailable_uses_local_fallback(
    demo_mode, monkeypatch
):
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(settings, "rate_limit_per_minute", 2)
    monkeypatch.setattr(settings, "rate_limit_window_seconds", 60)
    monkeypatch.setattr(
        rate_limit_module, "get_redis", lambda: None
    )

    principal = Principal(
        name="alice",
        auth_method="api_key",
    )

    decisions = [
        asyncio.run(check_chat_rate_limit(principal))
        for _ in range(3)
    ]

    assert [d.allowed for d in decisions] == [
        True,
        True,
        False,
    ]
    assert decisions[-1].retry_after >= 1


def test_redis_error_uses_local_fallback(
    demo_mode, monkeypatch
):
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(settings, "rate_limit_per_minute", 1)
    monkeypatch.setattr(settings, "rate_limit_window_seconds", 60)

    client = FakeScriptClient(
        error=ConnectionError("redis down")
    )
    monkeypatch.setattr(
        rate_limit_module, "get_redis", lambda: client
    )

    principal = Principal(
        name="alice",
        auth_method="api_key",
    )

    first = asyncio.run(check_chat_rate_limit(principal))
    second = asyncio.run(check_chat_rate_limit(principal))

    assert first.allowed is True
    assert second.allowed is False


def test_local_fallback_is_per_identity(
    demo_mode, monkeypatch
):
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(settings, "rate_limit_per_minute", 1)
    monkeypatch.setattr(settings, "rate_limit_window_seconds", 60)
    monkeypatch.setattr(
        rate_limit_module, "get_redis", lambda: None
    )

    alice = Principal(
        name="alice",
        auth_method="api_key",
    )
    bob = Principal(
        name="bob",
        auth_method="api_key",
    )

    assert asyncio.run(
        check_chat_rate_limit(alice)
    ).allowed is True

    assert asyncio.run(
        check_chat_rate_limit(alice)
    ).allowed is False

    assert asyncio.run(
        check_chat_rate_limit(bob)
    ).allowed is True


# ============================================================
# 4. 开关
# ============================================================

def test_demo_default_enables_rate_limit(demo_mode):
    assert settings.rate_limiting_enabled is True


def test_dev_default_disables_rate_limit(dev_mode):
    assert settings.rate_limiting_enabled is False


def test_explicit_disable_skips_redis(
    demo_mode, monkeypatch
):
    monkeypatch.setattr(
        settings, "rate_limit_enabled", False
    )

    client = FakeScriptClient(result=[0, 0, 1])
    monkeypatch.setattr(
        rate_limit_module, "get_redis", lambda: client
    )

    decision = asyncio.run(
        check_chat_rate_limit(
            Principal(name="alice", auth_method="api_key")
        )
    )

    assert decision.allowed is True
    assert client.calls == []


def test_zero_limit_is_unlimited(
    demo_mode, monkeypatch
):
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(settings, "rate_limit_per_minute", 0)

    client = FakeScriptClient(result=[0, 0, 1])
    monkeypatch.setattr(
        rate_limit_module, "get_redis", lambda: client
    )

    decision = asyncio.run(
        check_chat_rate_limit(
            Principal(name="alice", auth_method="api_key")
        )
    )

    assert decision.allowed is True
    assert client.calls == []


def test_explicit_enable_works_in_dev(
    dev_mode, monkeypatch
):
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(settings, "rate_limit_per_minute", 1)
    monkeypatch.setattr(settings, "rate_limit_window_seconds", 60)
    monkeypatch.setattr(
        rate_limit_module, "get_redis", lambda: None
    )

    principal = Principal(
        name="local",
        auth_method="local",
    )

    first = asyncio.run(check_chat_rate_limit(principal))
    second = asyncio.run(check_chat_rate_limit(principal))

    assert first.allowed is True
    assert second.allowed is False


# ============================================================
# 5. HTTP 接线
# ============================================================

def test_http_returns_limit_headers(
    demo_mode, asgi, stub_workflow, monkeypatch
):
    monkeypatch.setattr(
        settings, "demo_rate_limit_per_minute", 1
    )

    alice_headers = {"X-API-Key": ALICE_KEY}

    first = asgi.post_chat(
        {"message": "one"}, headers=alice_headers
    )

    assert first.status_code == 200
    assert first.headers["X-RateLimit-Limit"] == "1"
    assert first.headers["X-RateLimit-Remaining"] == "0"

    second = asgi.post_chat(
        {"message": "two"}, headers=alice_headers
    )

    assert second.status_code == 429
    assert second.headers["Retry-After"]
    assert second.headers["X-RateLimit-Limit"] == "1"
    assert second.headers["X-RateLimit-Remaining"] == "0"

    # 一个身份打满不影响另一个身份。
    bob = asgi.post_chat(
        {"message": "three"},
        headers={"X-API-Key": BOB_KEY},
    )

    assert bob.status_code == 200


def test_dev_http_has_no_rate_limit_headers(
    dev_mode, asgi, stub_workflow
):
    response = asgi.post_chat({"message": "hi"})

    assert response.status_code == 200
    assert "X-RateLimit-Limit" not in response.headers
