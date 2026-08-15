#!/usr/bin/env python3
"""gen_drills.py に対するテスト。

このリポジトリには pytest 等のテストフレームワーク導入実績が無いため、
keymap-studio の姉妹ツール群(tools/test_keycodes.py 等)の慣習に合わせ、
assert ベースの素朴なランナーで実行する:
  python3 tools/test_gen_drills.py

実機のキーマップ JSON(data/keymap_v1.json)はこのリポジトリにコミットしない
読み取り専用の入力なので、テストでは Layer 2 の実データを直接埋め込んだ
フィクスチャを使う(keymap-studio/data/keymap_v1.json の該当レイヤーと
同じ内容。値がずれたら test_extract_real_layer2_symbols が壊れて検知する)。
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from gen_drills import (
    LAYER2_INDEX,
    build_layer2_drill_category,
    build_macro_drill_category,
    decode_cell,
    decode_macro,
    extract_layer2_symbols,
    find_macro_names_in_keymap,
    generate_categories,
    merge_categories,
)
from validate_problems import is_printable_ascii

# data/keymap_v1.json の Layer 2(0-indexed。L0-L3 の 3 番目)をそのまま転記した
# フィクスチャ。8 行 x 7 列で、実キーマップと同じ構造。
REAL_LAYER2_ROWS = [
    ["TRNS", "S(KC_1)", "S(KC_COMM)", "S(KC_DOT)", "S(KC_2)", "S(KC_7)", "KC_NO"],
    ["TRNS", "S(KC_MINS)", "S(KC_8)", "S(KC_9)", "S(KC_RBRC)", "S(KC_NUHS)", "KC_NO"],
    ["TRNS", "M0", "M1", "M2", "S(KC_3)", "S(KC_LBRC)", "KC_MUTE"],
    ["TRNS", "TRNS", "TRNS", "TRNS", "TRNS", "TRNS", "KC_NO"],
    ["TRNS", "S(KC_5)", "KC_EQL", "S(KC_EQL)", "S(KC_INT3)", "S(KC_6)", "KC_NO"],
    ["TRNS", "KC_INT1", "S(KC_QUOT)", "KC_NUHS", "KC_RBRC", "S(KC_SCLN)", "KC_BTN3"],
    ["S(KC_4)", "KC_QUOT", "S(KC_SLSH)", "KC_SLSH", "KC_LBRC", "KC_MINS", "KC_NO"],
    ["TRNS", "TRNS", "TRNS", "TRNS", "TRNS", "TRNS", "KC_NO"],
]

EXPECTED_LAYER2_SYMBOLS = set("!<>\"'=(){}#`%^~|&_*][+$:?/@-")


def _fixture_keymap():
    """LAYER2_INDEX の位置に REAL_LAYER2_ROWS を置いた最小のキーマップ。"""
    layers = [[["TRNS"] * 7 for _ in range(8)] for _ in range(LAYER2_INDEX + 1)]
    layers[LAYER2_INDEX] = REAL_LAYER2_ROWS
    return layers


def test_decode_cell_plain_tap():
    assert decode_cell("KC_MINS") == "-"
    assert decode_cell("KC_SLSH") == "/"
    assert decode_cell("KC_QUOT") == ":"


def test_decode_cell_shifted():
    assert decode_cell("S(KC_1)") == "!"
    assert decode_cell("S(KC_MINS)") == "="
    assert decode_cell("S(KC_DOT)") == ">"


def test_decode_cell_non_printing_returns_none():
    assert decode_cell("TRNS") is None
    assert decode_cell("KC_NO") is None
    assert decode_cell("KC_MUTE") is None
    assert decode_cell("KC_BTN3") is None
    assert decode_cell("M0") is None


def test_extract_real_layer2_symbols():
    symbols = extract_layer2_symbols(_fixture_keymap())
    assert symbols == EXPECTED_LAYER2_SYMBOLS, symbols ^ EXPECTED_LAYER2_SYMBOLS


def test_extract_layer2_symbols_requires_enough_layers():
    try:
        extract_layer2_symbols([["TRNS"]])
        assert False, "expected ValueError"
    except ValueError:
        pass


def test_decode_macro_arrow():
    actions = [("tap", "KC_MINS"), ("down", "KC_LSFT"), ("tap", "KC_DOT"), ("up", "KC_LSFT")]
    assert decode_macro(actions) == "->"


def test_decode_macro_fat_arrow():
    actions = [("down", "KC_LSFT"), ("tap", "KC_MINS"), ("tap", "KC_DOT"), ("up", "KC_LSFT")]
    assert decode_macro(actions) == "=>"


def test_decode_macro_double_colon():
    actions = [("tap", "KC_QUOT"), ("tap", "KC_QUOT")]
    assert decode_macro(actions) == "::"


def test_find_macro_names_in_keymap():
    used = find_macro_names_in_keymap(_fixture_keymap())
    assert used == {"M0", "M1", "M2"}


def test_find_macro_names_in_keymap_empty_when_unused():
    layers = [[["TRNS"] * 7 for _ in range(8)] for _ in range(LAYER2_INDEX + 1)]
    assert find_macro_names_in_keymap(layers) == set()


def test_build_layer2_drill_category_shape():
    cat = build_layer2_drill_category(_fixture_keymap())
    assert cat["id"] == "layer2-drill"
    assert isinstance(cat["items"], list)
    assert 20 <= len(cat["items"]) <= 30
    assert len(cat["items"]) == len(set(cat["items"])), "重複行がある"
    for line in cat["items"]:
        assert is_printable_ascii(line), line
        assert 5 <= len(line) <= 12, (line, len(line))


def test_build_layer2_drill_category_uses_only_available_symbols():
    cat = build_layer2_drill_category(_fixture_keymap())
    allowed = EXPECTED_LAYER2_SYMBOLS | set(
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ "
    )
    for line in cat["items"]:
        stray = set(line) - allowed
        assert not stray, (line, stray)


def test_build_layer2_drill_category_raises_when_symbol_missing():
    # "!" (S(KC_1)) を欠いたフィクスチャでは、テンプレ行が要求する記号が
    # キーマップに実在しないので、黙って通さず落ちる。
    rows = [list(row) for row in REAL_LAYER2_ROWS]
    rows[0] = ["TRNS", "TRNS", "S(KC_COMM)", "S(KC_DOT)", "S(KC_2)", "S(KC_7)", "KC_NO"]
    layers = _fixture_keymap()
    layers[LAYER2_INDEX] = rows
    try:
        build_layer2_drill_category(layers)
        assert False, "expected ValueError"
    except ValueError:
        pass


def test_build_macro_drill_category_shape():
    cat = build_macro_drill_category(_fixture_keymap())
    assert cat["id"] == "macro-drill"
    assert 10 <= len(cat["items"]) <= 15
    assert len(cat["items"]) == len(set(cat["items"])), "重複行がある"
    for line in cat["items"]:
        assert is_printable_ascii(line), line
        assert any(tok in line for tok in ("->", "=>", "::")), line


def test_build_macro_drill_category_raises_when_macro_unused():
    layers = [[["TRNS"] * 7 for _ in range(8)] for _ in range(LAYER2_INDEX + 1)]
    try:
        build_macro_drill_category(layers)
        assert False, "expected ValueError"
    except ValueError:
        pass


def test_generate_categories_is_deterministic():
    keymap = _fixture_keymap()
    first = generate_categories(keymap)
    second = generate_categories(keymap)
    assert first == second


def test_merge_categories_replaces_existing_and_preserves_others():
    data = {
        "sym": {
            "categories": [
                {"id": "rust", "items": ["a"]},
                {"id": "layer2-drill", "items": ["old"]},
            ]
        }
    }
    new_cats = [
        {"id": "layer2-drill", "items": ["new"]},
        {"id": "macro-drill", "items": ["m"]},
    ]
    merged = merge_categories(data, new_cats)
    ids = [c["id"] for c in merged["sym"]["categories"]]
    assert ids == ["rust", "layer2-drill", "macro-drill"]
    layer2 = next(c for c in merged["sym"]["categories"] if c["id"] == "layer2-drill")
    assert layer2["items"] == ["new"]


TESTS = [
    test_decode_cell_plain_tap,
    test_decode_cell_shifted,
    test_decode_cell_non_printing_returns_none,
    test_extract_real_layer2_symbols,
    test_extract_layer2_symbols_requires_enough_layers,
    test_decode_macro_arrow,
    test_decode_macro_fat_arrow,
    test_decode_macro_double_colon,
    test_find_macro_names_in_keymap,
    test_find_macro_names_in_keymap_empty_when_unused,
    test_build_layer2_drill_category_shape,
    test_build_layer2_drill_category_uses_only_available_symbols,
    test_build_layer2_drill_category_raises_when_symbol_missing,
    test_build_macro_drill_category_shape,
    test_build_macro_drill_category_raises_when_macro_unused,
    test_generate_categories_is_deterministic,
    test_merge_categories_replaces_existing_and_preserves_others,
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
