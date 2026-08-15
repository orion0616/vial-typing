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

// --- bytesToHex / hexToBytes (localStorage永続化のhex文字列化) --------------

function test_bytesToHex_hexToBytes_round_trip_real_vector() {
  // M0(実測ベクタの先頭)をそのまま hex 化 -> 復元して一致することを確認
  const hex = ["01", "01", "2d", "01", "02", "e1", "01", "01", "37", "01", "03", "e1", "00"];
  const bytes = bytesFromHex(hex);
  const encoded = MacroDecoder.bytesToHex(bytes);
  assert.equal(encoded, hex.join(""));
  assert.deepEqual(MacroDecoder.hexToBytes(encoded), bytes);
}

function test_bytesToHex_hexToBytes_round_trip_empty() {
  assert.equal(MacroDecoder.bytesToHex([]), "");
  assert.deepEqual(MacroDecoder.hexToBytes(""), []);
}

function test_bytesToHex_accepts_uint8array() {
  assert.equal(MacroDecoder.bytesToHex(new Uint8Array([0, 255, 16])), "00ff10");
}

// --- matchMacroPrefix (案内マッチングの純関数版) ----------------------------

function test_matchMacroPrefix_returns_longest_prefix_match() {
  assert.deepEqual(MacroDecoder.matchMacroPrefix("-> b", ["->", "=>", "::"]), { index: 0, text: "->" });
}

function test_matchMacroPrefix_returns_null_before_prefix_is_reached() {
  // "a->" の a 時点(残り文字列全体が "a->")では、どのマクロ出力の前方一致にもならない
  assert.equal(MacroDecoder.matchMacroPrefix("a->", ["->", "=>", "::"]), null);
}

function test_matchMacroPrefix_returns_null_for_empty_macro_list() {
  assert.equal(MacroDecoder.matchMacroPrefix("-> b", []), null);
}

function test_matchMacroPrefix_skips_null_entries() {
  assert.deepEqual(MacroDecoder.matchMacroPrefix("::x", [null, "::"]), { index: 1, text: "::" });
}

// --- findMacroKeyPosition ---------------------------------------------------

// v1相当のキーマップ断片: L0/L1は文字キーのみ、L2の(0,0)/(0,1)/(0,2)にM0/M1/M2
// (qmk_id="M0"等、0x7700+indexの"macro"タイプ)を配置。
function buildV1KeymapFragment() {
  const filler = () => Array.from({ length: 3 }, () =>
    Array.from({ length: 3 }, () => ({ t: "kc", code: 0x04, mods: 0 })));
  const l2 = filler();
  l2[0][0] = { t: "macro", index: 0 };
  l2[0][1] = { t: "macro", index: 1 };
  l2[0][2] = { t: "macro", index: 2 };
  return [filler(), filler(), l2];
}

function test_findMacroKeyPosition_finds_key_on_expected_layer() {
  const layers = buildV1KeymapFragment();
  assert.deepEqual(MacroDecoder.findMacroKeyPosition(layers, 0), { layer: 2, r: 0, c: 0 });
  assert.deepEqual(MacroDecoder.findMacroKeyPosition(layers, 2), { layer: 2, r: 0, c: 2 });
}

function test_findMacroKeyPosition_returns_null_when_absent() {
  const layers = buildV1KeymapFragment();
  assert.equal(MacroDecoder.findMacroKeyPosition(layers, 5), null);
}

// --- findLayerAccessKeyPosition ---------------------------------------------

// buildV1KeymapFragment に、L0の(1,0)にL2へのアクセスキーMO(2)を追加した断片。
function buildV1KeymapFragmentWithLayerAccess() {
  const layers = buildV1KeymapFragment();
  layers[0][1][0] = { t: "mo", layer: 2 };
  return layers;
}

function test_findLayerAccessKeyPosition_finds_mo_key_on_base_layer() {
  const layers = buildV1KeymapFragmentWithLayerAccess();
  assert.deepEqual(MacroDecoder.findLayerAccessKeyPosition(layers, 2), { r: 1, c: 0 });
}

function test_findLayerAccessKeyPosition_returns_null_for_base_layer_itself() {
  const layers = buildV1KeymapFragmentWithLayerAccess();
  assert.equal(MacroDecoder.findLayerAccessKeyPosition(layers, 0), null);
}

