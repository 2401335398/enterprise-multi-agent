"""
RAG 索引版本测试。

只依赖 app.rag.version 与配置，不加载 embedding 模型。
"""

from __future__ import annotations

import shutil
import tempfile
from pathlib import Path

from app.rag import version as version_module


PROJECT_ROOT = Path(__file__).resolve().parents[2]
TEMP_ROOT = PROJECT_ROOT / ".test-tmp"


def _chunks() -> list[dict]:
    return [
        {
            "id": "a",
            "text": "alpha",
            "metadata": {"file_name": "a.md"},
        },
        {
            "id": "b",
            "text": "beta",
            "metadata": {"file_name": "b.md"},
        },
    ]


def _temp_dir() -> Path:
    TEMP_ROOT.mkdir(parents=True, exist_ok=True)
    return Path(
        tempfile.mkdtemp(dir=TEMP_ROOT)
    )


def test_index_version_is_order_independent():
    chunks = _chunks()

    assert (
        version_module.compute_index_version(chunks)
        == version_module.compute_index_version(
            list(reversed(chunks))
        )
    )


def test_index_version_changes_when_text_changes():
    first = _chunks()
    second = _chunks()
    second[0]["text"] = "changed"

    assert (
        version_module.compute_index_version(first)
        != version_module.compute_index_version(second)
    )


def test_index_version_changes_when_metadata_changes():
    first = _chunks()
    second = _chunks()
    second[0]["metadata"]["page"] = 3

    assert (
        version_module.compute_index_version(first)
        != version_module.compute_index_version(second)
    )


def test_write_and_read_index_version(monkeypatch):
    temp_dir = _temp_dir()
    version_file = temp_dir / "index.version"

    monkeypatch.setattr(
        version_module,
        "CHROMA_DIR",
        temp_dir,
    )
    monkeypatch.setattr(
        version_module,
        "INDEX_VERSION_FILE",
        version_file,
    )

    try:
        version_module.write_index_version("abc123")

        assert (
            version_file.read_text(encoding="utf-8")
            == "abc123"
        )
        assert version_module.get_index_version() == "abc123"
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


def test_missing_version_file_returns_zero(monkeypatch):
    temp_dir = _temp_dir()

    monkeypatch.setattr(
        version_module,
        "CHROMA_DIR",
        temp_dir,
    )
    monkeypatch.setattr(
        version_module,
        "INDEX_VERSION_FILE",
        temp_dir / "missing.version",
    )

    try:
        assert version_module.get_index_version() == "0"
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)
