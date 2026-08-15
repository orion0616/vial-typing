# Vial Typing

Vial対応キーボード全般で使えるタイピング練習サイト。

接続したキーボードから**レイアウト定義とキーマップを直接読み取り**、次に押すべきキー（レイヤーキー・Shiftの押し順を含む）をキーボード図上にインジケータ表示します。[Cornix](https://en.zfrontier.com/products/in-stock-cornix-tented-low-profile-split-ergo-keyboard-by-jezail-funder)（Jezail Funder）向けに開発し、汎用化したものです。

このリポジトリは [shakushakupanda/vial-typing](https://github.com/shakushakupanda/vial-typing) の fork です。原作者に感謝します。fork 版では記号・レイヤー練習モードの問題データを Rust / Java / Markdown 向けに差し替え、問題データを `problems.json` として外部化しています。

## 特徴

- **レイアウト自動認識**: WebHID（Vialプロトコル）で接続キーボードからレイアウト定義（xz圧縮vial.json）とキーマップを読み取り。QMK(Vial)/RMKどちらのファームウェアにも対応
- **ファイル読み込み**: `vial.json`（レイアウト）と `.vil`（キーマップ）のドラッグ＆ドロップにも対応
- **4モード**: 英単語・英文 / 日本語ローマ字（ヘボン式・訓令式両対応）/ 記号・レイヤー練習 / ミックス
- **記号・レイヤーのカテゴリ選択**: problems.json のカテゴリ（Rust/Java/Markdown等）ごとにON/OFFできるチップUI。選択状態は保存され次回訪問時も復元
- **マクロ入力案内**: キーマップのマクロバッファも読み取り、次に打つ文字列がマクロの出力と前方一致すればマクロキーを案内（1文字ずつの案内と並行して表示）
- **寿司打スタイル**: 30・60・90秒選択、30コンボごとに+1秒ボーナス、総合スコアとランク判定
- **入力案内のカスタマイズ**: Shift優先/レイヤー優先、数字・記号のレイヤー固定、第2候補の薄表示
- **効果音**: タイプ音・コンボ音・ミス音（ON/OFF切替可）

## 使い方

ブラウザ（Chrome / Edge 推奨。WebHIDが必要）で開き、「キーボードから読み取る」を押すだけ。ビルド不要ですが、問題データ（`problems.json`）を `fetch` で読み込むため、`index.html` をローカルサーバー経由で配信して開く必要があります（`file://` で直接開くと問題データを読み込めません）。

```bash
python3 -m http.server
```

を実行し、`http://localhost:8000/` にアクセスしてください。

## ローカルコーパスの生成（任意）

同梱の `problems.json`（rust/java/markdown）は汎用のサンプル行です。手元の実プロジェクトから実際に書いたコード・文章の行を抜き出し、自分のタイピング傾向に近い練習題材を追加したい場合は `tools/gen_local_corpus.py` を使います。

```bash
python3 tools/gen_local_corpus.py --src <ディレクトリ> [--src <ディレクトリ> ...] [-o problems.local.json]
```

- 指定ディレクトリ以下を再帰的に走査し、`.rs` / `.java` / `.md` ファイルから、印字可能 ASCII のみ・長さ15〜70文字程度の行を抽出します（インデントは落とし、重複は除去、import/use文やコメント行だけの行は完全除外せず比率を絞って混ぜます）。処理は決定的なので、同じ入力なら常に同じ出力になります
- 出力は `problems.local.json`（`-o` で変更可）。`problems.json` の `sym.categories` と同形のカテゴリ（`local-rust` / `local-java` / `local-markdown`）として書き出されます。該当行が1件も無かった言語のカテゴリは出力されません
- `--max-per-lang`（既定300）で言語ごとの最大採用行数を調整できます
- `problems.local.json` は **`.gitignore` 済みで、このリポジトリにコミットされません**（手元の実コード由来のため）。`index.html` は起動時に `problems.json` を読み込んだ後、`problems.local.json` があれば自動でカテゴリに追加します（無ければ何も起きません）
- `tools/validate_problems.py`（引数無し）は `problems.json` に加えて `problems.local.json` が存在すればそれも検証します

## License

This project is licensed under the MIT License. See [LICENSE](./LICENSE) for details.

## 日課運用(この fork の所有者向け)

- 練習 URL: **http://localhost:8017**(launchd で常時起動: `~/Library/LaunchAgents/com.nobutaka.vial-typing.plist`。停止は `launchctl bootout gui/$UID/com.nobutaka.vial-typing`)
- 自分の実コードから問題を補充: `python3 tools/gen_local_corpus.py --src ~/dev/rust-study --src ~/dev/keymap-studio -o problems.local.json`(生成物は gitignore 済み・コミット禁止)
- 同梱コーパスを編集したら `python3 tools/validate_problems.py` で検証