function test_findLayerAccessKeyPosition_returns_null_when_no_access_key() {
  const layers = buildV1KeymapFragmentWithLayerAccess();
  assert.equal(MacroDecoder.findLayerAccessKeyPosition(layers, 5), null);
}

// --- resolveMacroHighlight (表示レイヤーに応じた案内対象の切替) --------------

function test_resolveMacroHighlight_targets_layer_access_key_when_view_layer_differs() {
  // L2のマクロM0に前方一致した状態で、表示中はL0(まだ切り替えていない)
  // -> MO(2)の位置がlayer-hint対象。マクロキー自体はまだ光らせない。
  const layers = buildV1KeymapFragmentWithLayerAccess();
  const mh = MacroDecoder.resolveMacroHint("-> b", ["->", "=>", "::"], layers);
  const highlight = MacroDecoder.resolveMacroHighlight(mh, layers, 0);
  assert.deepEqual(highlight, { layerHintPos: { r: 1, c: 0 }, macroHintPos: null });
}

function test_resolveMacroHighlight_targets_macro_key_when_view_layer_matches() {
  // 表示レイヤーがL2(マクロキーのレイヤー)に一致 -> マクロキー自体がmacro-hint対象。
  // アクセスキー(MO(2))は表示レイヤーに関わらず引き続き案内対象のまま。
  const layers = buildV1KeymapFragmentWithLayerAccess();
  const mh = MacroDecoder.resolveMacroHint("-> b", ["->", "=>", "::"], layers);
  const highlight = MacroDecoder.resolveMacroHighlight(mh, layers, 2);
  assert.deepEqual(highlight, { layerHintPos: { r: 1, c: 0 }, macroHintPos: { r: 0, c: 0 } });
}

function test_resolveMacroHighlight_returns_nulls_when_no_macro_hint() {
  const layers = buildV1KeymapFragmentWithLayerAccess();
  assert.deepEqual(MacroDecoder.resolveMacroHighlight(null, layers, 0), { layerHintPos: null, macroHintPos: null });
}

// --- pickViewLayer (表示レイヤーの自動追従: マクロ優先) ----------------------

function test_pickViewLayer_prioritizes_macro_layer_over_char_layer() {
  // "-" が単キーとしてL1にある(charLayer=1)場合でも、マクロ(L2)を優先する
  const layers = buildV1KeymapFragmentWithLayerAccess();
  const mh = MacroDecoder.resolveMacroHint("-> b", ["->", "=>", "::"], layers);
  assert.equal(MacroDecoder.pickViewLayer(1, mh), 2);
}

function test_pickViewLayer_falls_back_to_char_layer_when_no_macro_hint() {
  assert.equal(MacroDecoder.pickViewLayer(1, null), 1);
}

function test_pickViewLayer_returns_null_when_neither_available() {
  assert.equal(MacroDecoder.pickViewLayer(null, null), null);
}

function test_pickViewLayer_prioritizes_macro_layer_even_when_char_lookup_fails() {
  // findKeyForChar が見つからない(charLayer=null、「⚠見つかりません」分岐)場合でも
  // マクロがあればそのレイヤーを優先する
  const layers = buildV1KeymapFragmentWithLayerAccess();
  const mh = MacroDecoder.resolveMacroHint("-> b", ["->", "=>", "::"], layers);
  assert.equal(MacroDecoder.pickViewLayer(null, mh), 2);
}

function test_pickViewLayer_is_symmetric_across_all_three_macros() {
  // 実機の状況を再現: "-"と":"はL1に単キー住所を持つが、"="はL2にしか無い
  // (=> だけ偶然ビューが合っていた、という非対称性が再発しないことを保証する)。
  // 3マクロとも、最終的にmacroHintPosが自身のマクロキー位置になることを確認する。
  const layers = buildV1KeymapFragmentWithLayerAccess();
  const macroTexts = ["->", "=>", "::"];
  const cases = [
    { text: "->", simulatedCharLayer: 1, index: 0 }, // "-" はL1に単キー住所
    { text: "=>", simulatedCharLayer: 2, index: 1 }, // "=" はL2にしか無い
    { text: "::", simulatedCharLayer: 1, index: 2 }, // ":" はL1に単キー住所
  ];
  for (const c of cases) {
    const mh = MacroDecoder.resolveMacroHint(c.text + " x", macroTexts, layers);
    assert.deepEqual(mh.pos, { layer: 2, r: 0, c: c.index }, c.text);
    const targetLayer = MacroDecoder.pickViewLayer(c.simulatedCharLayer, mh);
    assert.equal(targetLayer, 2, c.text + ": ビューはマクロのレイヤーになるべき");
    const highlight = MacroDecoder.resolveMacroHighlight(mh, layers, targetLayer);
    assert.deepEqual(
      highlight.macroHintPos,
      { r: 0, c: c.index },
      c.text + ": マクロキー自体がmacro-hint対象になるべき"
    );
  }
}

