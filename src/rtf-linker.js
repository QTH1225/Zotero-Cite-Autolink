/*
 * Pure-JS, zero-dependency RTF transformer for Zotero Cite AutoLink.
 * Works both inside Zotero (Services.scriptloader.loadSubScript) and Node.js tests.
 *
 * Strategy:
 *   - Inject {\*\bkmkstart ZCL_ref_<N>} ... {\*\bkmkend ZCL_ref_<N>} around each
 *     numbered bibliography entry.
 *   - Inject {\field{\*\fldinst HYPERLINK \\l "ZCL_ref_<N>"}{\fldrslt ...<N>}}
 *     around each citation number in numeric in-text citations.
 *   - Never add \deff0 or \ansi so the document's own fonts remain untouched.
 */
(function (root) {
  "use strict";

  const BOOKMARK_PREFIX = "ZCL_ref_";
  const ITEM_BOOKMARK_PREFIX = "ZCL_i_";

  function fnv1aHex(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).toUpperCase().padStart(8, "0");
  }

  /**
   * Build a valid Word/LibreOffice bookmark name (<= 40 chars, ASCII [A-Za-z0-9_], starts with letter).
   */
  function safeItemBookmark(id) {
    const raw = String(id);
    if (/^[A-Za-z0-9_]+$/.test(raw) && raw.length <= 32) {
      return ITEM_BOOKMARK_PREFIX + raw;
    }
    const clean = raw.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 20);
    return `${ITEM_BOOKMARK_PREFIX}${clean}_${fnv1aHex(raw)}`;
  }

  const RANGE_CHARS = new Set([
    "-",
    "\u2013", // en dash
    "\u2014", // em dash
    "\u2212", // Unicode minus
    "\u2011", // non-breaking hyphen
  ]);

  const DESTINATION_SKIP_WORDS = new Set([
    "fonttbl",
    "colortbl",
    "stylesheet",
    "info",
    "fldinst",
    "bkmkstart",
    "bkmkend",
    "header",
    "footer",
    "pict",
    "object",
  ]);

  /**
   * Tokenize an RTF string without losing a single byte of the original text.
   * Each token has { type, raw, word?, param?, char?, ucSkip? }.
   */
  function tokenizeRTF(rtf) {
    const tokens = [];
    const len = rtf.length;
    let i = 0;

    while (i < len) {
      const ch = rtf[i];

      if (ch === "{") {
        tokens.push({ type: "open", raw: "{" });
        i++;
      } else if (ch === "}") {
        tokens.push({ type: "close", raw: "}" });
        i++;
      } else if (ch === "\\") {
        if (i + 1 >= len) {
          tokens.push({ type: "sym", raw: "\\", sym: "" });
          i++;
          break;
        }
        const next = rtf[i + 1];
        if (next === "\\" || next === "{" || next === "}") {
          tokens.push({ type: "esc", raw: rtf.slice(i, i + 2), char: next });
          i += 2;
        } else if (/[a-zA-Z]/.test(next)) {
          let j = i + 1;
          while (j < len && /[a-zA-Z]/.test(rtf[j])) j++;
          const word = rtf.slice(i + 1, j);
          let k = j;
          if (k < len && rtf[k] === "-") k++;
          const paramStart = k;
          while (k < len && /[0-9]/.test(rtf[k])) k++;
          let param = null;
          if (k > paramStart) {
            param = parseInt(rtf.slice(j, k), 10);
          }
          // Single optional space is the RTF control-word delimiter.
          if (k < len && rtf[k] === " ") k++;
          tokens.push({ type: "word", raw: rtf.slice(i, k), word, param });
          i = k;
        } else if (next === "'") {
          // Hex-encoded ANSI char \'xx
          const end = Math.min(i + 4, len);
          tokens.push({ type: "hex", raw: rtf.slice(i, end) });
          i = end;
        } else {
          // Control symbol such as \*, \~, \-, \_, \r, \n
          tokens.push({ type: "sym", raw: rtf.slice(i, i + 2), sym: next });
          i += 2;
        }
      } else {
        // Consume plain text up to next RTF metacharacter
        let j = i + 1;
        while (j < len && rtf[j] !== "{" && rtf[j] !== "}" && rtf[j] !== "\\") {
          j++;
        }
        tokens.push({ type: "text", raw: rtf.slice(i, j) });
        i = j;
      }
    }

    return tokens;
  }

  /**
   * Build the decoded visible character sequence + handle \ucN fallback skipping.
   * Calls callback(char, tokenIndex, charIndexInToken) for visible chars only.
   */
  function extractVisibleInfo(tokens) {
    const ucStack = [1];
    let skipDepth = 0;
    const depthStack = []; // tracks whether opened group is a skipped destination
    let fieldDepth = 0;
    const fieldGroupStack = [];
    let pendingUcFallback = 0;
    let visible = "";
    let hasUldash = false;
    let hasField = false;

    const perToken = new Array(tokens.length);

    for (let ti = 0; ti < tokens.length; ti++) {
      const tok = tokens[ti];
      const meta = {
        skip: skipDepth > 0,
        inField: fieldDepth > 0,
        visibleChars: null,
      };

      if (tok.type === "open") {
        ucStack.push(ucStack[ucStack.length - 1]);
        const nextTok = tokens[ti + 1];
        let isSkip = false;
        let isField = false;
        if (nextTok) {
          if (nextTok.type === "sym" && nextTok.sym === "*") {
            const afterStar = tokens[ti + 2];
            if (afterStar && afterStar.type === "word" && afterStar.word === "fldinst") {
              isSkip = true;
            } else {
              isSkip = true;
            }
          } else if (nextTok.type === "word") {
            if (DESTINATION_SKIP_WORDS.has(nextTok.word)) {
              isSkip = true;
            } else if (nextTok.word === "field") {
              isField = true;
              hasField = true;
            }
          }
        }
        depthStack.push(isSkip);
        if (isSkip) skipDepth++;
        fieldGroupStack.push(isField);
        if (isField) fieldDepth++;
        meta.skip = skipDepth > 0;
        meta.inField = fieldDepth > 0;
      } else if (tok.type === "close") {
        const wasSkip = depthStack.pop() || false;
        if (wasSkip && skipDepth > 0) skipDepth--;
        const wasField = fieldGroupStack.pop() || false;
        if (wasField && fieldDepth > 0) fieldDepth--;
        if (ucStack.length > 1) ucStack.pop();
        meta.skip = skipDepth > 0;
        meta.inField = fieldDepth > 0;
      } else if (tok.type === "word") {
        if (tok.word === "uldash") hasUldash = true;
        if (tok.word === "uc" && tok.param !== null) {
          ucStack[ucStack.length - 1] = tok.param;
        } else if (tok.word === "u" && tok.param !== null && !meta.skip) {
          const cp = tok.param < 0 ? tok.param + 65536 : tok.param;
          const decoded = String.fromCharCode(cp);
          visible += decoded;
          pendingUcFallback = ucStack[ucStack.length - 1];
        } else if (!meta.skip) {
          if (tok.word === "endash") visible += "\u2013";
          else if (tok.word === "emdash") visible += "\u2014";
          else if (tok.word === "tab") visible += "\t";
          else if (tok.word === "lquote") visible += "\u2018";
          else if (tok.word === "rquote") visible += "\u2019";
          else if (tok.word === "ldblquote") visible += "\u201C";
          else if (tok.word === "rdblquote") visible += "\u201D";
        }
      } else if (tok.type === "esc") {
        if (!meta.skip) {
          visible += tok.char;
          meta.visibleChars = tok.char;
        }
      } else if (tok.type === "sym") {
        if (!meta.skip) {
          if (tok.sym === "-") visible += "-";
          else if (tok.sym === "~") visible += "\u00A0";
          else if (tok.sym === "_") visible += "\u2011";
        }
      } else if (tok.type === "hex") {
        if (!meta.skip) {
          if (pendingUcFallback > 0) {
            pendingUcFallback--;
            meta.skip = true;
          } else {
            visible += "?";
          }
        }
      } else if (tok.type === "text") {
        if (!meta.skip) {
          let txt = tok.raw;
          let leadSkipped = 0;
          if (pendingUcFallback > 0) {
            const toSkip = Math.min(pendingUcFallback, txt.length);
            pendingUcFallback -= toSkip;
            leadSkipped = toSkip;
            txt = txt.slice(toSkip);
          }
          // Ignore raw CR/LF inside RTF (they are not visible text in Word)
          const cleaned = txt.replace(/[\r\n]/g, "");
          if (cleaned.length > 0) {
            visible += cleaned;
          }
          meta.visibleStart = leadSkipped;
        }
      }

      perToken[ti] = meta;
    }

    return { visible, hasUldash, hasField, perToken };
  }

  function makeHyperlinkToBookmark(bookmark, displayText, keepPlainStyle) {
    const styled = keepPlainStyle ? `{\\cf0\\ulnone ${displayText}}` : displayText;
    return `{\\field{\\*\\fldinst HYPERLINK \\\\l "${bookmark}"}{\\fldrslt ${styled}}}`;
  }

  function makeHyperlinkRTF(numStr, keepPlainStyle) {
    return makeHyperlinkToBookmark(BOOKMARK_PREFIX + numStr, numStr, keepPlainStyle);
  }

  /**
   * Match an author-date year token to an unused citation item by author family + 4-digit year.
   */
  function matchItemForYear(yearStr, authorText, items, usedIndices, fallbackAuthors) {
    const year4 = yearStr.slice(0, 4);
    const normAuthor = (authorText || "").toLowerCase();
    const authorCandidates = [];

    // 1) Exact year + author surname match (or inherited author for "Smith, 2020, 2021")
    for (let i = 0; i < items.length; i++) {
      if (usedIndices.has(i)) continue;
      const item = items[i];
      if (!item || String(item.year || "") !== year4) continue;
      const famList = Array.isArray(item.authors) ? item.authors : [];
      const hitSelf = normAuthor && famList.some((a) => a && normAuthor.includes(String(a).toLowerCase()));
      const hitFallback =
        !hitSelf &&
        Array.isArray(fallbackAuthors) &&
        fallbackAuthors.length > 0 &&
        famList.some((a) => a && fallbackAuthors.includes(String(a).toLowerCase()));
      if (hitSelf || hitFallback) {
        authorCandidates.push(i);
      }
    }
    if (authorCandidates.length >= 1) {
      return authorCandidates[0];
    }

    // 2) Only if authorText is empty or no surname info exists, allow unique year match
    const yearOnly = [];
    for (let i = 0; i < items.length; i++) {
      if (usedIndices.has(i)) continue;
      const item = items[i];
      if (item && String(item.year || "") === year4) {
        yearOnly.push(i);
      }
    }
    if (yearOnly.length === 1) {
      const only = items[yearOnly[0]];
      const hasAuthors = Array.isArray(only.authors) && only.authors.length > 0;
      if (!normAuthor || !hasAuthors || normAuthor.includes("et al") || normAuthor.includes("\u7B49")) {
        return yearOnly[0];
      }
    }

    return -1;
  }

  /**
   * Transform an author-date citation RTF fragment (e.g. "(Smith, 2020; Zhang et al., 2021)")
   * by hyperlinking each matched year token to ZCL_i_<safeItemId>.
   *
   * @param {string} rtf
   * @param {Array<{id: string|number, year?: string, authors?: string[]}>} items
   * @param {object} [options]
   * @param {boolean} [options.keepPlainStyle=true]
   * @returns {{ rtf: string, changed: boolean, linkedCount: number, skippedReason?: string }}
   */
  function linkAuthorDateCitationRTF(rtf, items, options) {
    const opts = options || {};
    const keepPlainStyle = opts.keepPlainStyle !== false;

    if (!rtf || typeof rtf !== "string") {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "empty" };
    }
    if (!Array.isArray(items) || items.length === 0) {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "no_items" };
    }

    const tokens = tokenizeRTF(rtf);
    const info = extractVisibleInfo(tokens);

    if (info.hasUldash) {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "delayed" };
    }
    if (info.hasField) {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "already_has_field" };
    }

    // Parse parenthesized groups from visible text.
    const vis = info.visible;
    const parenRegex = /\(([^()]+)\)/g;
    const replacements = []; // { start, end, bookmark } in visible-text coordinates
    const usedIndices = new Set();
    let pMatch;

    while ((pMatch = parenRegex.exec(vis)) !== null) {
      const innerStart = pMatch.index + 1;
      const inner = pMatch[1];
      let segOffset = 0;
      const segments = inner.split(/([;\uFF1B])/);
      let lastMatchedAuthors = [];

      for (let si = 0; si < segments.length; si++) {
        const seg = segments[si];
        if (si % 2 === 1) {
          segOffset += seg.length;
          lastMatchedAuthors = [];
          continue;
        }

        const yearRegex = /(?:^|[^0-9])((?:18|19|20)[0-9]{2}[a-z]?)(?=$|[^0-9])/g;
        let yMatch;
        let firstYearPos = -1;
        const yearsInSeg = [];
        while ((yMatch = yearRegex.exec(seg)) !== null) {
          const yr = yMatch[1];
          const relStart = yMatch.index + yMatch[0].indexOf(yr);
          if (firstYearPos === -1) firstYearPos = relStart;
          yearsInSeg.push({ yr, start: innerStart + segOffset + relStart, end: innerStart + segOffset + relStart + yr.length });
        }

        const authorText = firstYearPos > 0 ? seg.slice(0, firstYearPos) : "";
        let segAuthors = [];
        for (const yObj of yearsInSeg) {
          const idx = matchItemForYear(yObj.yr, authorText, items, usedIndices, lastMatchedAuthors);
          if (idx >= 0) {
            usedIndices.add(idx);
            const item = items[idx];
            if (Array.isArray(item.authors) && item.authors.length > 0) {
              segAuthors = item.authors.map((a) => String(a).toLowerCase());
            }
            replacements.push({
              start: yObj.start,
              end: yObj.end,
              bookmark: safeItemBookmark(item.id),
            });
          }
        }
        if (segAuthors.length > 0) lastMatchedAuthors = segAuthors;
        segOffset += seg.length;
      }
    }

    if (replacements.length === 0) {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "no_year_matches" };
    }

    // Build replacements keyed by visible char ranges inside plain text tokens.
    let visPos = 0;
    let repIdx = 0;
    let linkedCount = 0;
    const out = [];

    for (let ti = 0; ti < tokens.length; ti++) {
      const tok = tokens[ti];
      const meta = info.perToken[ti];

      if (meta.skip || meta.inField) {
        out.push(tok.raw);
        continue;
      }

      if (tok.type === "word") {
        if (tok.word === "u" && tok.param !== null) visPos += 1;
        else if (
          tok.word === "endash" ||
          tok.word === "emdash" ||
          tok.word === "tab" ||
          tok.word === "lquote" ||
          tok.word === "rquote" ||
          tok.word === "ldblquote" ||
          tok.word === "rdblquote"
        ) {
          visPos += 1;
        }
        out.push(tok.raw);
        continue;
      }

      if (tok.type === "esc") {
        visPos += 1;
        out.push(tok.raw);
        continue;
      }

      if (tok.type === "sym") {
        if (tok.sym === "-" || tok.sym === "~" || tok.sym === "_") visPos += 1;
        out.push(tok.raw);
        continue;
      }

      if (tok.type === "hex") {
        visPos += 1;
        out.push(tok.raw);
        continue;
      }

      if (tok.type !== "text") {
        out.push(tok.raw);
        continue;
      }

      const raw = tok.raw;
      const lead = meta.visibleStart || 0;
      if (lead > 0) out.push(raw.slice(0, lead));

      let buf = "";
      let s = lead;
      while (s < raw.length) {
        const ch = raw[s];
        if (ch === "\r" || ch === "\n") {
          buf += ch;
          s++;
          continue;
        }

        while (repIdx < replacements.length && replacements[repIdx].end <= visPos) {
          repIdx++;
        }
        const curRep = repIdx < replacements.length ? replacements[repIdx] : null;
        if (curRep && visPos === curRep.start) {
          const spanLen = curRep.end - curRep.start;
          const rawSpan = raw.slice(s, s + spanLen);
          // Only wrap when the entire year token is contiguous inside this text token.
          if (rawSpan.length === spanLen && !/[\r\n]/.test(rawSpan)) {
            out.push(buf);
            buf = "";
            out.push(makeHyperlinkToBookmark(curRep.bookmark, rawSpan, keepPlainStyle));
            linkedCount++;
            visPos += spanLen;
            s += spanLen;
            repIdx++;
            continue;
          }
        }

        buf += ch;
        visPos++;
        s++;
      }
      if (buf.length > 0) out.push(buf);
    }

    if (linkedCount === 0) {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "no_contiguous_years" };
    }

    let result = out.join("");
    if (result.slice(0, 5) !== "{\\rtf") {
      result = "{\\rtf " + result + "}";
    }
    return { rtf: result, changed: true, linkedCount };
  }

  function isLikelyBareNumeric(visible) {
    const trimmed = visible.trim();
    if (!trimmed) return false;
    if (!/[0-9]/.test(trimmed)) return false;
    return /^[0-9,\s;\-\u2013\u2014\u2212\u2011\uFF0C]+$/.test(trimmed);
  }

  /**
   * Transform a Zotero in-text citation RTF fragment into clickable internal hyperlinks.
   *
   * @param {string} rtf - Input RTF fragment from Zotero citation formatting.
   * @param {object} [options]
   * @param {boolean} [options.keepPlainStyle=true] - Keep body color & remove underline.
   * @param {boolean} [options.allowBareNumeric=false] - Allow unbracketed numeric styles (ACS/AMA/Nature).
   * @returns {{ rtf: string, changed: boolean, linkedCount: number, skippedReason?: string }}
   */
  function linkCitationRTF(rtf, options) {
    const opts = options || {};
    const keepPlainStyle = opts.keepPlainStyle !== false;
    const allowBareNumeric = Boolean(opts.allowBareNumeric);

    if (!rtf || typeof rtf !== "string") {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "empty" };
    }

    const tokens = tokenizeRTF(rtf);
    const info = extractVisibleInfo(tokens);

    if (info.hasUldash) {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "delayed" };
    }
    if (info.hasField) {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "already_has_field" };
    }

    const hasSquare = info.visible.includes("[") && info.visible.includes("]");
    const hasParen = info.visible.includes("(") && info.visible.includes(")");

    let openBracket = "";
    let closeBracket = "";
    let bracketMatches = null;
    if (hasSquare) {
      openBracket = "[";
      closeBracket = "]";
      bracketMatches = info.visible.match(/\[([^\[\]]+)\]/g);
    } else if (hasParen) {
      openBracket = "(";
      closeBracket = ")";
      bracketMatches = info.visible.match(/\(([^()]+)\)/g);
    } else if (allowBareNumeric && isLikelyBareNumeric(info.visible)) {
      openBracket = "";
      closeBracket = "";
    } else {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "not_numeric" };
    }

    if (openBracket && (!bracketMatches || !bracketMatches.every((m) => isLikelyBareNumeric(m.slice(1, -1))))) {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "not_numeric" };
    }

    let inBracket = openBracket === "";
    let linkedCount = 0;
    const out = [];

    for (let ti = 0; ti < tokens.length; ti++) {
      const tok = tokens[ti];
      const meta = info.perToken[ti];

      if (meta.skip || meta.inField || tok.type !== "text") {
        out.push(tok.raw);
        continue;
      }

      const raw = tok.raw;
      const lead = meta.visibleStart || 0;
      if (lead > 0) {
        out.push(raw.slice(0, lead));
      }

      let s = lead;
      let buf = "";
      let digits = "";

      const flushDigits = () => {
        if (digits.length > 0) {
          out.push(buf);
          buf = "";
          out.push(makeHyperlinkRTF(digits, keepPlainStyle));
          linkedCount++;
          digits = "";
        }
      };

      while (s < raw.length) {
        const ch = raw[s];
        if (openBracket && ch === openBracket) {
          flushDigits();
          inBracket = true;
          buf += ch;
        } else if (closeBracket && ch === closeBracket && inBracket) {
          flushDigits();
          inBracket = false;
          buf += ch;
        } else if (inBracket && ch >= "0" && ch <= "9") {
          digits += ch;
        } else {
          // Wait: allow range dashes/commas/spaces to end the current digit run naturally.
          if (digits.length > 0 && (ch === "\r" || ch === "\n")) {
            // Do not split digits across line breaks in raw RTF source.
          } else {
            flushDigits();
            buf += ch;
          }
        }
        s++;
      }

      flushDigits();
      if (buf.length > 0) out.push(buf);
    }

    if (linkedCount === 0) {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "no_numbers" };
    }

    let result = out.join("");
    // Keep Zotero's own {\rtf wrapper convention without adding \ansi\deff0.
    if (result.slice(0, 5) !== "{\\rtf") {
      result = "{\\rtf " + result + "}";
    }

    return { rtf: result, changed: true, linkedCount };
  }

  /**
   * Detect the leading bibliography entry number from an RTF entry fragment.
   * Supports: [1], (1), 1., 1\tab, 1 <text>, including wrapped RTF groups like {\b [1]}.
   */
  function detectEntryNumber(entryRtf) {
    const tokens = tokenizeRTF(entryRtf);
    const info = extractVisibleInfo(tokens);
    const text = info.visible.replace(/^[\s\u00A0\t]+/, "");

    let m = text.match(/^\[([0-9]+)\]/);
    if (m) return m[1];

    m = text.match(/^\(([0-9]+)\)/);
    if (m) return m[1];

    m = text.match(/^([0-9]+)(?:\.|\t|\s|\u00A0)/);
    if (m) return m[1];

    return null;
  }

  /**
   * Split leading paragraph-level RTF control words (e.g. \pard\ql\li360\fi-360 )
   * from entry content so {\*\bkmkstart} lands strictly inside the paragraph text.
   */
  function splitLeadingParaControls(entryRtf) {
    const tokens = tokenizeRTF(entryRtf);
    let idx = 0;
    while (idx < tokens.length) {
      const tok = tokens[idx];
      if (
        tok.type === "word" &&
        /^(pard|plain|ql|qr|qj|qc|li|ri|fi|sa|sb|sl|slmult|tx|widctlpar|ltrpar|rtlpar|itap|outlinelevel|s|ls|ilvl|nowidctlpar|hyphpar|keep|keepn|widowctrl|uc|f|fs|lang|langfe|langnp|kerning|charrsid|pararsid|sectrsid|tab)$/.test(
          tok.word
        )
      ) {
        idx++;
        continue;
      }
      if (tok.type === "text" && /^[\r\n]+$/.test(tok.raw)) {
        idx++;
        continue;
      }
      break;
    }

    let prefixLen = 0;
    for (let i = 0; i < idx; i++) prefixLen += tokens[i].raw.length;
    return {
      prefix: entryRtf.slice(0, prefixLen),
      body: entryRtf.slice(prefixLen),
    };
  }

  /**
   * Wrap each entry inside a Zotero bibliography RTF payload with bookmark tags.
   *
   * - Numeric mode (default): {\*\bkmkstart ZCL_ref_<N>} ... {\*\bkmkend ZCL_ref_<N>}
   * - Author-date mode (options.mode === "author-date" && options.entryIds):
   *   {\*\bkmkstart ZCL_i_<safeId>} ... {\*\bkmkend ZCL_i_<safeId>}
   *
   * Handles optional outer {\rtf ...} wrapper, trailing \\\r\n delimiters,
   * and bibend closing braces safely.
   *
   * @param {string} rtf - Full bibliography RTF string sent to bibliographyField.setText().
   * @param {object} [options]
   * @param {string} [options.mode="numeric"] - "numeric" or "author-date".
   * @param {Array<Array<string|number>>} [options.entryIds] - citeproc bib[0].entry_ids.
   * @returns {{ rtf: string, changed: boolean, bookmarkedCount: number, skippedReason?: string }}
   */
  function linkBibliographyRTF(rtf, options) {
    const opts = options || {};
    const mode = opts.mode === "author-date" ? "author-date" : "numeric";
    const entryIds = Array.isArray(opts.entryIds) ? opts.entryIds : null;

    if (!rtf || typeof rtf !== "string") {
      return { rtf, changed: false, bookmarkedCount: 0, skippedReason: "empty" };
    }
    if (
      rtf.includes("\\bkmkstart " + BOOKMARK_PREFIX) ||
      rtf.includes("\\bkmkstart " + ITEM_BOOKMARK_PREFIX)
    ) {
      return { rtf, changed: false, bookmarkedCount: 0, skippedReason: "already_bookmarked" };
    }

    let openWrapper = "";
    let closeWrapper = "";
    let inner = rtf;

    // Peel outer {\rtf ...} wrapper if present and balanced across the whole string.
    if (inner.slice(0, 5) === "{\\rtf") {
      const m = inner.match(/^(\{\\rtf[0-9]*(?:\s+|\\ansi|\\deff[0-9]+)*)/);
      if (m && inner.endsWith("}")) {
        // Verify brace balance: final '}' must match the initial '{'.
        const tokens = tokenizeRTF(inner);
        let depth = 0;
        let matchesEnd = true;
        for (let i = 0; i < tokens.length; i++) {
          if (tokens[i].type === "open") depth++;
          else if (tokens[i].type === "close") depth--;
          if (depth === 0 && i < tokens.length - 1) {
            matchesEnd = false;
            break;
          }
        }
        if (matchesEnd && depth === 0) {
          openWrapper = inner.slice(0, m[0].length);
          closeWrapper = "}";
          inner = inner.slice(m[0].length, -1);
        }
      }
    }

    // Zotero joins citeproc bibliography entries with "\\\r\n" (or "\\\n").
    const parts = inner.split(/(\\\r?\n)/);
    let bookmarkedCount = 0;
    let entryIndex = -1;
    const seen = new Set();
    const out = [];

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      // Separator tokens stay strictly outside bookmarks.
      if (i % 2 === 1) {
        out.push(part);
        continue;
      }

      if (!part || !part.trim()) {
        out.push(part);
        continue;
      }

      entryIndex++;

      // Preserve any trailing \par token outside \bkmkend so Word keeps single-entry ranges.
      let trailing = "";
      let core = part;
      const trailMatch = core.match(/(\s*\\par\b\s*)$/);
      if (trailMatch) {
        trailing = trailMatch[1];
        core = core.slice(0, -trailing.length);
      }

      let bm = null;
      if (mode === "author-date") {
        const ids = entryIds && entryIds[entryIndex];
        if (Array.isArray(ids) && ids.length === 1 && ids[0] !== null && typeof ids[0] !== "undefined") {
          bm = safeItemBookmark(ids[0]);
        }
      } else {
        const num = detectEntryNumber(core);
        if (num) bm = BOOKMARK_PREFIX + num;
      }

      if (!bm || seen.has(bm)) {
        out.push(part);
        continue;
      }

      const { prefix, body } = splitLeadingParaControls(core);
      if (!body.trim()) {
        out.push(part);
        continue;
      }

      // Only wrap balanced body segments so we never break RTF group nesting.
      const bodyTokens = tokenizeRTF(body);
      let balance = 0;
      let balanced = true;
      for (let t = 0; t < bodyTokens.length; t++) {
        if (bodyTokens[t].type === "open") balance++;
        else if (bodyTokens[t].type === "close") balance--;
        if (balance < 0) {
          balanced = false;
          break;
        }
      }
      if (!balanced || balance !== 0) {
        out.push(part);
        continue;
      }

      seen.add(bm);
      out.push(`${prefix}{\\*\\bkmkstart ${bm}}${body}{\\*\\bkmkend ${bm}}${trailing}`);
      bookmarkedCount++;
    }

    if (bookmarkedCount === 0) {
      return {
        rtf,
        changed: false,
        bookmarkedCount: 0,
        skippedReason: mode === "author-date" ? "no_item_bookmarks" : "no_numbered_entries",
      };
    }

    let result = openWrapper + out.join("") + closeWrapper;
    if (result.slice(0, 5) !== "{\\rtf") {
      result = "{\\rtf " + result + "}";
    }
    return { rtf: result, changed: true, bookmarkedCount };
  }

  /**
   * Determine citation-format ("numeric", "author-date", etc.) from a CSL XML string.
   */
  function detectCSLFormat(cslXml) {
    if (!cslXml || typeof cslXml !== "string") return null;
    const m = cslXml.match(/<category[^>]+citation-format\s*=\s*["']([^"']+)["']/i);
    return m ? m[1].toLowerCase() : null;
  }

  const api = {
    BOOKMARK_PREFIX,
    ITEM_BOOKMARK_PREFIX,
    safeItemBookmark,
    tokenizeRTF,
    extractVisibleInfo,
    linkCitationRTF,
    linkAuthorDateCitationRTF,
    linkBibliographyRTF,
    detectEntryNumber,
    detectCSLFormat,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ZoteroCiteAutoLinkRTF = api;
  }
})(this);
