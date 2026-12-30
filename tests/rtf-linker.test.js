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
  safeCitationBookmark,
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
  assert.ok(res.rtf.includes('HYPERLINK \\\\l "ZCL_ref_1" \\\\o "[1]"'));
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
  assert.ok(res.rtf.includes('HYPERLINK \\\\l "ZCL_ref_1" \\\\o "[1]"'));
  assert.ok(res.rtf.includes('HYPERLINK \\\\l "ZCL_ref_3" \\\\o "[3]"'));
  assert.ok(res.rtf.includes("{\\cf0\\ulnone 3-}"));
  assert.ok(res.rtf.includes('HYPERLINK \\\\l "ZCL_ref_5" \\\\o "[5]"'));
  assert.equal(extractVisibleInfo(tokenizeRTF(res.rtf)).visible, "[1,3-5]");
});

test("Range citation [3-7] wraps dash inside ZCL_ref_3 link and hides path via \\o", () => {
  const res = linkCitationRTF("{\\super [3-7]}");
  assert.equal(res.changed, true);
  assert.equal(res.linkedCount, 2);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.includes('HYPERLINK \\\\l "ZCL_ref_3" \\\\o "[3]"'));
  assert.ok(res.rtf.includes("{\\cf0\\ulnone 3-}"));
  assert.ok(res.rtf.includes('HYPERLINK \\\\l "ZCL_ref_7" \\\\o "[7]"'));
  assert.ok(res.rtf.includes("{\\cf0\\ulnone 7}"));
  assert.equal(extractVisibleInfo(tokenizeRTF(res.rtf)).visible, "[3-7]");
});

test("Range citation handles spaced dashes, \\endash, and fullwidth dashes", () => {
  const spaced = linkCitationRTF("{\\super [3 - 7]}");
  assert.equal(spaced.changed, true);
  assert.equal(spaced.linkedCount, 2);
  assertBalancedBraces(spaced.rtf);
  assert.ok(spaced.rtf.includes("{\\cf0\\ulnone 3 - }"));
  assert.equal(extractVisibleInfo(tokenizeRTF(spaced.rtf)).visible, "[3 - 7]");

  const endash = linkCitationRTF("{\\super [3\\endash 7]}");
  assert.equal(endash.changed, true);
  assert.equal(endash.linkedCount, 2);
  assertBalancedBraces(endash.rtf);
  assert.ok(endash.rtf.includes("{\\cf0\\ulnone 3\\endash }"));
  assert.equal(extractVisibleInfo(tokenizeRTF(endash.rtf)).visible, "[3\u20137]");

  const fw = linkCitationRTF("{\\super [3\\uc0\\u65293{}7]}");
  assert.equal(fw.changed, true);
  assert.equal(fw.linkedCount, 2);
  assertBalancedBraces(fw.rtf);
  assert.ok(fw.rtf.includes("{\\cf0\\ulnone 3\\uc0\\u65293{}}"));
  assert.equal(extractVisibleInfo(tokenizeRTF(fw.rtf)).visible, "[3\uFF0D7]");

  const tilde = linkCitationRTF("{\\super [3\\uc0\\u65374{}7]}");
  assert.equal(tilde.changed, true);
  assert.equal(tilde.linkedCount, 2);
  assertBalancedBraces(tilde.rtf);
  assert.equal(extractVisibleInfo(tokenizeRTF(tilde.rtf)).visible, "[3\uFF5E7]");
});

test("Range citation falls back to digits only when dash is in a nested RTF group", () => {
  const nested = linkCitationRTF("{\\super [3{\\b -}7]}");
  assert.equal(nested.changed, true);
  assert.equal(nested.linkedCount, 2);
  assertBalancedBraces(nested.rtf);
  assert.ok(nested.rtf.includes("{\\cf0\\ulnone 3}"));
  assert.ok(nested.rtf.includes("{\\cf0\\ulnone 7}"));
  assert.equal(extractVisibleInfo(tokenizeRTF(nested.rtf)).visible, "[3-7]");
});

