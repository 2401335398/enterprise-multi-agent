"""
聊天接口的分布式限流。

主路径：Redis + Lua 滑动窗口。
  - 检查、计数、写入在同一个原子脚本里完成；
  - 多个 uvicorn worker 共享同一个 Redis key，配额不会翻倍；
  - 用 Redis 服务端 TIME，避免多台机器本地时钟不一致。

降级：Redis 未配置或命令失败时，退回进程内固定窗口
（app/security/limits.py 的 RateLimiter）。降级期间的配额
按进程计算，Redis 恢复后自动回到共享配额。

身份键：
  - JWT      -> user:{user_id}
  - API Key  -> key:{principal.name}
  - dev 本地 -> local

key 里不放原始 token、原始 API Key、session_id 或客户端 IP。
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Response

from app.core.config import settings
from app.infra.redis import get_redis
from app.security.auth import Principal, require_principal
from app.security.limits import RateLimiter


# KEYS[1] 限流 key
# ARGV[1] 窗口长度（毫秒）
# ARGV[2] 窗口内允许次数
# ARGV[3] 本次请求的唯一 id
#
# 返回 {allowed, remaining, retry_after_seconds}
RATE_LIMIT_SCRIPT = """
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local key = KEYS[1]
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local member = tostring(now) .. ':' .. ARGV[3]

-- 滑动窗口：先清掉窗口外的旧记录。
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)

local count = redis.call('ZCARD', key)

if count >= limit then
    -- 最早一条记录滑出窗口时才会有新配额。
    local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
    local retry_ms = 0
    if oldest[2] then
        retry_ms = tonumber(oldest[2]) + window - now
    end
    local retry_after = math.max(1, math.ceil(retry_ms / 1000))
    redis.call('PEXPIRE', key, window + 1000)
    return {0, 0, retry_after}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window + 1000)

