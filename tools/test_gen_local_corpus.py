#!/usr/bin/env python3
"""gen_local_corpus.py に対するテスト。

このリポジトリには pytest 等のテストフレームワーク導入実績が無いため、
tools/test_validate_problems.py 等の慣習(assert ベースの素朴なランナー)
に合わせる。実行:
    python3 tools/test_gen_local_corpus.py
"""

import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from gen_local_corpus import (
    build_local_categories,
    extract_candidate_lines,
    is_candidate_line,
    is_structural_line,
    iter_source_files,
    render_output,
    select_with_structural_cap,
)

# --- is_candidate_line: 長さ・ASCII の機械的フィルタ ------------------------


def test_is_candidate_line_accepts_length_in_range():
    assert is_candidate_line("let x: i32 = 42; // ok")  # 15〜70文字


def test_is_candidate_line_rejects_too_short():
    assert not is_candidate_line("let x = 1;")  # 10文字 < MIN_LEN(15)


def test_is_candidate_line_rejects_too_long():
    assert not is_candidate_line("x" * 71)


def test_is_candidate_line_accepts_boundary_lengths():
    assert is_candidate_line("x" * 15)
    assert is_candidate_line("x" * 70)


def test_is_candidate_line_rejects_non_ascii():
    assert not is_candidate_line("let s = \"日本語テキスト\";")


def test_is_candidate_line_strips_surrounding_whitespace_before_length_check():
    # 前後の空白を trim した「実質10文字」は MIN_LEN 未満として弾かれる
    assert not is_candidate_line("        let x = 1;        ")


def test_is_candidate_line_rejects_tab_and_control_chars():
    assert not is_candidate_line("let x\t= 1; // has a tab char here")


# --- is_structural_line: import/use・コメント行の判定 -----------------------


def test_is_structural_line_detects_rust_comment():
    assert is_structural_line("rust", "// this is a comment line")


def test_is_structural_line_detects_rust_use_statement():
    assert is_structural_line("rust", "use std::collections::HashMap;")


def test_is_structural_line_detects_java_import():
    assert is_structural_line("java", "import java.util.stream.Collectors;")


def test_is_structural_line_detects_markdown_html_comment():
    assert is_structural_line("markdown", "<!-- this is a comment -->")


def test_is_structural_line_false_for_normal_code():
    assert not is_structural_line("rust", "let mut v: Vec<u32> = Vec::new();")
    assert not is_structural_line("java", "List<String> names = new ArrayList<>();")
    assert not is_structural_line("markdown", "## Getting started with the project")


def test_is_structural_line_use_without_trailing_semicolon_is_not_flagged():
    # 1行で完結しないuse(複数行に折り返す等)は簡易パターンでは検出しない
    # (誤検出しても実害は薄いが、単純な行頭一致にしてあることの確認)
    assert not is_structural_line("rust", "use std::collections::{HashMap")


# --- select_with_structural_cap: 重複除去・比率キャップ・決定性 --------------


def test_select_with_structural_cap_dedupes_preserving_first_occurrence_order():
    lines = [("b", False), ("a", False), ("b", False), ("c", False)]
    assert select_with_structural_cap(lines) == ["b", "a", "c"]


def test_select_with_structural_cap_admits_some_structural_lines():
    # 通常行がたっぷりある状態なら、比率キャップ内で構造的な行も採用される
    # (「全部除外」ではないことの確認)
    lines = [(f"normal line number {i:02d} of code", False) for i in range(10)]
    lines.append(("use std::collections::HashMap;", True))
    result = select_with_structural_cap(lines, max_ratio=0.3)
    assert "use std::collections::HashMap;" in result


def test_select_with_structural_cap_rejects_structural_when_ratio_exceeded():
    # 通常行が無い(構造的な行だけ)状態では、最初の1件からして比率超過になり
    # 採用されない
    lines = [("use a::b::c;", True), ("use d::e::f;", True)]
    result = select_with_structural_cap(lines, max_ratio=0.3)
    assert result == []


def test_select_with_structural_cap_keeps_ratio_bounded_over_long_input():
    normal = [(f"normal code line number {i:03d} here", False) for i in range(100)]
    structural = [(f"use crate::module_{i:03d}::Thing;", True) for i in range(100)]
    # 交互に並べて、極端に偏った入力でも最終的な比率が上限を大きく超えないことを見る
    mixed = [x for pair in zip(normal, structural) for x in pair]
    result = select_with_structural_cap(mixed, max_ratio=0.3)
    structural_set = {line for line, flag in structural}
    kept_structural = sum(1 for line in result if line in structural_set)
    assert kept_structural / len(result) <= 0.3 + 1e-9


def test_select_with_structural_cap_is_deterministic():
    lines = [("a", False), ("use x::y;", True), ("b", False), ("use x::y;", True), ("c", False)]
    assert select_with_structural_cap(lines) == select_with_structural_cap(lines)


# --- iter_source_files: ディレクトリ走査・無視ディレクトリ・決定的な順序 ------


def test_iter_source_files_finds_matching_extension_recursively():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "src").mkdir()
        (root / "src" / "a.rs").write_text("fn a() {}\n")
        (root / "src" / "sub").mkdir()
        (root / "src" / "sub" / "b.rs").write_text("fn b() {}\n")
        (root / "src" / "c.java").write_text("class C {}\n")
        found = iter_source_files([root], ".rs")
        names = sorted(str(p.relative_to(root)) for p in found)
        assert names == [str(Path("src") / "a.rs"), str(Path("src") / "sub" / "b.rs")]