test("Range citation handles \\uc1 fallback char after unicode dash cleanly", () => {
  const uc1 = linkCitationRTF("[3\\uc1\\u8211?7]");
  assert.equal(uc1.changed, true);
  assert.equal(uc1.linkedCount, 2);
  assertBalancedBraces(uc1.rtf);
  assert.ok(uc1.rtf.includes("{\\cf0\\ulnone 3\\uc1\\u8211?}"));
  assert.ok(uc1.rtf.includes("{\\cf0\\ulnone 7}"));
  assert.equal(extractVisibleInfo(tokenizeRTF(uc1.rtf)).visible, "[3\u20137]");
});

test("IEEE en-dash and uc0 unicode dash [12\\uc0\\u8211{}15]", () => {
  const res = linkCitationRTF("[12\\uc0\\u8211{}15]");
  assert.equal(res.changed, true);
  assert.equal(res.linkedCount, 2);
  assertBalancedBraces(res.rtf);
  assert.ok(res.rtf.includes("ZCL_ref_12"));
  assert.ok(res.rtf.includes("{\\cf0\\ulnone 12\\uc0\\u8211{}}"));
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
  assert.ok(res.rtf.includes('\\\\o "Smith, 2020"'));
  assert.ok(res.rtf.includes('\\\\o "Zhang et al., 2021"'));
  assert.equal(extractVisibleInfo(tokenizeRTF(res.rtf)).visible, "(Smith, 2020; Zhang et al., 2021)");

  // zh-CN locale: no space before "等"
  const resZh = linkAuthorDateCitationRTF("(Smith, 2020; Zhang\\uc0\\u31561{}, 2021)", items);
  assert.equal(resZh.changed, true);
  assert.equal(resZh.linkedCount, 2);
  assertBalancedBraces(resZh.rtf);
  assert.ok(resZh.rtf.indexOf('ZCL_i_101') < resZh.rtf.indexOf('ZCL_i_202'));
  assert.ok(resZh.rtf.includes('\\\\o "Zhang\\uc1\\u31561?, 2021"'));
});

