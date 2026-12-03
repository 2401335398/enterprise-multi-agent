"""
Redis 客户端生命周期。

设计原则：

1. Redis 是可选基础设施。
   REDIS_URL 为空时，整个 Redis 功能关闭，应用行为与
   引入 Redis 之前完全一致。

2. 启动时连不上 Redis 不阻塞服务。
   只记录 warning，客户端保留下来，后续命令失败时
   由各调用方自行降级（缓存 miss / 本机限流）。
   这样本地开发不强制先启动 Redis。

3. 客户端的创建和关闭都放在 FastAPI lifespan 里。
   不要在每个请求里 new 一个 Redis 连接。
"""

from __future__ import annotations

from redis.asyncio import Redis

from app.core.config import settings


# 模块级单例。
# FastAPI 每个 worker 进程各有一份，连接池也只在本进程内共享。
_redis: Redis | None = None


def _create_client(url: str) -> Redis:
    """
    从 URL 构建异步客户端。

    decode_responses=True：缓存值按 str 返回，方便直接 JSON 反序列化。
    超时设置得比较短：Redis 故障时快速失败，不拖慢聊天请求。
    """

    return Redis.from_url(
        url,
        encoding="utf-8",
        decode_responses=True,
        socket_connect_timeout=(
            settings.redis_connect_timeout_seconds
        ),
        socket_timeout=(
            settings.redis_socket_timeout_seconds
        ),
        max_connections=(
            settings.redis_max_connections
        ),
        health_check_interval=(
            settings.redis_health_check_interval_seconds
        ),
    )


async def init_redis() -> Redis | None:
    """
    创建客户端并做一次 ping。

    返回值：
      - REDIS_URL 为空        -> None
      - 客户端创建成功        -> Redis（即使 ping 失败也返回）
      - URL 非法 / 创建失败   -> None

    ping 失败只说明 Redis 当前不可达，不代表永远不可达；
    保留客户端可以让 Redis 恢复后自动重连。
    """

    global _redis

    if _redis is not None:
        return _redis

    url = settings.redis_url.strip()

    if not url:
        print("[REDIS] disabled (REDIS_URL is empty)")
        return None

    try:
        client = _create_client(url)
    except Exception as exc:
        # URL 格式错误等配置问题：不阻塞应用启动。
        print(
            f"[REDIS] disabled (invalid client config): {exc}"
        )
        return None

    _redis = client

    try:
        await client.ping()
        print(
            f"[REDIS] connected "
            f"(namespace={settings.redis_namespace})"
        )
    except Exception as exc:
        # 保留客户端，等 Redis 恢复后继续复用。
        print(
            f"[REDIS] unavailable at startup, "
            f"will degrade per request: {exc}"
        )

    return client


def get_redis() -> Redis | None:
    """返回当前进程的 Redis 客户端；未启用时为 None。"""

    # 防止测试或运行期把 REDIS_URL 清空后，仍然复用旧客户端。
    if not settings.redis_url.strip():
        return None

    return _redis


async def close_redis() -> None:
    """关闭连接池。lifespan 退出时调用，可重复调用。"""

    global _redis

    client = _redis
    _redis = None

    if client is None:
        return

    try:
        await client.aclose()
        print("[REDIS] closed")
    except Exception as exc:
        # 关闭阶段不应因为 Redis 异常影响数据库清理。
        print(f"[REDIS] close failed: {exc}")


async def redis_status() -> str:
    """
    供 /health 使用的轻量状态。

    disabled    : REDIS_URL 未配置
    ok          : ping 成功
    unavailable : 已配置但当前不可达
    """

    client = _redis

    if client is None:
        return "disabled"

    try:
        await client.ping()
        return "ok"
    except Exception:
        return "unavailable"
