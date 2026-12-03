"""
RAG 检索结果的 Cache Aside。

只缓存 hybrid_retrieve 的公共知识块结果：

    results = [
        {"id": ..., "text": ..., "metadata": ..., "rrf_score": ...},
        ...
    ]

不缓存：
  - 原始 query / rewritten query
  - conversation_context
  - Memory / session_id
  - 用户、token、API Key 等任何凭据

Redis 故障时全部按 miss 处理，检索照常走原链路。
"""

from __future__ import annotations

import json
from collections.abc import Callable

from app.cache.keys import (
    build_retrieval_cache_key,
)
from app.core.config import settings
from app.infra.redis import get_redis


def _cache_enabled() -> bool:
    return (
        settings.rag_cache_enabled
        and settings.rag_cache_ttl_seconds > 0
    )


def _is_valid_results(
    value: object,
) -> bool:
    if not isinstance(value, list):
        return False

    return all(
        isinstance(item, dict)
        and isinstance(item.get("text"), str)
        for item in value
    )


async def get_cached_retrieval(
    rewritten_query: str,
    filters: dict | None,
    index_version: str,
) -> list[dict] | None:
    """命中返回结果列表；miss / 禁用 / 任何异常返回 None。"""

    if not _cache_enabled():
        return None

    client = get_redis()

    if client is None:
        return None

    try:
        key = build_retrieval_cache_key(
            rewritten_query=rewritten_query,
            filters=filters,
            index_version=index_version,
        )
    except (TypeError, ValueError) as exc:
        # filters 无法稳定序列化时不缓存，避免返回错误粒度的结果。
        print(
            f"[CACHE] skipped read "
            f"(invalid key input): {exc}"
        )
        return None

    try:
        raw = await client.get(key)
    except Exception as exc:
        print(
            f"[CACHE] read failed: "
            f"{type(exc).__name__}: {exc}"
        )
        return None

    if raw is None:
        print(f"[CACHE] miss key={key[-12:]}")
        return None

    try:
        cached = json.loads(raw)
    except (TypeError, ValueError) as exc:
        print(
            f"[CACHE] corrupt value "
            f"key={key[-12:]}: {exc}"
        )
        return None

    if not _is_valid_results(cached):
        print(
            f"[CACHE] invalid shape "
            f"key={key[-12:]}"
        )
        return None

    print(f"[CACHE] hit key={key[-12:]}")
    return cached


async def set_cached_retrieval(
    rewritten_query: str,
    filters: dict | None,
    index_version: str,
    results: list[dict],
) -> None:
    """写入缓存；任何异常都吞掉，绝不影响检索结果。"""

    if not _cache_enabled():
        return

    client = get_redis()

    if client is None:
        return

    try:
        key = build_retrieval_cache_key(
            rewritten_query=rewritten_query,
            filters=filters,
            index_version=index_version,
        )
        payload = json.dumps(
            results,
            ensure_ascii=False,
            separators=(",", ":"),
        )
    except (TypeError, ValueError) as exc:
        print(
            f"[CACHE] skipped write "
            f"(unserializable): {exc}"
        )
        return

    try:
        await client.set(
            key,
            payload,
            ex=settings.rag_cache_ttl_seconds,
        )
    except Exception as exc:
        print(
            f"[CACHE] write failed: "
            f"{type(exc).__name__}: {exc}"
        )
        return

    print(
        f"[CACHE] store key={key[-12:]} "
        f"ttl={settings.rag_cache_ttl_seconds}s"
    )


async def get_or_compute_retrieval(
    rewritten_query: str,
    filters: dict | None,
    index_version: str,
    compute: Callable[[], list[dict]],
) -> list[dict]:
    """
    Cache Aside 的读路径。

    命中直接返回；miss 时执行 compute（同步 hybrid_retrieve），
    再异步写回缓存。
    """

    cached = await get_cached_retrieval(
        rewritten_query=rewritten_query,
        filters=filters,
        index_version=index_version,
    )

    if cached is not None:
        return cached

    results = compute()

    await set_cached_retrieval(
        rewritten_query=rewritten_query,
        filters=filters,
        index_version=index_version,
        results=results,
    )

    return results
