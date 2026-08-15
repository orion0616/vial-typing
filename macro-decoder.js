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

  var api = {
    splitMacroBuffer: splitMacroBuffer,
    parseMacroActions: parseMacroActions,
    decodeActionsToText: decodeActionsToText,
    decodeMacroBuffer: decodeMacroBuffer,
    jisChars: jisChars
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.MacroDecoder = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
