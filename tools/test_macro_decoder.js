#!/usr/bin/env node
/**
 * macro-decoder.js に対するテスト。
 *
 * このリポジトリには JS 用のテストフレームワーク導入実績が無いため、
 * tools/test_validate_problems.py 等の慣習(assert ベースの素朴なランナー)
 * に合わせる。実行:
 *   node tools/test_macro_decoder.js
 *
 * 実測ベクタ(01012d 0102e1 010137 0103e1 00 / 0102e1 01012d 010137 0103e1 00
 * / 010134 010134 00 → "->" / "=>" / "::")は、持ち主の実機キーボードに
 * 書き込み済みのマクロ M0/M1/M2 を Vial プロトコルの macro_get_buffer で
 * 読んだ生バイト列そのもの(keymap-studio/tools/apply_keymap.py の
 * MACRO_DEFINITIONS と同じ定義から2026-08-15に取得)。
 */

"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

const MacroDecoder = require(path.join(__dirname, "..", "macro-decoder.js"));

// hex トークン("01","2d",...)の配列からバイト配列を作るテスト用ヘルパー。
function bytesFromHex(tokens) {
  return tokens.map((h) => parseInt(h, 16));
}

// --- splitMacroBuffer -------------------------------------------------

function test_splitMacroBuffer_splits_on_zero_byte() {
  const bytes = bytesFromHex(["01", "01", "2d", "00", "01", "01", "34", "00"]);
  const macros = MacroDecoder.splitMacroBuffer(bytes);
  assert.deepEqual(macros, [
    [0x01, 0x01, 0x2d],
    [0x01, 0x01, 0x34],
  ]);
}

function test_splitMacroBuffer_empty_macro_between_terminators() {
  const bytes = bytesFromHex(["01", "01", "2d", "00", "00"]);
  const macros = MacroDecoder.splitMacroBuffer(bytes);
  assert.deepEqual(macros, [[0x01, 0x01, 0x2d], []]);
}

// --- parseMacroActions --------------------------------------------------

function test_parseMacroActions_decodes_basic_tap_down_up() {
  // tap KC_MINS(0x2d), down KC_LSFT(0xe1), up KC_LSFT
  const bytes = bytesFromHex(["01", "01", "2d", "01", "02", "e1", "01", "03", "e1"]);
  const actions = MacroDecoder.parseMacroActions(bytes);
  assert.deepEqual(actions, [
    { op: "tap", code: 0x2d },
    { op: "down", code: 0xe1 },
    { op: "up", code: 0xe1 },
  ]);
}

function test_parseMacroActions_decodes_vial_ext_2byte_little_endian() {
  // VIAL_MACRO_EXT_TAP(5) + 2バイト LE キーコード 0x1234
  const bytes = bytesFromHex(["01", "05", "34", "12"]);
  const actions = MacroDecoder.parseMacroActions(bytes);
  assert.deepEqual(actions, [{ op: "tap", code: 0x1234 }]);
}

function test_parseMacroActions_treats_raw_bytes_as_text() {
  // SS_QMK_PREFIX(0x01) を伴わない生バイトは send_string の直書き文字列扱い
  const bytes = [0x68, 0x69]; // "hi"
  const actions = MacroDecoder.parseMacroActions(bytes);
  assert.deepEqual(actions, [
    { op: "text", text: "h" },
    { op: "text", text: "i" },
  ]);
}

function test_parseMacroActions_skips_unknown_escape_without_crashing() {
  // 0x01 の後に未知のオペコード(0x99)が来ても、1バイト読み飛ばして継続する
  const bytes = bytesFromHex(["01", "99", "01", "01", "2d"]);
  const actions = MacroDecoder.parseMacroActions(bytes);
  assert.deepEqual(actions, [{ op: "tap", code: 0x2d }]);
}

// --- decodeActionsToText -------------------------------------------------

function test_decodeActionsToText_applies_shift_state_across_actions() {
  // down Shift, tap KC_MINS(JIS: シフト時 '='), tap KC_DOT(JIS: シフト時 '>'), up Shift
  const actions = [
    { op: "down", code: 0xe1 },
    { op: "tap", code: 0x2d },
    { op: "tap", code: 0x37 },
    { op: "up", code: 0xe1 },
  ];
  assert.equal(MacroDecoder.decodeActionsToText(actions), "=>");
}

function test_decodeActionsToText_tap_without_shift_uses_base_char() {
  // tap KC_MINS, down Shift, tap KC_DOT, up Shift => "-" + ">" (M0 と同じ形)
  const actions = [
    { op: "tap", code: 0x2d },
    { op: "down", code: 0xe1 },
    { op: "tap", code: 0x37 },
    { op: "up", code: 0xe1 },
  ];
  assert.equal(MacroDecoder.decodeActionsToText(actions), "->");
}