test("Author-date Chinese Unicode author and same-author multiple years", () => {
  const rtfCn = "(\\uc0\\u24352{}\\u19977{}, 2024)";
  const resCn = linkAuthorDateCitationRTF(rtfCn, [{ id: 303, year: "2024", authors: ["张三"] }]);
  assert.equal(resCn.changed, true);
  assert.equal(resCn.linkedCount, 1);
  assertBalancedBraces(resCn.rtf);
  assert.ok(resCn.rtf.includes('HYPERLINK \\\\l "ZCL_i_303" \\\\o "\\uc1\\u24352?\\uc1\\u19977?, 2024"'));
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

test("safeCitationBookmark produces valid Word bookmark names", () => {
  assert.equal(safeCitationBookmark("3NyvV64u"), "ZCL_c_3NyvV64u");
  const longBm = safeCitationBookmark("VERY_LONG_CITATION_IDENTIFIER_WITH_EXTRA_CHARS_12345");
  assert.ok(longBm.length <= 40);
  assert.match(longBm, /^[A-Za-z][A-Za-z0-9_]*$/);
  assert.notEqual(safeCitationBookmark("中文-A"), safeCitationBookmark("中文-B"));
});

test("Bi-directional numeric citation bookmark and bibliography back-links", () => {
  const citBm = safeCitationBookmark("9cyUqryA");
  const cit = linkCitationRTF("{\\super [3-7]}", { citationBookmark: citBm });
  assert.equal(cit.changed, true);
  assertBalancedBraces(cit.rtf);
  assert.ok(cit.rtf.includes(`{\\*\\bkmkstart ${citBm}}`));
  assert.ok(cit.rtf.includes(`{\\*\\bkmkend ${citBm}}`));
  assert.equal(extractVisibleInfo(tokenizeRTF(cit.rtf)).visible, "[3-7]");

  // Keep \ulclear outside the bookmark start
  const delayedCleared = linkCitationRTF("\\ulclear{{\\super [1-3]}}", { citationBookmark: "ZCL_c_CLR1" });
  assertBalancedBraces(delayedCleared.rtf);
  assert.ok(delayedCleared.rtf.indexOf("\\ulclear") < delayedCleared.rtf.indexOf("\\bkmkstart ZCL_c_CLR1"));

  const bib =
    "\\pard\\ql\\li360\\fi-360 [3]\\tab Paper Three.\\\r\n" +
    "[4]\\tab Paper Four.\\\r\n" +
    "{\\b [5]}\\tab Paper Five.\\\r\n";
  const bibRes = linkBibliographyRTF(bib, {
    mode: "numeric",
    entryIds: [[30], [40], [50]],
    backBookmarks: { "30": citBm, "40": citBm, "50": citBm },
  });
  assert.equal(bibRes.changed, true);
  assert.equal(bibRes.bookmarkedCount, 3);
  assert.equal(bibRes.backLinkedCount, 3);
  assertBalancedBraces(bibRes.rtf);
  assert.ok(bibRes.rtf.includes(`{\\*\\bkmkstart ZCL_ref_3}{\\field{\\*\\fldinst HYPERLINK \\\\l "${citBm}" \\\\o "Back to [3]"}{\\fldrslt {\\cf0\\ulnone [3]}}}`));
  assert.ok(bibRes.rtf.includes(`{\\*\\bkmkstart ZCL_ref_4}{\\field{\\*\\fldinst HYPERLINK \\\\l "${citBm}" \\\\o "Back to [4]"}{\\fldrslt {\\cf0\\ulnone [4]}}}`));
  assert.ok(bibRes.rtf.includes(`\\\\o "Back to [5]"}{\\fldrslt {\\cf0\\ulnone [5]}}`));
  assert.equal(
    extractVisibleInfo(tokenizeRTF(bibRes.rtf)).visible,
    "[3]\tPaper Three.[4]\tPaper Four.[5]\tPaper Five."
  );

  // backLinks=false omits back-links while keeping entry bookmarks
  const noBack = linkBibliographyRTF(bib, {
    mode: "numeric",
    entryIds: [[30], [40], [50]],
    backBookmarks: { "30": citBm },
    backLinks: false,
  });
  assert.equal(noBack.changed, true);
  assert.equal(noBack.backLinkedCount, 0);
  assert.equal(noBack.rtf.includes("HYPERLINK"), false);
});

test("Bi-directional author-date citation bookmark and bibliography year back-link", () => {
  const citBm = safeCitationBookmark("AD123456");
  const cit = linkAuthorDateCitationRTF(
    "(Smith, 2020)",
    [{ id: 101, year: "2020", authors: ["smith"] }],
    { citationBookmark: citBm }
  );
  assert.equal(cit.changed, true);
  assertBalancedBraces(cit.rtf);
  assert.ok(cit.rtf.includes(`{\\*\\bkmkstart ${citBm}}`));
  assert.ok(cit.rtf.includes(`{\\*\\bkmkend ${citBm}}`));

  const bib = "\\pard\\ql\\li360\\fi-360 Smith J (2020). Paper A.\\\r\n";
  const bibRes = linkBibliographyRTF(bib, {
    mode: "author-date",
    entryIds: [[101]],
    backBookmarks: { "101": citBm },
  });
  assert.equal(bibRes.changed, true);
  assert.equal(bibRes.bookmarkedCount, 1);
  assert.equal(bibRes.backLinkedCount, 1);
  assertBalancedBraces(bibRes.rtf);
  assert.ok(bibRes.rtf.includes(`HYPERLINK \\\\l "${citBm}" \\\\o "Back to citation"`));
  assert.ok(bibRes.rtf.includes("{\\cf0\\ulnone 2020}"));
  assert.equal(extractVisibleInfo(tokenizeRTF(bibRes.rtf)).visible, "Smith J (2020). Paper A.");
});
