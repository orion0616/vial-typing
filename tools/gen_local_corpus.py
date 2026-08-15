#!/usr/bin/env python3
"""持ち主のローカルリポジトリ群から、記号・レイヤーモード用の打鍵練習コーパスを
生成する。

背景: problems.json 同梱の rust/java/markdown カテゴリは汎用のサンプル行
(架空のコード)で、持ち主の実際のコーディングスタイル(変数名の長さ、よく
書く構文パターン等)とは噛み合わない場合がある。手元の実プロジェクト
(.rs/.java/.md ファイル)から実際に書いた行を抜き出して練習題材にすることで、
より「自分の指が普段動かす形」に近いドリルにする。

抜き出した行は本人の実コード由来のため、このリポジトリにはコミットしない
(.gitignore 済み)。生成物は problems.local.json というファイル名で書き出し、
index.html は problems.json を読み込んだ後にこのファイルを fetch し、存在すれば
(200 なら) sym.categories にマージする(存在しなければ 404 を静かに無視する)。

抽出フィルタ:
  - 印字可能 ASCII(0x20-0x7E)のみで構成される行(validate_problems.py と
    同じ基準を流用。日本語コメント・絵文字混じりの行は除外)
  - trim 後の長さが 15〜70 文字程度(短すぎる断片・長すぎて折り返す行を除く)
  - 行頭・行末の空白は trim する(インデントは落とす。字下げの深さは
    タイピング練習の題材としては無意味なノイズなため)
  - 同一カテゴリ内での重複行は除去(最初に出てきたものを残す)
  - import/use だけの行やコメント行は「打鍵練習にならないので除外」ではなく、
    出現比率を一定以下に抑える(select_with_structural_cap 参照)。use 文も
    実際に手が動く記号(:: < > ;)を含むため練習題材として無意味ではない

決定性: os.walk の列挙順は環境依存なので、収集したファイルパスは常に
文字列でソートしてから走査する。乱数は一切使わない。同じ入力ディレクトリ
なら常に同じ problems.local.json になる。

使い方:
    python3 tools/gen_local_corpus.py --src <ディレクトリ> [--src <ディレクトリ> ...] \\
        [-o problems.local.json] [--max-per-lang 300]
"""

import argparse
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from validate_problems import is_printable_ascii  # noqa: E402

MIN_LEN = 15
MAX_LEN = 70
MAX_STRUCTURAL_RATIO = 0.3
DEFAULT_MAX_PER_LANG = 300

# 走査時に無視するディレクトリ名(ビルド成果物・依存パッケージ・VCS内部等)。
# ドット始まりのディレクトリ(.git/.venv/.claude/.serena等)は別途一括で無視する。
IGNORE_DIR_NAMES = {
    "target", "node_modules", "dist", "build", "__pycache__", "venv", "vendor",
}

LANG_BY_EXT = {".rs": "rust", ".java": "java", ".md": "markdown"}
CATEGORY_ID = {"rust": "local-rust", "java": "local-java", "markdown": "local-markdown"}
CATEGORY_LABEL = {"rust": "Rust（ローカル）", "java": "Java（ローカル）", "markdown": "Markdown（ローカル）"}

# 「import/use だけの行」「コメントだけの行」の判定用パターン。言語ごとに
# 素朴な行頭一致で十分(複数行コメント/複数行use等の複雑な構文までは追わない。
# 誤検出があっても実害は「比率キャップの対象になり損ねる」程度で安全側に倒れる)。
_COMMENT_RE = {
    "rust": re.compile(r"^//"),
    "java": re.compile(r"^//"),
    "markdown": re.compile(r"^<!--"),
}
_IMPORT_RE = {
    "rust": re.compile(r"^use\s+\S.*;$"),
    "java": re.compile(r"^import\s+\S.*;$"),
}


def is_candidate_line(line: str) -> bool:
    """1行(trim前)が抽出候補になり得るか(長さ・文字種のみの機械的な判定)。

    trim 後の長さが MIN_LEN〜MAX_LEN の範囲内、かつ印字可能 ASCII のみで
    構成されていることを求める。
    """
    stripped = line.strip()
    if not (MIN_LEN <= len(stripped) <= MAX_LEN):
        return False
    return is_printable_ascii(stripped)


def is_structural_line(lang: str, stripped_line: str) -> bool:
    """trim 済みの行が「コメントだけ」「import/use 文だけ」の行か。"""
    comment_re = _COMMENT_RE.get(lang)
    if comment_re and comment_re.match(stripped_line):
        return True
    import_re = _IMPORT_RE.get(lang)
    if import_re and import_re.match(stripped_line):
        return True
    return False


