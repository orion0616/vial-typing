#!/usr/bin/env python3
"""実機の Vial キーマップ JSON から、記号レイヤーとマクロの打鍵ドリルを生成し、
problems.json の sym.categories に layer2-drill / macro-drill として反映する。

背景: 記号モード(sym)は IME オフ・印字可能 ASCII のみが前提。持ち主の実キー
ボードでは Layer 2 に記号一式、3 つのマクロ(矢印 `->` `=>` とダブルコロン
`::`)が配置されている。この記号配置を素振りできるドリルを、実際のキーマップ
データから作る。

入力のキーマップ JSON は 10 レイヤー x 8 行 x 7 列のキーコード名文字列
(data/keymap_v1.json 形式)。JIS 実効出力への変換ロジックとマクロ定義は
keymap-studio/tools/jis.py・keycodes.py・apply_keymap.py を参考に、ドリル生成
に必要な部分だけこのファイルに移植してある(keymap-studio 側は変更しない
方針のため)。

キーマップ JSON 自体はこのリポジトリにコミットしない(読み取り専用の入力)。
生成されるのはドリル文字列(problems.json の該当カテゴリ)のみ。

使い方:
    python3 tools/gen_drills.py <keymap.json> [problems.json のパス]
"""

import argparse
import copy
import json
import re
import string
import sys
from dataclasses import dataclass
from pathlib import Path

# data/keymap_v1.json は L0..L9 の 10 層(0-indexed)。記号レイヤーは L2
# (キーマップ上で MO(2) から入る、gen_cheatsheet.py の "L0〜L3" 呼称と同じ)。
LAYER2_INDEX = 2

# ---------------------------------------------------------------------------
# JIS 実効出力(印字面)テーブル。keymap-studio/tools/jis.py の該当エントリを、
# Layer 2 とマクロのデコードに必要な分だけ移植したもの(値は同ファイルと
# 一致させてある)。
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class JisOutput:
    """1 つの基本キーコードに対する JIS 実効出力。"""

    tap: str
    shifted: str | None = None
    prints: bool = True


_JIS_TABLE: dict[str, JisOutput] = {
    "KC_1": JisOutput("1", "!"),
    "KC_2": JisOutput("2", '"'),
    "KC_3": JisOutput("3", "#"),
    "KC_4": JisOutput("4", "$"),
    "KC_5": JisOutput("5", "%"),
    "KC_6": JisOutput("6", "&"),
    "KC_7": JisOutput("7", "'"),
    "KC_8": JisOutput("8", "("),
    "KC_9": JisOutput("9", ")"),
    "KC_0": JisOutput("0", None),
    "KC_MINS": JisOutput("-", "="),
    "KC_EQL": JisOutput("^", "~"),
    "KC_LBRC": JisOutput("@", "`"),
    "KC_RBRC": JisOutput("[", "{"),
    "KC_NUHS": JisOutput("]", "}"),
    "KC_SCLN": JisOutput(";", "+"),
    "KC_QUOT": JisOutput(":", "*"),
    "KC_COMM": JisOutput(",", "<"),
    "KC_DOT": JisOutput(".", ">"),
    "KC_SLSH": JisOutput("/", "?"),
    "KC_INT3": JisOutput("¥", "|"),  # ¥ = YEN SIGN
    "KC_INT1": JisOutput("_", "_"),
}

_SHIFT_WRAP_RE = re.compile(r"^S\((KC_\w+)\)$")
_MACRO_NAME_RE = re.compile(r"^M\d+$")


def jis_char(keycode_name: str, shifted: bool) -> str | None:
    """基本キーコード名を JIS 実効出力の 1 文字にする。

    印字しないキー(TRNS/KC_NO/修飾キー等)や、このテーブルに無い名前は None。
    """
    out = _JIS_TABLE.get(keycode_name)
    if out is None or not out.prints:
        return None
    return out.shifted if shifted else out.tap


def decode_cell(cell: str) -> str | None:
    """キーマップ 1 セルの keycode 名文字列を、印字される 1 文字にする。

    "S(KC_X)" 形式はシフト面、それ以外は無シフト面として解決する。
    TRNS/KC_NO/マクロ(M0 等)/レイヤー切替のように文字を出さないセルは None。
    """
    m = _SHIFT_WRAP_RE.match(cell)
    if m:
        return jis_char(m.group(1), shifted=True)
    return jis_char(cell, shifted=False)


