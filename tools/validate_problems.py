#!/usr/bin/env python3
"""problems.json の sym カテゴリを検証する。

記号モード(sym)は IME オフ・印字可能 ASCII のみを前提にしたタイピング練習
データである。にもかかわらず、markdown カテゴリに漢字・かな入りの行
(`## 見出し` 等)が混入していた事故があった(IME オフ前提の記号モードでは
漢字・かなは打鍵不能で、問題として成立しない)。この検証はその再発を防ぐため、
以下を機械的に保証する:

- 各カテゴリの items は文字列のみで構成される
- 各行(item)は印字可能 ASCII(0x20-0x7E)の文字だけで構成される
  (日本語・改行・タブなどの混入を検出する)
- 空行(空文字列や空白のみの行)が無い
- 同一カテゴリ内に重複した行が無い

使い方:
    python3 tools/validate_problems.py [検証するファイルのパス]

パスを省略した場合、problems.json に加えて problems.local.json が存在すれば
それも検証する(gen_local_corpus.py が生成するローカル専用コーパス。
.gitignore 済みで存在しない環境もあるため、無ければ静かにスキップする)。
パスを明示した場合はそのファイル1つだけを検証する(従来どおりの単一ファイル
検証)。

全カテゴリが検証を通れば終了コード 0、1 件でも違反があれば違反内容を一覧
表示して終了コード 1 で落ちる。
"""

import json
import sys
from pathlib import Path

PRINTABLE_ASCII_MIN = 0x20
PRINTABLE_ASCII_MAX = 0x7E


def is_printable_ascii(s: str) -> bool:
    """s が印字可能 ASCII(0x20-0x7E)の文字だけで構成されているか。

    空文字列は真(文字が無い = 違反する文字も無い)。空行かどうかは
    呼び出し側(validate_category)が別途チェックする。
    """
    return all(PRINTABLE_ASCII_MIN <= ord(ch) <= PRINTABLE_ASCII_MAX for ch in s)


def validate_category(category: dict) -> list[str]:
    """1 カテゴリを検証し、違反メッセージのリストを返す(問題なければ空リスト)。"""
    cat_id = category.get("id", "<no id>")
    items = category.get("items")
    if not isinstance(items, list):
        return [f"[{cat_id}] items がリストではありません"]

    errors: list[str] = []
    seen: set[str] = set()
    for i, item in enumerate(items):
        if not isinstance(item, str):
            errors.append(f"[{cat_id}] items[{i}] が文字列ではありません: {item!r}")
            continue
        if not item.strip():
            errors.append(f"[{cat_id}] items[{i}] が空行です")
            continue
        if not is_printable_ascii(item):
            bad_chars = sorted(
                {ch for ch in item if not (PRINTABLE_ASCII_MIN <= ord(ch) <= PRINTABLE_ASCII_MAX)}
            )
            errors.append(
                f"[{cat_id}] items[{i}] に印字可能 ASCII 以外の文字が含まれています: "
                f"{item!r} (非 ASCII 文字: {bad_chars})"
            )
        if item in seen:
            errors.append(f"[{cat_id}] items[{i}] が重複しています: {item!r}")
        seen.add(item)
    return errors


def validate_sym(data: dict) -> list[str]:
    """problems.json 全体(パース済み dict)から sym カテゴリ群を検証する。"""
    sym = data.get("sym")
    if not isinstance(sym, dict):
        return ["sym キーがありません"]
    categories = sym.get("categories")
    if not isinstance(categories, list) or not categories:
        return ["sym.categories が空、またはリストではありません"]

    errors: list[str] = []
    for category in categories:
        errors.extend(validate_category(category))
    return errors


def resolve_paths(argv: list[str], repo_root: Path, local_exists: bool) -> list[Path]:
    """検証対象ファイルの一覧を決める(純関数。ファイルシステムには触れない)。

    引数でパスを指定した場合はそのファイル1つだけ(従来どおり)。
    無指定の場合は problems.json に加え、problems.local.json が存在するなら
    それも対象にする(local_exists はファイルシステムの実際の存在確認結果を
    呼び出し側から渡してもらう。テストで実ファイルを用意しなくても検証できる
    ようにするため)。
    """
    if argv:
        return [Path(argv[0])]
    paths = [repo_root / "problems.json"]
    if local_exists:
        paths.append(repo_root / "problems.local.json")
    return paths


def validate_file(path: Path) -> tuple[bool, list[str]]:
    """1ファイルを検証する。(成功したか, 違反メッセージ一覧) を返す。

    ファイルが存在しない・JSON として壊れている場合も「違反」として
    メッセージ1件に落とし込む(呼び出し側は成否だけ見れば良いようにする)。
    """
    if not path.exists():
        return False, [f"ファイルが見つかりません: {path}"]
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        return False, [f"JSON のパースに失敗しました: {e}"]
    errors = validate_sym(data)
    return (not errors), errors


def main(argv: list[str]) -> int:
    repo_root = Path(__file__).resolve().parent.parent
    local_exists = (repo_root / "problems.local.json").exists()
    paths = resolve_paths(argv, repo_root, local_exists)

    overall_ok = True
    for path in paths:
        ok, errors = validate_file(path)
        if not ok:
            overall_ok = False
            print(f"[{path.name}] 検証失敗: {len(errors)} 件の違反")
            for e in errors:
                print(f"  - {e}")
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        categories = data["sym"]["categories"]
        total_items = sum(len(c["items"]) for c in categories)
        print(f"[{path.name}] 検証成功: {len(categories)} カテゴリ, 計 {total_items} 行")
        for c in categories:
            print(f"  - {c.get('id')}: {len(c['items'])} 行")

    return 0 if overall_ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
