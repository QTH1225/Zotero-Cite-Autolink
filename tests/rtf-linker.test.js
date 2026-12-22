"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  linkCitationRTF,
  linkAuthorDateCitationRTF,
  linkBibliographyRTF,
  safeItemBookmark,
  detectEntryNumber,
  detectCSLFormat,
  tokenizeRTF,
  extractVisibleInfo,
} = require("../src/rtf-linker.js");

function assertBalancedBraces(rtf) {
  const tokens = tokenizeRTF(rtf);
  let depth = 0;
  for (const tok of tokens) {
    if (tok.type === "open") depth++;
    else if (tok.type === "close") depth--;
    assert.ok(depth >= 0, `Negative brace depth in: ${rtf}`);
  }
  assert.equal(depth, 0, `Unbalanced braces (depth=${depth}) in: ${rtf}`);
}

test("CUMT single superscript citation", () => {
  const res = linkCitationRTF("{\\super [1]}");
  assert.equal(res.changed, true);
  assert.equal(res.linkedCount, 1);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.startsWith("{\\rtf "));
  assert.ok(res.rtf.includes('HYPERLINK \\\\l "ZCL_ref_1"'));
  assert.ok(res.rtf.includes("{\\cf0\\ulnone 1}"));
  assert.equal(res.rtf.includes("\\deff0"), false);
  // Ensure Zotero's getText() visible result stays "[1]"
  const vis = extractVisibleInfo(tokenizeRTF(res.rtf)).visible;
  assert.equal(vis, "[1]");
});

test("CUMT combined & range citation [1,3-5]", () => {
  const res = linkCitationRTF("{\\super [1,3-5]}");
  assert.equal(res.changed, true);
  assert.equal(res.linkedCount, 3);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.includes('HYPERLINK \\\\l "ZCL_ref_1"'));
  assert.ok(res.rtf.includes('HYPERLINK \\\\l "ZCL_ref_3"'));
  assert.ok(res.rtf.includes('HYPERLINK \\\\l "ZCL_ref_5"'));
  assert.equal(extractVisibleInfo(tokenizeRTF(res.rtf)).visible, "[1,3-5]");
});

test("IEEE en-dash and uc0 unicode dash [12\\uc0\\u8211{}15]", () => {
  const res = linkCitationRTF("[12\\uc0\\u8211{}15]");
  assert.equal(res.changed, true);
  assert.equal(res.linkedCount, 2);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.includes("ZCL_ref_12"));
  assert.ok(res.rtf.includes("ZCL_ref_15"));
  assert.equal(extractVisibleInfo(tokenizeRTF(res.rtf)).visible, "[12\u201315]");
});

test("Vancouver parentheses citation (2, 4)", () => {
  const res = linkCitationRTF("(2, 4)");
  assert.equal(res.changed, true);
  assert.equal(res.linkedCount, 2);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.includes("ZCL_ref_2"));
  assert.ok(res.rtf.includes("ZCL_ref_4"));
  assert.equal(extractVisibleInfo(tokenizeRTF(res.rtf)).visible, "(2, 4)");
});

test("Author-date citation (Smith, 2020) is left untouched", () => {
  const res = linkCitationRTF("(Smith, 2020)");
  assert.equal(res.changed, false);
  assert.equal(res.skippedReason, "not_numeric");

  const resSq = linkCitationRTF("[Smith, 2020]");
  assert.equal(resSq.changed, false);
  assert.equal(resSq.skippedReason, "not_numeric");

  const resLoc = linkCitationRTF("{\\super [1, p. 5]}");
  assert.equal(resLoc.changed, false);
  assert.equal(resLoc.skippedReason, "not_numeric");
});

test("Separate bracketed IEEE citations [1], [3]-[5]", () => {
  const res = linkCitationRTF("[1], [3]\\uc0\\u8211{}[5]");
  assert.equal(res.changed, true);
  assert.equal(res.linkedCount, 3);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.includes("ZCL_ref_1"));
  assert.ok(res.rtf.includes("ZCL_ref_3"));
  assert.ok(res.rtf.includes("ZCL_ref_5"));
  assert.equal(extractVisibleInfo(tokenizeRTF(res.rtf)).visible, "[1], [3]\u2013[5]");
});

test("Delayed citation with \\uldash is skipped", () => {
  const res = linkCitationRTF("\\uldash{{\\super [1]}}");
  assert.equal(res.changed, false);
  assert.equal(res.skippedReason, "delayed");
});

test("Post-delayed \\ulclear prefix is handled cleanly", () => {
  const res = linkCitationRTF("\\ulclear{{\\super [1-3]}}");
  assert.equal(res.changed, true);
  assert.equal(res.linkedCount, 2);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.includes("\\ulclear"));
  assert.equal(extractVisibleInfo(tokenizeRTF(res.rtf)).visible, "[1-3]");
});