def extract_layer2_symbols(keymap: list) -> set[str]:
    """キーマップの Layer 2 全セルから、印字可能な JIS 実効出力の文字集合を作る。"""
    if len(keymap) <= LAYER2_INDEX:
        raise ValueError(
            f"キーマップにレイヤー{LAYER2_INDEX}がありません(レイヤー数: {len(keymap)})"
        )
    symbols: set[str] = set()
    for row in keymap[LAYER2_INDEX]:
        for cell in row:
            ch = decode_cell(cell)
            if ch:
                symbols.add(ch)
    return symbols


# ---------------------------------------------------------------------------
# マクロ定義。data/keymap_v1.json 自体はマクロのアクション列(tap/down/up)を
# 持たない(Vial のマクロバッファという別領域にある)ため、この情報だけは
# keymap-studio/tools/apply_keymap.py の MACRO_DEFINITIONS をそのまま移植する。
# M0/M1/M2 という名前は、data/keymap_v1.json 上のキーコード名("M0" 等)と対応
# する。
# ---------------------------------------------------------------------------

MACRO_DEFINITIONS: dict[str, list[tuple[str, str]]] = {
    "M0": [("tap", "KC_MINS"), ("down", "KC_LSFT"), ("tap", "KC_DOT"), ("up", "KC_LSFT")],
    "M1": [("down", "KC_LSFT"), ("tap", "KC_MINS"), ("tap", "KC_DOT"), ("up", "KC_LSFT")],
    "M2": [("tap", "KC_QUOT"), ("tap", "KC_QUOT")],
}


def decode_macro(actions: list[tuple[str, str]]) -> str:
    """tap/down/up のアクション列を、実際に出力される文字列にする。

    KC_LSFT の down/up でシフト状態を追跡し、tap のたびにその時点のシフト面を
    読む(down/up 自体は文字を出さない)。
    """
    shift_active = False
    out: list[str] = []
    for kind, keycode in actions:
        if keycode == "KC_LSFT":
            shift_active = kind == "down"
            continue
        if kind != "tap":
            continue
        ch = jis_char(keycode, shifted=shift_active)
        if ch:
            out.append(ch)
    return "".join(out)


def find_macro_names_in_keymap(keymap: list) -> set[str]:
    """キーマップ全体を走査し、実際に使われているマクロ名("M0" 等)を返す。

    キーマップに存在しないマクロをドリルに出さないための事前チェック用。
    """
    used: set[str] = set()
    for layer in keymap:
        for row in layer:
            for cell in row:
                if _MACRO_NAME_RE.match(cell):
                    used.add(cell)
    return used


# ---------------------------------------------------------------------------
# ドリル本文。手作りのテンプレ行(乱数を使わないので再実行しても同じ出力に
# なる)。ただし build_*_category() で、実際のキーマップが前提の記号/マクロを
# 持っているかを毎回検証する(キーマップが変わって前提が崩れたときに、
# 黙って打鍵不能なドリルを出さないため)。
# ---------------------------------------------------------------------------

LAYER2_LINES: list[str] = [
    "(){}[]<>",
    "x = y != z",
    "a[i] = b[j]",
    "a && b || c",
    "!(a && b)",
    "a == b",
    "x <= y",
    "x >= y",
    "f(x) = y",
    "{ a }",
    "[ a ]",
    "a * b + c",
    "a - b",
    "~a & b",
    "a | b",
    "a ^ b % c",
    "*p = &x",
    "a_b = c",
    "key: val",
    "'a' == 'b'",
    '"a" != "b"',
    "@user",
    "user@host",
    "echo $x",
    "a ? b : c",
    "`raw` code",
    "#derive",
    "path/to/x",
]

MACRO_LINES: list[str] = [
    "a -> b",
    "x => y",
    "Vec::new()",
    "fn f() -> i32",
    "std::io::Read",
    "match x => y",
    "() -> ()",
    "a -> b -> c",
    "HashMap::new()",
    "impl -> Self",
    "n => n + 1",
    "Self::new()",
    "Ok(x) -> x",
    "T::default()",
]

