#!/usr/bin/env python3
"""validate_problems.py に対するテスト。

このリポジトリには pytest 等のテストフレームワーク導入実績が無いため、
keymap-studio の姉妹ツール群(tools/test_keycodes.py 等)の慣習に合わせ、
assert ベースの素朴なランナーで実行する:
  python3 tools/test_validate_problems.py
"""

import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from validate_problems import (
    is_printable_ascii,
    resolve_paths,
    validate_category,
    validate_file,
    validate_sym,
)


def test_is_printable_ascii_accepts_plain_ascii():
    assert is_printable_ascii("let x = 1;")
    assert is_printable_ascii("## Getting started")
    assert is_printable_ascii("")


def test_is_printable_ascii_rejects_non_ascii():
    assert not is_printable_ascii("## 見出し")
    assert not is_printable_ascii("café")  # 結合文字混じり


def test_is_printable_ascii_rejects_control_chars():
    assert not is_printable_ascii("line1\nline2")
    assert not is_printable_ascii("a\tb")


def test_validate_category_passes_clean_category():
    cat = {"id": "ok", "items": ["a = 1;", "b = 2;"]}
    assert validate_category(cat) == []


def test_validate_category_flags_non_ascii_item():
    cat = {"id": "bad", "items": ["## 見出し"]}
    errors = validate_category(cat)
    assert len(errors) == 1
    assert "bad" in errors[0]


def test_validate_category_flags_empty_item():
    cat = {"id": "bad", "items": ["a = 1;", "   "]}
    errors = validate_category(cat)
    assert len(errors) == 1
    assert "空行" in errors[0]


def test_validate_category_flags_duplicate_item():
    cat = {"id": "bad", "items": ["a = 1;", "a = 1;"]}
    errors = validate_category(cat)
    assert len(errors) == 1
    assert "重複" in errors[0]


def test_validate_category_flags_non_string_item():
    cat = {"id": "bad", "items": ["ok", 123]}
    errors = validate_category(cat)
    assert len(errors) == 1


def test_validate_category_rejects_missing_items():
    cat = {"id": "bad"}
    errors = validate_category(cat)
    assert len(errors) == 1


def test_validate_sym_aggregates_all_categories():
    data = {
        "sym": {
            "categories": [
                {"id": "a", "items": ["ok"]},
                {"id": "b", "items": ["## 見出し"]},
            ]
        }
    }
    errors = validate_sym(data)
    assert len(errors) == 1
    assert "[b]" in errors[0]


def test_validate_sym_requires_sym_key():
    assert validate_sym({}) != []


def test_validate_sym_requires_nonempty_categories():
    assert validate_sym({"sym": {"categories": []}}) != []


def test_resolve_paths_uses_explicit_arg_only():
    root = Path("/repo")
    assert resolve_paths(["custom.json"], root, local_exists=True) == [Path("custom.json")]
    assert resolve_paths(["custom.json"], root, local_exists=False) == [Path("custom.json")]


def test_resolve_paths_defaults_to_problems_json_only_when_local_absent():
    root = Path("/repo")
    assert resolve_paths([], root, local_exists=False) == [root / "problems.json"]


def test_resolve_paths_includes_local_when_present():
    root = Path("/repo")
    assert resolve_paths([], root, local_exists=True) == [
        root / "problems.json",
        root / "problems.local.json",
    ]


def test_validate_file_reports_missing_file():
    ok, errors = validate_file(Path("/no/such/file.json"))
    assert not ok
    assert len(errors) == 1


def test_validate_file_reports_broken_json():
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "broken.json"
        path.write_text("{not valid json")
        ok, errors = validate_file(path)
        assert not ok
        assert len(errors) == 1


def test_validate_file_passes_clean_data():
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "ok.json"
        path.write_text('{"sym": {"categories": [{"id": "a", "items": ["ok = 1;"]}]}}')
        ok, errors = validate_file(path)
        assert ok
        assert errors == []


TESTS = [
    test_is_printable_ascii_accepts_plain_ascii,
    test_is_printable_ascii_rejects_non_ascii,
    test_is_printable_ascii_rejects_control_chars,
    test_validate_category_passes_clean_category,
    test_validate_category_flags_non_ascii_item,
    test_validate_category_flags_empty_item,
    test_validate_category_flags_duplicate_item,
    test_validate_category_flags_non_string_item,
    test_validate_category_rejects_missing_items,
    test_validate_sym_aggregates_all_categories,
    test_validate_sym_requires_sym_key,
    test_validate_sym_requires_nonempty_categories,
    test_resolve_paths_uses_explicit_arg_only,
    test_resolve_paths_defaults_to_problems_json_only_when_local_absent,
    test_resolve_paths_includes_local_when_present,
    test_validate_file_reports_missing_file,
    test_validate_file_reports_broken_json,
    test_validate_file_passes_clean_data,
]


if __name__ == "__main__":
    passed = 0
    for t in TESTS:
        try:
            t()
            passed += 1
            print(f"PASS {t.__name__}")
        except AssertionError as e:
            print(f"FAIL {t.__name__}: {e}")
    print(f"{passed}/{len(TESTS)} passed")
    if passed != len(TESTS):
        sys.exit(1)
