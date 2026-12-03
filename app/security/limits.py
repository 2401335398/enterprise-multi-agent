"""
请求限流与并发限制。

RateLimiter 是进程内固定窗口实现，现在主要作为
Redis 分布式限流不可用时的降级路径，
见 app/security/rate_limit.py。

ConcurrencyLimiter 仍然是进程内实现：它控制的是
本进程同时在跑的 workflow 数，不追求跨 worker 的全局并发上限。
"""

from __future__ import annotations

import asyncio
import time

from fastapi import HTTPException

from app.core.config import settings


class RateLimiter:
    """按 principal 的固定窗口限流。"""

    def __init__(
        self,
        limit_per_minute: int,
        window_seconds: float = 60.0,
        enabled: bool | None = None,
    ):
        self.limit = limit_per_minute
        self.window_seconds = window_seconds

        # None 保持历史行为：仅 demo 模式生效。
        # 分布式限流降级路径会显式传 enabled=True。
        self.enabled = enabled

        # principal -> (窗口起点, 本窗口已用次数)
        self._buckets: dict[str, tuple[float, int]] = {}

    def _is_enabled(self) -> bool:
        if self.enabled is None:
            return settings.is_demo
        return self.enabled

    def consume(self, key: str) -> int:
        """
        用掉一次配额，返回剩余次数。超限抛 429（带 Retry-After）。

        limit <= 0 视为不限流。
        """

        if not self._is_enabled():
            return max(0, self.limit)

        if self.limit <= 0:
            return max(0, self.limit)

        now = time.monotonic()

        window_start, used = self._buckets.get(
            key, (now, 0)
        )

        if now - window_start >= self.window_seconds:
            window_start, used = now, 0

        if used >= self.limit:

            retry_after = max(
                1,
                int(
                    self.window_seconds
                    - (now - window_start)
                ),
            )

            raise HTTPException(
                status_code=429,
                detail=(
                    "Rate limit exceeded. "
                    f"Try again in {retry_after}s."
                ),
                headers={"Retry-After": str(retry_after)},
            )

        self._buckets[key] = (window_start, used + 1)

        return max(0, self.limit - (used + 1))

    def check(self, key: str) -> None:
        """用掉一次配额。超限抛 429（带 Retry-After）。"""

        self.consume(key)

    def reset(self) -> None:
        """测试用。"""
        self._buckets.clear()


class ConcurrencyLimiter:
    """
    同时在跑的 workflow 数上限。

    刻意不用 asyncio.Semaphore：Semaphore 只能阻塞等待，
    而这里要的是"满了就直接拒绝"（429），不是让请求排队堆积。
    """

    def __init__(self, max_concurrent: int):
        self.max_concurrent = max_concurrent
        self._active = 0
        self._lock = asyncio.Lock()

    @property
    def active(self) -> int:
        return self._active

    async def acquire(self) -> None:

        if not settings.is_demo:
            return

        if self.max_concurrent <= 0:
            return

        async with self._lock:

            if self._active >= self.max_concurrent:

                raise HTTPException(
                    status_code=429,
                    detail=(
                        "Too many concurrent requests, "
                        "please retry shortly."
                    ),
                    headers={"Retry-After": "5"},
                )

            self._active += 1

    async def release(self) -> None:

        if not settings.is_demo:
            return

        if self.max_concurrent <= 0:
            return

        async with self._lock:
            self._active = max(0, self._active - 1)


# ============================================================
# 单例
#
# 惰性构建：若在 import 时就把 settings 值固化进去，测试改了配置
# 也影响不到；而且配置一旦变化，实例会与 settings 不一致。
# ============================================================

_rate_limiter: RateLimiter | None = None
_concurrency_limiter: ConcurrencyLimiter | None = None


def get_rate_limiter() -> RateLimiter:

    global _rate_limiter

    if _rate_limiter is None:
        _rate_limiter = RateLimiter(
            limit_per_minute=(
                settings.demo_rate_limit_per_minute
            )
        )

    return _rate_limiter


def get_concurrency_limiter() -> ConcurrencyLimiter:

    global _concurrency_limiter

    if _concurrency_limiter is None:
        _concurrency_limiter = ConcurrencyLimiter(
            max_concurrent=(
                settings.demo_max_concurrent_requests
            )
        )

    return _concurrency_limiter


def reset_limiters() -> None:
    """按当前 settings 重建。测试用。"""

    global _rate_limiter, _concurrency_limiter

    _rate_limiter = None
    _concurrency_limiter = None
