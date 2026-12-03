"""
RAG 索引版本。

缓存失效不靠逐条删除 key，而是把索引版本放进缓存 key：

    重建索引 -> 版本变化 -> 旧 key 不再被访问 -> TTL 自然清理

版本摘要把会影响检索结果的内容都算进去：
  - 向量集合名
  - embedding / reranker 模型名
  - chunk id、chunk 文本、chunk metadata

这样即使文档只改了 metadata，或者换了模型，缓存也会失效。
"""

from __future__ import annotations

import hashlib
import json
import os

from app.rag.config import (
    CHROMA_DIR,
    COLLECTION_NAME,
    EMBEDDING_MODEL,
    RERANKER_MODEL,
)


INDEX_VERSION_FILE = (
    CHROMA_DIR / "index.version"
)


def compute_index_version(
    chunks: list[dict],
) -> str:
    """
    根据本次实际写入索引的 chunk 计算摘要。

    排序后再计算，避免输入顺序影响版本。
    """

    digest = hashlib.sha256()

    for part in (
        COLLECTION_NAME,
        EMBEDDING_MODEL,
        RERANKER_MODEL,
    ):
        digest.update(part.encode("utf-8"))
        digest.update(b"\0")

    for chunk in sorted(
        chunks,
        key=lambda item: item["id"],
    ):
        digest.update(
            str(chunk["id"]).encode("utf-8")
        )
        digest.update(b"\0")

        digest.update(
            str(chunk["text"]).encode("utf-8")
        )
        digest.update(b"\0")

        metadata = json.dumps(
            chunk.get("metadata", {}),
            sort_keys=True,
            ensure_ascii=False,
            default=str,
        )

        digest.update(
            metadata.encode("utf-8")
        )
        digest.update(b"\0")

    return digest.hexdigest()


def write_index_version(
    version: str,
) -> None:
    """
    原子写入版本文件。

    先写临时文件再 os.replace，避免其他进程读到半截内容。
    """

    CHROMA_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    tmp_path = INDEX_VERSION_FILE.with_name(
        INDEX_VERSION_FILE.name + ".tmp"
    )

    tmp_path.write_text(
        version,
        encoding="utf-8",
    )

    os.replace(
        tmp_path,
        INDEX_VERSION_FILE,
    )


def get_index_version() -> str:
    """
    读取当前索引版本。

    版本文件不存在时返回 "0"：
    兼容引入缓存之前已经构建好的索引。
    """

    try:
        version = INDEX_VERSION_FILE.read_text(
            encoding="utf-8"
        ).strip()
    except OSError:
        return "0"

    return version or "0"
