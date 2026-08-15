/**
 * Vial/VIA マクロバッファの純デコーダ(DOM 非依存)。
 *
 * WebHID の macro_get_buffer で読んだ生バイト列を、実際に画面へ出力される
 * 文字列(JIS 実効出力)に変換する。ブラウザでは <script src="macro-decoder.js">
 * として読み込み、`window.MacroDecoder` としてグローバルに公開する。
 * Node からは require() で読み込み、tools/test_macro_decoder.js で単体テスト
 * する(このリポジトリに JS のビルドステップは無いので、ブラウザ/Node 両方で
 * そのまま動く最小限の UMD 風エクスポートにしてある)。
 *
 * プロトコルの出典: keymap-studio/tools/apply_keymap.py のコメント
 * (vial-qmk の quantum/dynamic_keymap.c・send_string_keycodes.h・quantum/vial.h
 * を2026-08-09に確認した内容と同じ)。
 *   マクロは 0x00 区切りで連結される。各アクションは
 *     [SS_QMK_PREFIX=1][操作コード][キーコード...]
 *   操作コードは タップ/ダウン/アップ = 1/2/3(キーコード1バイト)、
 *   Vial拡張版が 5/6/7(キーコード2バイト・リトルエンディアン)。
 *   SS_QMK_PREFIX を伴わない生バイトは send_string の ASCII 直書き文字列。
 *
 * JIS 実効出力テーブルは index.html の HID_CHARS / HID_CHARS_JIS と値を
 * 一致させてある(keymap-studio/tools/jis.py が src/jis.ts と値を一致させて
 * いるのと同じ理由: このモジュールは DOM 非依存にするため index.html の
 * テーブルを直接 import できず、値を手動で同期させている)。
 * どちらかを変更したら両方直すこと。
 */