// --- resolveMacroHint (統合: 前方一致 -> マクロキー位置) --------------------

function test_resolveMacroHint_returns_position_once_prefix_reached() {
  const layers = buildV1KeymapFragment();
  const hint = MacroDecoder.resolveMacroHint("-> b", ["->", "=>", "::"], layers);
  assert.deepEqual(hint, { index: 0, text: "->", pos: { layer: 2, r: 0, c: 0 } });
}

function test_resolveMacroHint_returns_null_before_prefix_reached() {
  const layers = buildV1KeymapFragment();
  assert.equal(MacroDecoder.resolveMacroHint("a->", ["->", "=>", "::"], layers), null);
}

function test_resolveMacroHint_returns_null_when_no_macros_defined() {
  const layers = buildV1KeymapFragment();
  assert.equal(MacroDecoder.resolveMacroHint("-> b", [], layers), null);
}

// --- formatMacroSummary ------------------------------------------------------

function test_formatMacroSummary_lists_each_macro_output() {
  assert.equal(MacroDecoder.formatMacroSummary(["->", "=>", "::"]), "マクロ3件: -> / => / ::");
}

function test_formatMacroSummary_truncates_long_output() {
  assert.equal(MacroDecoder.formatMacroSummary(["0123456789"], 4), "マクロ1件: 0123…");
}

function test_formatMacroSummary_marks_undecodable_macros() {
  assert.equal(MacroDecoder.formatMacroSummary([null, "::"]), "マクロ2件: (解析不能) / ::");
}

function test_formatMacroSummary_returns_null_for_empty_or_missing_list() {
  assert.equal(MacroDecoder.formatMacroSummary([]), null);
  assert.equal(MacroDecoder.formatMacroSummary(null), null);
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
  test_bytesToHex_hexToBytes_round_trip_real_vector,
  test_bytesToHex_hexToBytes_round_trip_empty,
  test_bytesToHex_accepts_uint8array,
  test_matchMacroPrefix_returns_longest_prefix_match,
  test_matchMacroPrefix_returns_null_before_prefix_is_reached,
  test_matchMacroPrefix_returns_null_for_empty_macro_list,
  test_matchMacroPrefix_skips_null_entries,
  test_findMacroKeyPosition_finds_key_on_expected_layer,
  test_findMacroKeyPosition_returns_null_when_absent,
  test_findLayerAccessKeyPosition_finds_mo_key_on_base_layer,
  test_findLayerAccessKeyPosition_returns_null_for_base_layer_itself,
  test_findLayerAccessKeyPosition_returns_null_when_no_access_key,
  test_resolveMacroHighlight_targets_layer_access_key_when_view_layer_differs,
  test_resolveMacroHighlight_targets_macro_key_when_view_layer_matches,
  test_resolveMacroHighlight_returns_nulls_when_no_macro_hint,
  test_pickViewLayer_prioritizes_macro_layer_over_char_layer,
  test_pickViewLayer_falls_back_to_char_layer_when_no_macro_hint,
  test_pickViewLayer_returns_null_when_neither_available,
  test_pickViewLayer_prioritizes_macro_layer_even_when_char_lookup_fails,
  test_pickViewLayer_is_symmetric_across_all_three_macros,
  test_resolveMacroHint_returns_position_once_prefix_reached,
  test_resolveMacroHint_returns_null_before_prefix_reached,
  test_resolveMacroHint_returns_null_when_no_macros_defined,
  test_formatMacroSummary_lists_each_macro_output,
  test_formatMacroSummary_truncates_long_output,
  test_formatMacroSummary_marks_undecodable_macros,
  test_formatMacroSummary_returns_null_for_empty_or_missing_list,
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