_ALNUM_SPACE = set(string.ascii_letters + string.digits + " ")


def _symbol_chars(line: str) -> set[str]:
    """行の中で英数字・空白以外の文字(=記号)の集合を返す。"""
    return {ch for ch in line if ch not in _ALNUM_SPACE}


def build_layer2_drill_category(keymap: list) -> dict:
    """layer2-drill カテゴリを作る。テンプレ行が使う記号がキーマップの
    Layer 2 に実在しない場合は ValueError で落ちる。"""
    available = extract_layer2_symbols(keymap)
    used = set()
    for line in LAYER2_LINES:
        used |= _symbol_chars(line)
    missing = used - available
    if missing:
        raise ValueError(
            "layer2-drill のテンプレ行が使用する記号がキーマップの Layer 2 に "
            f"存在しません: {sorted(missing)}"
            f"(キーマップ側の記号一覧: {sorted(available)})"
        )
    return {
        "id": "layer2-drill",
        "label": "レイヤー2記号",
        "lang": "symbols",
        "weight": 1,
        "items": list(LAYER2_LINES),
    }


def build_macro_drill_category(keymap: list) -> dict:
    """macro-drill カテゴリを作る。前提のマクロ(M0/M1/M2)がキーマップで
    実際に使われていない場合は ValueError で落ちる。"""
    used_macro_names = find_macro_names_in_keymap(keymap)
    missing = set(MACRO_DEFINITIONS) - used_macro_names
    if missing:
        raise ValueError(
            f"macro-drill が前提とするマクロがキーマップで使われていません: {sorted(missing)}"
        )
    required_tokens = {decode_macro(actions) for actions in MACRO_DEFINITIONS.values()}
    for token in required_tokens:
        if not any(token in line for line in MACRO_LINES):
            raise ValueError(f"macro-drill のテンプレ行に {token!r} を含む行がありません")
    return {
        "id": "macro-drill",
        "label": "マクロ",
        "lang": "macro",
        "weight": 1,
        "items": list(MACRO_LINES),
    }


def generate_categories(keymap: list) -> list[dict]:
    """layer2-drill と macro-drill のカテゴリ一覧を生成する(決定的)。"""
    return [build_layer2_drill_category(keymap), build_macro_drill_category(keymap)]


def merge_categories(data: dict, new_categories: list[dict]) -> dict:
    """problems.json(パース済み dict)の sym.categories に new_categories を
    反映した新しい dict を返す(id が一致するカテゴリは置き換え、無ければ
    末尾に追加。他のカテゴリの並びは維持する)。元の data は変更しない。"""
    result = copy.deepcopy(data)
    categories = result.setdefault("sym", {}).setdefault("categories", [])
    index_by_id = {c["id"]: i for i, c in enumerate(categories)}
    for new_cat in new_categories:
        idx = index_by_id.get(new_cat["id"])
        if idx is not None:
            categories[idx] = new_cat
        else:
            categories.append(new_cat)
            index_by_id[new_cat["id"]] = len(categories) - 1
    return result


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description="実キーマップから記号レイヤー/マクロの打鍵ドリルを生成し、problems.json に反映する。"
    )
    parser.add_argument(
        "keymap",
        help="Vial キーマップ JSON のパス(10 レイヤー x 8 行 x 7 列のキーコード名文字列)",
    )
    parser.add_argument(
        "problems",
        nargs="?",
        default=None,
        help="更新する problems.json のパス(省略時はこのスクリプトの1つ上の階層)",
    )
    args = parser.parse_args(argv)

    keymap_path = Path(args.keymap)
    problems_path = (
        Path(args.problems)
        if args.problems
        else Path(__file__).resolve().parent.parent / "problems.json"
    )

    keymap = json.loads(keymap_path.read_text(encoding="utf-8"))
    categories = generate_categories(keymap)

    data = json.loads(problems_path.read_text(encoding="utf-8"))
    merged = merge_categories(data, categories)
    problems_path.write_text(json.dumps(merged, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    for cat in categories:
        print(f"{cat['id']}: {len(cat['items'])} 行")
    print(f"wrote {problems_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