(function (root) {
  "use strict";

  var SS_QMK_PREFIX = 0x01;
  var SS_TAP_CODE = 0x01, SS_DOWN_CODE = 0x02, SS_UP_CODE = 0x03, SS_DELAY_CODE = 0x04;
  var VIAL_MACRO_EXT_TAP = 0x05, VIAL_MACRO_EXT_DOWN = 0x06, VIAL_MACRO_EXT_UP = 0x07;

  var BASIC_OP = {};
  BASIC_OP[SS_TAP_CODE] = "tap";
  BASIC_OP[SS_DOWN_CODE] = "down";
  BASIC_OP[SS_UP_CODE] = "up";

  var EXT_OP = {};
  EXT_OP[VIAL_MACRO_EXT_TAP] = "tap";
  EXT_OP[VIAL_MACRO_EXT_DOWN] = "down";
  EXT_OP[VIAL_MACRO_EXT_UP] = "up";

  var LSFT = 0xe1, RSFT = 0xe5;

  // HID usage -> [無シフト文字, シフト文字]。index.html の HID_CHARS_JIS と
  // 同じ値(US 配列の HID_CHARS 相当は、JIS 側に無い usage のフォールバックとして
  // JIS_BASE に統合済み)。
  var JIS_BASE = {};
  (function () {
    var az = "abcdefghijklmnopqrstuvwxyz";
    for (var i = 0; i < 26; i++) JIS_BASE[0x04 + i] = [az[i], az[i].toUpperCase()];
    // 数字段(JIS シフト面)。index.html の HID_CHARS_JIS と同じ。
    var num = "1234567890";
    var numSJis = ["!", '"', "#", "$", "%", "&", "'", "(", ")", ""];
    for (var d = 0; d < 10; d++) JIS_BASE[0x1e + d] = [num[d], numSJis[d]];
    Object.assign(JIS_BASE, {
      0x28: ["\n", "\n"], 0x2b: ["\t", "\t"], 0x2c: [" ", " "],
      // 記号段。JIS 実効出力(index.html の HID_CHARS_JIS と同じ値)。
      0x2d: ["-", "="], 0x2e: ["^", "~"], 0x2f: ["@", "`"], 0x30: ["[", "{"],
      0x31: ["]", "}"], 0x32: ["]", "}"], 0x33: [";", "+"], 0x34: [":", "*"],
      0x36: [",", "<"], 0x37: [".", ">"], 0x38: ["/", "?"],
      0x87: ["\\", "_"],  // INT1 (ろ)
      0x89: ["\\", "|"],  // INT3 (¥)
      0x54: ["/", "/"], 0x55: ["*", "*"], 0x56: ["-", "-"], 0x57: ["+", "+"],
      0x58: ["\n", "\n"], 0x63: [".", "."], 0x67: ["=", "="]
    });
    var kp = "1234567890";
    for (var k = 0; k < 10; k++) JIS_BASE[0x59 + k] = [kp[k], kp[k]];
  })();

  /** HID usage -> JIS 実効出力の [無シフト文字, シフト文字]。文字を出さないキー(修飾・矢印等)は undefined。 */
  function jisChars(code) {
    return JIS_BASE[code];
  }

  /**
   * 0x00 区切りのマクロバッファ全体を、マクロ単位のバイト列(0x00 を含まない)に分割する。
   * @param {number[]} bytes
   * @returns {number[][]}
   */
  function splitMacroBuffer(bytes) {
    var macros = [];
    var cur = [];
    for (var i = 0; i < bytes.length; i++) {
      if (bytes[i] === 0x00) {
        macros.push(cur);
        cur = [];
      } else {
        cur.push(bytes[i]);
      }
    }
    if (cur.length) macros.push(cur);  // 終端 0x00 が無い末尾断片(壊れたバッファ対策)
    return macros;
  }

  /**
   * 1マクロ分のバイト列を tap/down/up/text のアクション列に変換する。
   * 未知のエスケープ(将来の拡張オペコード等)は1バイト読み飛ばして継続し、
   * クラッシュしない(パース不能なマクロは無効化されるだけで良い)。
   * @param {number[]} bytes
   * @returns {Array<{op:string, code?:number, text?:string}>}
   */
  function parseMacroActions(bytes) {
    var actions = [];
    var i = 0;
    while (i < bytes.length) {
      if (bytes[i] === SS_QMK_PREFIX && i + 1 < bytes.length) {
        var opByte = bytes[i + 1];
        if (BASIC_OP[opByte]) {
          if (i + 2 >= bytes.length) break;
          actions.push({ op: BASIC_OP[opByte], code: bytes[i + 2] });
          i += 3;
          continue;
        }
        if (EXT_OP[opByte]) {
          if (i + 3 >= bytes.length) break;
          var code = bytes[i + 2] | (bytes[i + 3] << 8);  // little-endian
          actions.push({ op: EXT_OP[opByte], code: code });
          i += 4;
          continue;
        }
        if (opByte === SS_DELAY_CODE) {
          if (i + 3 >= bytes.length) break;
          i += 4;  // 遅延は文字出力に関係しないので読み飛ばす
          continue;
        }
        // 未知のオペコード: vial-gui の macro_deserialize_v2 と同じ復旧策
        // (プレフィックス+オペコードの2バイトを読み飛ばして続行)
        i += 2;
        continue;
      }
      // SS_QMK_PREFIX を伴わない生バイト = send_string の ASCII 直書き文字
      actions.push({ op: "text", text: String.fromCharCode(bytes[i]) });
      i += 1;
    }
    return actions;
  }

  function isShiftCode(code) {
    return code === LSFT || code === RSFT;
  }

  /**
   * アクション列を実際の出力文字列(JIS 実効出力)に変換する。
   * 解決できない tap(このテーブルに無いキーコード)が1つでもあれば、
   * そのマクロ全体を「案内不能」として null を返す(部分的に壊れた文字列を
   * 誤案内するより、静かに無効化する方が安全なため)。
   * @param {Array<{op:string, code?:number, text?:string}>} actions
   * @returns {string|null}
   */
  function decodeActionsToText(actions) {
    var shiftHeld = false;
    var out = "";
    for (var i = 0; i < actions.length; i++) {
      var a = actions[i];
      if (a.op === "text") {
        out += a.text;
        continue;
      }
      if (isShiftCode(a.code)) {
        if (a.op === "down") shiftHeld = true;
        else if (a.op === "up") shiftHeld = false;
        continue;
      }
      if (a.op !== "tap") continue;  // shift 以外の down/up(他修飾の保持等)は文字を出さない
      var chars = jisChars(a.code);
      if (!chars) return null;
      var ch = shiftHeld ? chars[1] : chars[0];
      if (ch == null) return null;
      out += ch;
    }
    return out;
  }

  /**
   * マクロバッファ全体(macro_get_buffer で読んだ生バイト列)を、
   * マクロインデックス順の出力文字列に変換する。
   * @param {Uint8Array|number[]} bytes
   * @returns {(string|null)[]} macros[i] = マクロ i の実効出力文字列。
   *   空マクロ・案内不能なマクロは null。
   */
  function decodeMacroBuffer(bytes) {
    var arr = Array.isArray(bytes) ? bytes : Array.from(bytes);
    return splitMacroBuffer(arr).map(function (macroBytes) {
      if (!macroBytes.length) return null;
      var text = decodeActionsToText(parseMacroActions(macroBytes));
      return text || null;  // 空文字列も「案内対象なし」として null 扱い
    });
  }

  /**
   * バイト列を hex 文字列(区切りなし、小文字2桁/バイト)にする。localStorage は
   * バイナリを保持できないため、WebHID で読んだマクロ生バッファ(Uint8Array)を
   * JSON に保存できる形にするのに使う。
   * @param {Uint8Array|number[]} bytes
   * @returns {string}
   */
  function bytesToHex(bytes) {
    var arr = Array.isArray(bytes) ? bytes : Array.from(bytes);
    return arr.map(function (b) { return (b & 0xff).toString(16).padStart(2, "0"); }).join("");
  }

  /**
   * bytesToHex の逆変換。奇数長・空文字列も壊れずに扱う(空文字列は空配列)。
   * @param {string} hex
   * @returns {number[]}
   */
  function hexToBytes(hex) {
    var s = String(hex || "");
    var out = [];
    for (var i = 0; i + 1 < s.length; i += 2) out.push(parseInt(s.substr(i, 2), 16));
    return out;
  }

  /**
   * 残り文字列(まだ打っていない部分)の先頭が、いずれかのマクロ出力と前方一致するか
   * 調べる。一致するものが複数あれば最長一致を採用する(短いマクロが長いマクロの
   * 接頭辞になるケースの曖昧さ回避)。decodeMacroBuffer の null(空/案内不能)エントリは無視する。
   * @param {string} rest
   * @param {(string|null)[]} macroTexts decodeMacroBuffer と同じ、マクロインデックス順の配列
   * @returns {{index:number, text:string}|null}
   */
  function matchMacroPrefix(rest, macroTexts) {
    if (!rest || !macroTexts || !macroTexts.length) return null;
    var best = null;
    for (var i = 0; i < macroTexts.length; i++) {
      var t = macroTexts[i];
      if (!t || !rest.startsWith(t)) continue;
      if (!best || t.length > best.text.length) best = { index: i, text: t };
    }
    return best;
  }

  /**
   * マクロキー(qmk_id="M<index>"、内部的には 0x7700+index の "macro" タイプ)が
   * 置かれているレイヤー/行/列を探す、DOM 非依存の簡易版。layers は
   * [layer][row][col] = {t, index, ...} の3次元配列(index.html の buildLayer 等で
   * デコード済みのキー表現と同じ形)。同じマクロが複数箇所にあれば、レイヤー番号が
   * 低い方・見つかった順で最初のものを返す。
   *
   * index.html 本体側の findMacroKey() は、これに加えて物理キーの存在チェック
   * (physHas)・トランスペアレントキーのベースレイヤーへのフォールバック(effKey)も
   * 行う。この関数はそれらを省いた素の探索(テスト・参照用)。
   * @param {Array} layers
   * @param {number} index
   * @returns {{layer:number, r:number, c:number}|null}
   */
  function findMacroKeyPosition(layers, index) {
    if (!Array.isArray(layers)) return null;
    for (var L = 0; L < layers.length; L++) {
      var grid = layers[L];
      if (!grid) continue;
      for (var r = 0; r < grid.length; r++) {
        var row = grid[r];
        if (!row) continue;
        for (var c = 0; c < row.length; c++) {
          var k = row[c];
          if (k && k.t === "macro" && k.index === index) return { layer: L, r: r, c: c };
        }
      }
    }
    return null;
  }

  /**
   * 指定レイヤーへ切り替えるレイヤーアクセスキー(MO/LT/TT/OSL/LM)を、ベースレイヤー
   * (layers[0])から探す、DOM 非依存の簡易版。index.html 本体側の findLayerKey() は、
   * これに加えて物理キーの存在チェック(physHas)も行う。この関数はそれを省いた素の
   * 探索(テスト・参照用)。layer が 0(ベースレイヤー自体)のときはアクセスキー不要
   * なので常に null を返す。
   * @param {Array} layers
   * @param {number} layer
   * @returns {{r:number, c:number}|null}
   */
  var LAYER_ACCESS_TYPES = { mo: true, lt: true, tt: true, osl: true, lm: true };
  function findLayerAccessKeyPosition(layers, layer) {
    if (!Array.isArray(layers) || !layer) return null;
    var base = layers[0];
    if (!base) return null;
    for (var r = 0; r < base.length; r++) {
      var row = base[r];
      if (!row) continue;
      for (var c = 0; c < row.length; c++) {
        var k = row[c];
        if (k && LAYER_ACCESS_TYPES[k.t] && k.layer === layer) return { r: r, c: c };
      }
    }
    return null;
  }

  /**
   * マクロ案内のハイライト対象を、表示中のレイヤー(viewLayer)を踏まえて決定する。
   * 通常の1文字案内(hl-layer -> hl-target の2段機構)とそろえてある:
   *   - マクロキーがベースレイヤー(0)以外にあるなら、そこへ切り替えるレイヤー
   *     アクセスキーの位置を layerHintPos として返す。表示レイヤーに関わらず常に返す
   *     (アクセスキーはベースレイヤー上の物理キーなので、どのレイヤーを見ていても
   *     案内として有効なため。findKeyForChar の layerKey が表示レイヤーを問わず
   *     光るのと同じ扱い)。
   *   - 表示レイヤーがマクロキーのレイヤーと一致するときだけ、マクロキー自身の位置を
   *     macroHintPos として返す。一致しない間にマクロキーの物理位置を光らせると、
   *     その位置には別のキーが乗っていて誤案内になるため null にする。
   * @param {{index:number, text:string, pos:({layer:number,r:number,c:number}|null)}|null} macroHint resolveMacroHint の戻り値
   * @param {Array} layers
   * @param {number} viewLayer
   * @returns {{layerHintPos:({r:number,c:number}|null), macroHintPos:({r:number,c:number}|null)}}
   */
  function resolveMacroHighlight(macroHint, layers, viewLayer) {
    if (!macroHint || !macroHint.pos) return { layerHintPos: null, macroHintPos: null };
    var layerHintPos = findLayerAccessKeyPosition(layers, macroHint.pos.layer);
    var macroHintPos = macroHint.pos.layer === viewLayer
      ? { r: macroHint.pos.r, c: macroHint.pos.c }
      : null;
    return { layerHintPos: layerHintPos, macroHintPos: macroHintPos };
  }

  /**
   * 通常の1文字案内とマクロ案内の両方が有効なとき、表示レイヤーの自動追従先
   * (index.html の setViewLayer に渡すレイヤー番号)を決める。
   *
   * マクロの前方一致が有効な間は、文字案内側のレイヤー(charLayer)がどこであっても
   * マクロのレイヤーを優先する(マクロがこのキーマップの推奨打鍵であるため)。
   * 例えば "-" が単キーとして L1 にあり、マクロ "->"(M0)が L2 にある場合、
   * charLayer=1 でも macroHint のレイヤー(2)を返す。これにより M0/M2 のように
   * 1文字目が別レイヤーの単キーとして存在するマクロでも、表示レイヤーが実際の
   * マクロキーの位置(L2)に合い、resolveMacroHighlight() の macroHintPos が
   * 有効になる("=" のように1文字目がマクロと同じレイヤーにしか無い場合だけ
   * 偶然一致していた、という非対称性を解消する)。
   *
   * マクロが無ければ(前方一致していなければ)文字案内のレイヤーにそのまま従う
   * (従来どおりの挙動)。文字案内・マクロ案内のどちらも無ければ null を返し、
   * 呼び出し側は表示レイヤーを変更しない。
   * @param {number|null} charLayer findKeyForChar の結果の layer(該当キーが
   *   このキーマップに無ければ null)
   * @param {{index:number, text:string, pos:({layer:number,r:number,c:number}|null)}|null} macroHint resolveMacroHint の戻り値
   * @returns {number|null}
   */
  function pickViewLayer(charLayer, macroHint) {
    if (macroHint && macroHint.pos) return macroHint.pos.layer;
    return charLayer == null ? null : charLayer;
  }

  /**
   * matchMacroPrefix + findMacroKeyPosition をまとめた、案内フック1回分の結果。
   * マクロ出力への前方一致が無ければ null(pos が見つからない場合も、一致自体は
   * 有効なので null にはしない — pos: null のオブジェクトを返す)。
   * @param {string} rest
   * @param {(string|null)[]} macroTexts
   * @param {Array} layers
   * @returns {{index:number, text:string, pos:({layer:number,r:number,c:number}|null)}|null}
   */
  function resolveMacroHint(rest, macroTexts, layers) {
    var match = matchMacroPrefix(rest, macroTexts);
    if (!match) return null;
    return { index: match.index, text: match.text, pos: findMacroKeyPosition(layers, match.index) };
  }

  /**
   * マクロ読込結果をログ表示用の短い要約文字列にする。
   * 例: "マクロ3件: -> / => / ::"。出力が長いマクロは maxChars 文字で切って "…" を付ける。
   * デコードできなかった(null)マクロは "(解析不能)" と表示する(件数からは静かに除外しない)。
   * @param {(string|null)[]} texts
   * @param {number} [maxChars=8]
   * @returns {string|null} texts が空/未指定なら null(「マクロ自体が無い」と「0件」を
   *   呼び出し側で区別できるように、空文字列ではなく null を返す)
   */
  function formatMacroSummary(texts, maxChars) {
    if (!texts || !texts.length) return null;
    var max = maxChars || 8;
    var parts = texts.map(function (t) {
      if (t == null) return "(解析不能)";
      return t.length > max ? t.slice(0, max) + "…" : t;
    });
    return "マクロ" + texts.length + "件: " + parts.join(" / ");
  }

  var api = {
    splitMacroBuffer: splitMacroBuffer,
    parseMacroActions: parseMacroActions,
    decodeActionsToText: decodeActionsToText,
    decodeMacroBuffer: decodeMacroBuffer,
    jisChars: jisChars,
    bytesToHex: bytesToHex,
    hexToBytes: hexToBytes,
    matchMacroPrefix: matchMacroPrefix,
    findMacroKeyPosition: findMacroKeyPosition,
    findLayerAccessKeyPosition: findLayerAccessKeyPosition,
    resolveMacroHighlight: resolveMacroHighlight,
    pickViewLayer: pickViewLayer,
    resolveMacroHint: resolveMacroHint,
    formatMacroSummary: formatMacroSummary
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.MacroDecoder = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