function test_decodeActionsToText_passes_through_text_actions() {
  assert.equal(
    MacroDecoder.decodeActionsToText([{ op: "text", text: "h" }, { op: "text", text: "i" }]),
    "hi"
  );
}

function test_decodeActionsToText_returns_null_for_unresolvable_keycode() {
  // 0xFFFF はどの usage テーブルにも無い(レイヤーキー等、文字を出さないキー)
  assert.equal(MacroDecoder.decodeActionsToText([{ op: "tap", code: 0xffff }]), null);
}

function test_decodeActionsToText_empty_actions_yields_empty_string() {
  assert.equal(MacroDecoder.decodeActionsToText([]), "");
}

// --- jisChars -------------------------------------------------------------

function test_jisChars_uses_jis_effective_output_not_us() {
  // KC_MINS: US では unshift '-' / shift '_' だが、JIS 実効出力では shift '='
  assert.deepEqual(MacroDecoder.jisChars(0x2d), ["-", "="]);
  // KC_DOT: JIS 実効出力は unshift '.' / shift '>'
  assert.deepEqual(MacroDecoder.jisChars(0x37), [".", ">"]);
  // KC_QUOT: JIS 実効出力は unshift ':'
  assert.deepEqual(MacroDecoder.jisChars(0x34)[0], ":");
}

function test_jisChars_returns_undefined_for_non_printing_key() {
  assert.equal(MacroDecoder.jisChars(0xe1), undefined); // KC_LSFT自体は文字を出さない
}

// --- decodeMacroBuffer (統合: 実測ベクタ) ---------------------------------

function test_decodeMacroBuffer_decodes_real_m0_m1_m2_vectors() {
  // M0 "->" / M1 "=>" / M2 "::"。実機 Cornix に書き込み済みのマクロを
  // macro_get_buffer で読んだ生バイト列(2026-08-15 実測)。
  const hex = [
    "01", "01", "2d", "01", "02", "e1", "01", "01", "37", "01", "03", "e1", "00", // M0: -> => "->"
    "01", "02", "e1", "01", "01", "2d", "01", "01", "37", "01", "03", "e1", "00", // M1: => => "=>"
    "01", "01", "34", "01", "01", "34", "00", // M2: :: => "::"
  ];
  const bytes = bytesFromHex(hex);
  const decoded = MacroDecoder.decodeMacroBuffer(bytes);
  assert.deepEqual(decoded, ["->", "=>", "::"]);
}

function test_decodeMacroBuffer_treats_empty_macro_as_null() {
  const bytes = bytesFromHex(["00", "01", "01", "2d", "00"]);
  const decoded = MacroDecoder.decodeMacroBuffer(bytes);
  assert.deepEqual(decoded, [null, "-"]);
}

function test_decodeMacroBuffer_accepts_uint8array() {
  const bytes = new Uint8Array(bytesFromHex(["01", "01", "34", "01", "01", "34", "00"]));
  assert.deepEqual(MacroDecoder.decodeMacroBuffer(bytes), ["::"]);
}

const TESTS = [
  test_splitMacroBuffer_splits_on_zero_byte,
  test_splitMacroBuffer_empty_macro_between_terminators,
  test_parseMacroActions_decodes_basic_tap_down_up,
  test_parseMacroActions_decodes_vial_ext_2byte_little_endian,
  test_parseMacroActions_treats_raw_bytes_as_text,
  test_parseMacroActions_skips_unknown_escape_without_crashing,
  test_decodeActionsToText_applies_shift_state_across_actions,
  test_decodeActionsToText_tap_without_shift_uses_base_char,
  test_decodeActionsToText_passes_through_text_actions,
  test_decodeActionsToText_returns_null_for_unresolvable_keycode,
  test_decodeActionsToText_empty_actions_yields_empty_string,
  test_jisChars_uses_jis_effective_output_not_us,
  test_jisChars_returns_undefined_for_non_printing_key,
  test_decodeMacroBuffer_decodes_real_m0_m1_m2_vectors,
  test_decodeMacroBuffer_treats_empty_macro_as_null,
  test_decodeMacroBuffer_accepts_uint8array,
];

if (require.main === module) {
  let passed = 0;
  for (const t of TESTS) {
    try {
      t();
      passed++;
      console.log(`PASS ${t.name}`);
    } catch (e) {
      console.log(`FAIL ${t.name}: ${e.message}`);
    }
  }
  console.log(`${passed}/${TESTS.length} passed`);
  if (passed !== TESTS.length) process.exit(1);
}
