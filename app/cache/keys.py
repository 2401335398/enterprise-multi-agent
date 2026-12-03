"""
缓存 key 构造。

原则：

1. key 里不出现原始 query、用户标识或任何凭据。
2. 所有业务 key 都带 redis_namespace（ema:<app_mode>）。
3. 查询参数先做规范化 JSON，再取 SHA-256，
   保证字段顺序不影响命中。
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from app.core.config import settings
from app.rag.config import COLLECTION_NAME


def canonical_json(
    value: Any,
) -> str:
    """稳定序列化：字段排序、无多余空格。"""

    return json.dumps(
        value,
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )


def digest_json(
    value: Any,
) -> str:
    return hashlib.sha256(
        canonical_json(value).encode("utf-8")
    ).hexdigest()


def build_retrieval_cache_key(
    rewritten_query: str,
    filters: dict | None,
    index_version: str,
) -> str:
    """
    RAG 检索缓存 key。

    query 只以 SHA-256 形式出现；
    filters 参与摘要，但同样不落明文。
    """

    payload = {
        "pipeline": "hybrid_rerank",
        "query": rewritten_query,
        "filters": filters or {},
    }

    return (
        f"{settings.redis_namespace}"
        f":rag:{COLLECTION_NAME}"
        f":retrieval:v{index_version}"
        f":{digest_json(payload)}"
    )