def select_with_structural_cap(lines_with_flags, max_ratio=MAX_STRUCTURAL_RATIO):
    """(line, is_structural) のペア列から、重複を除きつつ import/comment行の
    比率を max_ratio 以下に抑えた行リストを返す(順序は入力順を保つ決定的な処理)。

    「全部除外」ではなく「比率を絞る」ため、通常行が十分に積み上がった時点で
    構造的な行も採用され得る(採用できるかは、採用後の
    structural / total 比率が max_ratio を超えないかで毎回判定する)。
    比率超過で見送った行は「未採用」のまま(既出扱いにしない)ので、後続に
    同一行が現れれば、そのときの比率次第で改めて採用され得る。
    """
    seen = set()
    out = []
    structural_count = 0
    for line, structural in lines_with_flags:
        if line in seen:
            continue
        if structural and (structural_count + 1) / (len(out) + 1) > max_ratio:
            continue
        seen.add(line)
        out.append(line)
        if structural:
            structural_count += 1
    return out


def iter_source_files(src_dirs, extension: str):
    """src_dirs(Pathのリスト)以下から extension(".rs" 等)のファイルを再帰的に
    集め、パス文字列でソートして返す(決定的な順序。os.walk の列挙順は環境
    依存なため、必ずソートしてから使う)。"""
    files = []
    for src in src_dirs:
        for root, dirs, filenames in os.walk(src):
            dirs[:] = sorted(
                d for d in dirs if not d.startswith(".") and d not in IGNORE_DIR_NAMES
            )
            for fn in sorted(filenames):
                if fn.endswith(extension):
                    files.append(Path(root) / fn)
    return sorted(files, key=str)


def extract_candidate_lines(path: Path, lang: str):
    """1ファイルから (line, is_structural) の候補列(ファイル内の出現順)を返す。
    読み込みに失敗したファイルは警告を出して空リストを返す(生成全体は止めない)。
    """
    try:
        text = path.read_text(encoding="utf-8")
    except (UnicodeDecodeError, OSError) as e:
        print(f"警告: {path} を読み飛ばしました({e})", file=sys.stderr)
        return []
    out = []
    for raw_line in text.splitlines():
        if not is_candidate_line(raw_line):
            continue
        stripped = raw_line.strip()
        out.append((stripped, is_structural_line(lang, stripped)))
    return out


def build_local_categories(src_dirs, max_per_lang=DEFAULT_MAX_PER_LANG,
                            max_ratio=MAX_STRUCTURAL_RATIO):
    """src_dirs から言語ごとのローカルカテゴリ一覧を作る(決定的)。

    対象言語で1件もヒットしなかった場合、そのカテゴリ自体を出力しない
    (空の選択チップを出しても意味が無いため)。
    """
    categories = []
    for lang in ("rust", "java", "markdown"):
        ext = next(e for e, l in LANG_BY_EXT.items() if l == lang)
        candidates = []
        for path in iter_source_files(src_dirs, ext):
            candidates.extend(extract_candidate_lines(path, lang))
        items = select_with_structural_cap(candidates, max_ratio)[:max_per_lang]
        if not items:
            continue
        categories.append({
            "id": CATEGORY_ID[lang],
            "label": CATEGORY_LABEL[lang],
            "lang": lang,
            "weight": 1,
            "items": items,
        })
    return categories


def render_output(categories) -> dict:
    """problems.json と同形('sym.categories')の出力用 dict を作る。"""
    return {"sym": {"categories": categories}}


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description="ローカルの.rs/.java/.mdファイル群から記号・レイヤーモード用のコーパスを生成する"
    )
    parser.add_argument(
        "--src", action="append", required=True, dest="src_dirs",
        help="走査するディレクトリ(複数回指定可)",
    )
    parser.add_argument(
        "-o", "--output", default=None,
        help="出力先パス(省略時はこのスクリプトの1つ上の階層の problems.local.json)",
    )
    parser.add_argument(
        "--max-per-lang", type=int, default=DEFAULT_MAX_PER_LANG,
        help=f"言語ごとの最大採用行数(既定 {DEFAULT_MAX_PER_LANG})",
    )
    args = parser.parse_args(argv)

    src_dirs = [Path(s) for s in args.src_dirs]
    for s in src_dirs:
        if not s.is_dir():
            print(f"エラー: ディレクトリが見つかりません: {s}", file=sys.stderr)
            return 1

    output_path = (
        Path(args.output) if args.output
        else Path(__file__).resolve().parent.parent / "problems.local.json"
    )

    categories = build_local_categories(src_dirs, max_per_lang=args.max_per_lang)
    output_path.write_text(
        json.dumps(render_output(categories), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    if not categories:
        print("該当する行が見つかりませんでした(何も書き出しませんでした)")
    for cat in categories:
        print(f"{cat['id']}: {len(cat['items'])} 行")
    print(f"wrote {output_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