return {1, limit - count - 1, 0}
"""


@dataclass(frozen=True)
class RateLimitDecision:
    allowed: bool
    limit: int
    remaining: int
    retry_after: int = 0


_script = None
_script_client = None

_fallback_limiter: RateLimiter | None = None
_fallback_config: tuple[int, int] | None = None


def build_rate_limit_identity(
    principal: Principal,
) -> str:
    """把鉴权身份映射成不含凭据的限流身份。"""

    if principal.auth_method == "jwt":
        if principal.user_id:
            return f"user:{principal.user_id}"
        # 理论上 JWT principal 一定有 user_id；兜底也不使用原始 token。
        return f"user-name:{principal.name}"

    if principal.auth_method == "api_key":
        return f"key:{principal.name}"

    if principal.auth_method == "local":
        return "local"

    # 未来新增鉴权方式时的安全兜底，避免和 local 共用一个桶。
    return f"principal:{principal.auth_method}:{principal.name}"


def build_chat_rate_limit_key(
    principal: Principal,
) -> str:
    return (
        f"{settings.redis_namespace}"
        f":rl:chat:{build_rate_limit_identity(principal)}"
    )


def _get_script(client):
    global _script, _script_client

    # client 在应用生命周期内通常不变；测试里可能换成另一个客户端。
    if _script is None or _script_client is not client:
        _script = client.register_script(RATE_LIMIT_SCRIPT)
        _script_client = client

    return _script


async def _check_redis(
    client,
    key: str,
    limit: int,
    window_seconds: int,
) -> tuple[bool, int, int]:
    window_ms = max(1, window_seconds * 1000)

    script = _get_script(client)

    result = await script(
        keys=[key],
        args=[
            window_ms,
            limit,
            uuid.uuid4().hex,
        ],
    )

    if (
        not isinstance(result, (list, tuple))
        or len(result) < 3
    ):
        raise ValueError(
            f"unexpected rate limit script result: {result!r}"
        )

    return (
        int(result[0]) != 0,
        max(0, int(result[1])),
        max(0, int(result[2])),
    )


def _get_fallback_limiter(
    limit: int,
    window_seconds: int,
) -> RateLimiter:
    global _fallback_limiter, _fallback_config

    config = (limit, max(1, window_seconds))

    # 配置变化时重建，避免沿用旧限额。
    if (
        _fallback_limiter is None
        or _fallback_config != config
    ):
        _fallback_limiter = RateLimiter(
            limit_per_minute=config[0],
            window_seconds=config[1],
            enabled=True,
        )
        _fallback_config = config

    return _fallback_limiter


def _check_local(
    principal: Principal,
    limit: int,
    window_seconds: int,
) -> RateLimitDecision:
    limiter = _get_fallback_limiter(
        limit,
        window_seconds,
    )

    try:
        remaining = limiter.consume(
            build_rate_limit_identity(principal)
        )
    except HTTPException as exc:
        retry_after = 1
        if exc.headers:
            try:
                retry_after = int(
                    exc.headers.get("Retry-After", "1")
                )
            except (TypeError, ValueError):
                retry_after = 1

        return RateLimitDecision(
            allowed=False,
            limit=limit,
            remaining=0,
            retry_after=max(1, retry_after),
        )

    return RateLimitDecision(
        allowed=True,
        limit=limit,
        remaining=max(0, remaining),
    )


async def check_chat_rate_limit(
    principal: Principal,
) -> RateLimitDecision:
    """
    检查并消费一次聊天配额。

    禁用或 limit <= 0 时直接放行；Redis 失败时用本机固定窗口降级。
    """

    limit = max(
        0,
        int(settings.rate_limit_per_minute_value),
    )
    window_seconds = max(
        1,
        int(settings.rate_limit_window_seconds),
    )

    if not settings.rate_limiting_enabled:
        return RateLimitDecision(
            allowed=True,
            limit=limit,
            remaining=limit,
        )

    if limit <= 0:
        return RateLimitDecision(
            allowed=True,
            limit=0,
            remaining=0,
        )

    client = get_redis()

    if client is None:
        return _check_local(
            principal,
            limit,
            window_seconds,
        )

    key = build_chat_rate_limit_key(principal)

    try:
        allowed, remaining, retry_after = (
            await _check_redis(
                client,
                key,
                limit,
                window_seconds,
            )
        )
    except Exception as exc:
        print(
            f"[RATE LIMIT] redis failed, "
            f"local fallback: "
            f"{type(exc).__name__}: {exc}"
        )
        return _check_local(
            principal,
            limit,
            window_seconds,
        )

    decision = RateLimitDecision(
        allowed=allowed,
        limit=limit,
        remaining=remaining,
        retry_after=retry_after,
    )

    if not allowed:
        print(
            f"[RATE LIMIT] denied "
            f"identity={build_rate_limit_identity(principal)} "
            f"retry_after={retry_after}s"
        )

    return decision


async def enforce_chat_rate_limit(
    response: Response,
    principal: Principal = Depends(require_principal),
) -> None:
    """
    POST /api/chat 的 FastAPI 依赖。

    放在路由依赖里，保证执行顺序是：
    鉴权 -> 限流 -> 并发闸 -> 请求级超时。
    """

    if (
        not settings.rate_limiting_enabled
        or settings.rate_limit_per_minute_value <= 0
    ):
        return

    decision = await check_chat_rate_limit(principal)

    response.headers["X-RateLimit-Limit"] = str(
        decision.limit
    )
    response.headers["X-RateLimit-Remaining"] = str(
        max(0, decision.remaining)
    )

    if decision.allowed:
        return

    retry_after = max(1, decision.retry_after)

    raise HTTPException(
        status_code=429,
        detail=(
            "Rate limit exceeded. "
            f"Try again in {retry_after}s."
        ),
        headers={
            "Retry-After": str(retry_after),
            "X-RateLimit-Limit": str(decision.limit),
            "X-RateLimit-Remaining": "0",
        },
    )


def reset_rate_limit_state() -> None:
    """测试用：清掉脚本缓存和本机降级窗口。"""

    global _script, _script_client
    global _fallback_limiter, _fallback_config

    _script = None
    _script_client = None
    _fallback_limiter = None
    _fallback_config = None