test("Prefix/suffix containing digits only links numbers inside brackets", () => {
  const res = linkCitationRTF("See ch. 2 {\\super [3,7]} p. 9");
  assert.equal(res.changed, true);
  assert.equal(res.linkedCount, 2);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.includes("ZCL_ref_3"));
  assert.ok(res.rtf.includes("ZCL_ref_7"));
  assert.equal(res.rtf.includes("ZCL_ref_2"), false);
  assert.equal(res.rtf.includes("ZCL_ref_9"), false);
});

test("Bare numeric superscript style when allowed (Nature/ACS)", () => {
  const off = linkCitationRTF("{\\super 1,3}", { allowBareNumeric: false });
  assert.equal(off.changed, false);

  const on = linkCitationRTF("{\\super 1,3}", { allowBareNumeric: true });
  assert.equal(on.changed, true);
  assert.equal(on.linkedCount, 2);
  assertBalancedBraces(on.rtf);
});

test("keepPlainStyle=false uses default Hyperlink style", () => {
  const res = linkCitationRTF("{\\super [1]}", { keepPlainStyle: false });
  assert.equal(res.changed, true);
  assert.ok(res.rtf.includes("{\\fldrslt 1}"));
  assert.equal(res.rtf.includes("\\ulnone"), false);
});

test("Bibliography entries with Chinese Unicode escapes and \\pard controls", () => {
  const bib =
    "\\pard\\ql\\li360\\fi-360 [1]\\tab \\uc0\\u24352{}\\u19977{}. Title One[J].\\\r\n" +
    "[2]\\tab Author B. Title {\\i Two}[J].\\\r\n";
  const res = linkBibliographyRTF(bib);
  assert.equal(res.changed, true);
  assert.equal(res.bookmarkedCount, 2);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.startsWith("{\\rtf \\pard\\ql\\li360\\fi-360 {\\*\\bkmkstart ZCL_ref_1}"));
  assert.ok(res.rtf.includes("{\\*\\bkmkend ZCL_ref_1}\\\r\n{\\*\\bkmkstart ZCL_ref_2}"));
  assert.ok(res.rtf.includes("{\\*\\bkmkend ZCL_ref_2}\\\r\n"));
});

test("Bibliography wrapped in outer {\\rtf ...} stays balanced", () => {
  const bib = "{\\rtf [1]\\tab Alpha.\\\r\n[2]\\tab Beta.\\\r\n}";
  const res = linkBibliographyRTF(bib);
  assert.equal(res.changed, true);
  assert.equal(res.bookmarkedCount, 2);
  assertBalancedBraces(res.rtf);
});

test("detectEntryNumber supports [N], (N), and N.", () => {
  assert.equal(detectEntryNumber("[12]\\tab Foo"), "12");
  assert.equal(detectEntryNumber("(3)\\tab Bar"), "3");
  assert.equal(detectEntryNumber("{\\b 7.}\\tab Baz"), "7");
  assert.equal(detectEntryNumber("Smith (2020). Title."), null);
});

test("detectCSLFormat reads real CUMT CSL if present", () => {
  const cumtPath = "C:\\Users\\haohao\\Zotero\\styles\\中国矿业大学.csl";
  if (fs.existsSync(cumtPath)) {
    const xml = fs.readFileSync(cumtPath, "utf8");
    assert.equal(detectCSLFormat(xml), "numeric");
  }
  assert.equal(
    detectCSLFormat('<style><info><category citation-format="author-date"/></info></style>'),
    "author-date"
  );
});

test("Already-linked citation/bibliography are skipped idempotently", () => {
  const cit1 = linkCitationRTF("{\\super [1]}");
  const cit2 = linkCitationRTF(cit1.rtf);
  assert.equal(cit2.changed, false);
  assert.equal(cit2.skippedReason, "already_has_field");

  const bib1 = linkBibliographyRTF("[1]\\tab Alpha.\\\r\n");
  const bib2 = linkBibliographyRTF(bib1.rtf);
  assert.equal(bib2.changed, false);
  assert.equal(bib2.skippedReason, "already_bookmarked");
});

test("safeItemBookmark produces valid Word bookmark names", () => {
  assert.equal(safeItemBookmark(12345), "ZCL_i_12345");
  const longBm = safeItemBookmark("http://zotero.org/users/0/items/VERY_LONG_ITEM_IDENTIFIER_XYZ");
  assert.ok(longBm.length <= 40);
  assert.match(longBm, /^[A-Za-z][A-Za-z0-9_]*$/);
  assert.notEqual(safeItemBookmark("张三-2024"), safeItemBookmark("李四-2024"));
});