def test_iter_source_files_skips_ignored_and_dot_directories():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        for d in ("target", "node_modules", ".git"):
            p = root / d
            p.mkdir()
            (p / "ignored.rs").write_text("fn ignored() {}\n")
        (root / "kept.rs").write_text("fn kept() {}\n")
        found = iter_source_files([root], ".rs")
        assert [p.name for p in found] == ["kept.rs"]


def test_iter_source_files_returns_deterministic_sorted_order():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        for name in ("z.rs", "a.rs", "m.rs"):
            (root / name).write_text("fn f() {}\n")
        found = iter_source_files([root], ".rs")
        assert [p.name for p in found] == ["a.rs", "m.rs", "z.rs"]


# --- extract_candidate_lines: ファイル1件からの抽出・インデント除去 ----------


def test_extract_candidate_lines_filters_and_strips_indentation():
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "sample.rs"
        path.write_text(
            "short\n"  # 短すぎて除外
            "    let total: i32 = a + b + c;\n"  # インデント付き、採用(trimされる)
            "let s = \"日本語\";  // 日本語行は除外\n"
            "// a leading comment describing behavior\n"
        )
        result = extract_candidate_lines(path, "rust")
        lines = [line for line, _flag in result]
        assert lines == [
            "let total: i32 = a + b + c;",
            "// a leading comment describing behavior",
        ]
        # インデントが落ちていること(先頭に空白が残っていない)
        assert not lines[0].startswith(" ")
        # コメント行は構造的行としてフラグが立つこと
        flags = dict(result)
        assert flags["// a leading comment describing behavior"] is True


# --- build_local_categories: 統合・空カテゴリ省略・決定性 --------------------


def _write_fixture_tree(root: Path):
    (root / "proj").mkdir()
    (root / "proj" / "lib.rs").write_text(
        "\n".join([
            "use std::collections::HashMap;",
            "pub fn add(a: i32, b: i32) -> i32 { a + b }",
            "let mut counts: HashMap<String, i32> = HashMap::new();",
            "// compute the running total for this batch",
        ]) + "\n"
    )
    (root / "notes.md").write_text(
        "\n".join([
            "## Project notes and open questions",
            "- [ ] investigate the flaky integration test",
        ]) + "\n"
    )


def test_build_local_categories_shape_and_dedup():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _write_fixture_tree(root)
        cats = build_local_categories([root])
        by_id = {c["id"]: c for c in cats}
        assert "local-rust" in by_id and "local-markdown" in by_id
        rust_cat = by_id["local-rust"]
        assert rust_cat["lang"] == "rust"
        assert rust_cat["weight"] == 1
        assert "pub fn add(a: i32, b: i32) -> i32 { a + b }" in rust_cat["items"]
        assert len(rust_cat["items"]) == len(set(rust_cat["items"]))  # 重複無し


def test_build_local_categories_skips_language_with_no_matches():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _write_fixture_tree(root)
        cats = build_local_categories([root])
        ids = {c["id"] for c in cats}
        assert "local-java" not in ids  # .javaファイルが無いので出力されない


def test_build_local_categories_is_deterministic():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _write_fixture_tree(root)
        assert build_local_categories([root]) == build_local_categories([root])


def test_build_local_categories_respects_max_per_lang():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        lines = [f"pub fn function_number_{i:03d}() -> i32 {{ {i} }}" for i in range(20)]
        (root / "many.rs").write_text("\n".join(lines) + "\n")
        cats = build_local_categories([root], max_per_lang=5)
        rust_cat = next(c for c in cats if c["id"] == "local-rust")
        assert len(rust_cat["items"]) == 5


# --- render_output: problems.json と同形の出力 -------------------------------


def test_render_output_matches_sym_categories_shape():
    cats = [{"id": "local-rust", "label": "Rust", "lang": "rust", "weight": 1, "items": ["a" * 20]}]
    out = render_output(cats)
    assert out == {"sym": {"categories": cats}}


TESTS = [
    test_is_candidate_line_accepts_length_in_range,
    test_is_candidate_line_rejects_too_short,
    test_is_candidate_line_rejects_too_long,
    test_is_candidate_line_accepts_boundary_lengths,
    test_is_candidate_line_rejects_non_ascii,
    test_is_candidate_line_strips_surrounding_whitespace_before_length_check,
    test_is_candidate_line_rejects_tab_and_control_chars,
    test_is_structural_line_detects_rust_comment,
    test_is_structural_line_detects_rust_use_statement,
    test_is_structural_line_detects_java_import,
    test_is_structural_line_detects_markdown_html_comment,
    test_is_structural_line_false_for_normal_code,
    test_is_structural_line_use_without_trailing_semicolon_is_not_flagged,
    test_select_with_structural_cap_dedupes_preserving_first_occurrence_order,
    test_select_with_structural_cap_admits_some_structural_lines,
    test_select_with_structural_cap_rejects_structural_when_ratio_exceeded,
    test_select_with_structural_cap_keeps_ratio_bounded_over_long_input,
    test_select_with_structural_cap_is_deterministic,
    test_iter_source_files_finds_matching_extension_recursively,
    test_iter_source_files_skips_ignored_and_dot_directories,
    test_iter_source_files_returns_deterministic_sorted_order,
    test_extract_candidate_lines_filters_and_strips_indentation,
    test_build_local_categories_shape_and_dedup,
    test_build_local_categories_skips_language_with_no_matches,
    test_build_local_categories_is_deterministic,
    test_build_local_categories_respects_max_per_lang,
    test_render_output_matches_sym_categories_shape,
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