test("Author-date unsorted multi-citation matches author + year cleanly", () => {
  const rtf = "(Smith, 2020; Zhang {\\i et al.}, 2021)";
  // Intentionally reversed order relative to rendered text!
  const items = [
    { id: 202, year: "2021", authors: ["zhang"] },
    { id: 101, year: "2020", authors: ["smith"] },
  ];
  const res = linkAuthorDateCitationRTF(rtf, items);
  assert.equal(res.changed, true);
  assert.equal(res.linkedCount, 2);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.indexOf('ZCL_i_101') < res.rtf.indexOf('ZCL_i_202'));
  assert.equal(extractVisibleInfo(tokenizeRTF(res.rtf)).visible, "(Smith, 2020; Zhang et al., 2021)");

  // zh-CN locale: no space before "等"
  const resZh = linkAuthorDateCitationRTF("(Smith, 2020; Zhang\\uc0\\u31561{}, 2021)", items);
  assert.equal(resZh.changed, true);
  assert.equal(resZh.linkedCount, 2);
  assertBalancedBraces(resZh.rtf);
  assert.ok(resZh.rtf.indexOf('ZCL_i_101') < resZh.rtf.indexOf('ZCL_i_202'));
});

test("Author-date Chinese Unicode author and same-author multiple years", () => {
  const rtfCn = "(\\uc0\\u24352{}\\u19977{}, 2024)";
  const resCn = linkAuthorDateCitationRTF(rtfCn, [{ id: 303, year: "2024", authors: ["张三"] }]);
  assert.equal(resCn.changed, true);
  assert.equal(resCn.linkedCount, 1);
  assertBalancedBraces(resCn.rtf);
  assert.ok(resCn.rtf.includes('HYPERLINK \\\\l "ZCL_i_303"'));
  assert.equal(extractVisibleInfo(tokenizeRTF(resCn.rtf)).visible, "(张三, 2024)");

  const rtfSame = "(Smith, 2020, 2021)";
  const resSame = linkAuthorDateCitationRTF(rtfSame, [
    { id: 401, year: "2020", authors: ["smith"] },
    { id: 402, year: "2021", authors: ["smith"] },
  ]);
  assert.equal(resSame.changed, true);
  assert.equal(resSame.linkedCount, 2);
  assertBalancedBraces(resSame.rtf);
  assert.ok(resSame.rtf.includes('ZCL_i_401'));
  assert.ok(resSame.rtf.includes('ZCL_i_402'));
});

test("Author-date bibliography bookmarks entries by entryIds", () => {
  const bib =
    "\\pard\\ql\\li360\\fi-360 Smith J (2020). Paper A.\\\r\n" +
    "Zhang L (2021). Paper {\\i B}.\\\r\n";
  const res = linkBibliographyRTF(bib, {
    mode: "author-date",
    entryIds: [[101], [202]],
  });
  assert.equal(res.changed, true);
  assert.equal(res.bookmarkedCount, 2);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.includes("{\\*\\bkmkstart ZCL_i_101}Smith J"));
  assert.ok(res.rtf.includes("{\\*\\bkmkend ZCL_i_101}\\\r\n{\\*\\bkmkstart ZCL_i_202}Zhang L"));
  // Idempotency
  const res2 = linkBibliographyRTF(res.rtf, { mode: "author-date", entryIds: [[101], [202]] });
  assert.equal(res2.changed, false);
  assert.equal(res2.skippedReason, "already_bookmarked");
});

test("Author-date skips mismatched item safely instead of linking wrong entry", () => {
  const res = linkAuthorDateCitationRTF("(Brown, 2019)", [
    { id: 501, year: "2020", authors: ["smith"] },
  ]);
  assert.equal(res.changed, false);
  assert.equal(res.skippedReason, "no_year_matches");
});

test("Author-date skips delayed \\uldash and keeps idempotency", () => {
  const delayed = linkAuthorDateCitationRTF("\\uldash{(Smith, 2020)}", [
    { id: 101, year: "2020", authors: ["smith"] },
  ]);
  assert.equal(delayed.changed, false);
  assert.equal(delayed.skippedReason, "delayed");

  const linked = linkAuthorDateCitationRTF("(Smith, 2020)", [
    { id: 101, year: "2020", authors: ["smith"] },
  ]);
  const again = linkAuthorDateCitationRTF(linked.rtf, [
    { id: 101, year: "2020", authors: ["smith"] },
  ]);
  assert.equal(again.changed, false);
  assert.equal(again.skippedReason, "already_has_field");
});
