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
  const CIT_BOOKMARK_PREFIX = "ZCL_c_";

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
  function safePrefixedBookmark(prefix, id) {
    const raw = String(id);
    const maxPlain = 40 - prefix.length;
    if (/^[A-Za-z0-9_]+$/.test(raw) && raw.length <= maxPlain) {
      return prefix + raw;
    }
    const cleanMax = Math.max(1, maxPlain - 9);
    const clean = raw.replace(/[^A-Za-z0-9_]/g, "_").slice(0, cleanMax);
    return `${prefix}${clean}_${fnv1aHex(raw)}`;
  }

  function safeItemBookmark(id) {
    return safePrefixedBookmark(ITEM_BOOKMARK_PREFIX, id);
  }

  function safeCitationBookmark(citationId) {
    return safePrefixedBookmark(CIT_BOOKMARK_PREFIX, citationId);
  }

  const RANGE_CHARS = new Set([
    "-",
    "\u2013", // en dash
    "\u2014", // em dash
    "\u2212", // Unicode minus
    "\u2011", // non-breaking hyphen
    "\uFF0D", // fullwidth hyphen-minus
    "~",
    "\uFF5E", // fullwidth tilde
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

  /**
   * Escape ScreenTip text for use inside an RTF HYPERLINK \o "..." field switch.
   * Always returns a non-empty string (at least " ") because Word 16 ignores \o ""
   * and falls back to displaying the full file:///...#<bookmark> path.
   */
  function rtfEscapeFieldText(str) {
    const cleaned = String(str || "")
      .replace(/[\r\n\t]+/g, " ")
      .replace(/"/g, "'")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
    if (!cleaned) return " ";
    let out = "";
    for (let i = 0; i < cleaned.length; i++) {
      const code = cleaned.charCodeAt(i);
      if (code === 0x5c || code === 0x7b || code === 0x7d) {
        out += "\\" + cleaned[i];
      } else if (code >= 0x20 && code <= 0x7e) {
        out += cleaned[i];
      } else {
        const signed = code > 32767 ? code - 65536 : code;
        out += `\\uc1\\u${signed}?`;
      }
    }
    return out;
  }

  function makeHyperlinkToBookmark(bookmark, displayText, keepPlainStyle, screenTip) {
    const styled = keepPlainStyle ? `{\\cf0\\ulnone ${displayText}}` : displayText;
    const tip = rtfEscapeFieldText(screenTip);
    return `{\\field{\\*\\fldinst HYPERLINK \\\\l "${bookmark}" \\\\o "${tip}"}{\\fldrslt ${styled}}}`;
  }

  function makeHyperlinkRTF(numStr, keepPlainStyle, displayText, screenTip) {
    return makeHyperlinkToBookmark(
      BOOKMARK_PREFIX + numStr,
      typeof displayText === "string" ? displayText : numStr,
      keepPlainStyle,
      typeof screenTip === "string" ? screenTip : `[${numStr}]`
    );
  }

  /**
   * Check whether a raw RTF slice has balanced curly braces.
   */
  function isBalancedRTFSlice(slice) {
    const tokens = tokenizeRTF(slice);
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type === "open") depth++;
      else if (tokens[i].type === "close") depth--;
      if (depth < 0) return false;
    }
    return depth === 0;
  }

  /**
   * Map every visible character index in info.visible to its raw RTF offset span,
   * brace depth, and field state. Mirrors extractVisibleInfo() character-for-character.
   */
  function buildVisibleSpans(tokens, info) {
    const ucStack = [1];
    let depth = 0;
    let pendingUcFallback = 0;
    let rawPos = 0;
    const spans = [];

    for (let ti = 0; ti < tokens.length; ti++) {
      const tok = tokens[ti];
      const meta = info.perToken[ti];
      const tokStart = rawPos;
      rawPos += tok.raw.length;
      const tokEnd = rawPos;

      if (tok.type === "open") {
        depth++;
        ucStack.push(ucStack[ucStack.length - 1]);
      } else if (tok.type === "close") {
        if (depth > 0) depth--;
        if (ucStack.length > 1) ucStack.pop();
      } else if (tok.type === "word") {
        if (tok.word === "uc" && tok.param !== null) {
          ucStack[ucStack.length - 1] = tok.param;
        } else if (tok.word === "u" && tok.param !== null && !meta.skip) {
          spans.push({ start: tokStart, end: tokEnd, depth, inField: meta.inField, isUnicode: true });
          pendingUcFallback = ucStack[ucStack.length - 1];
        } else if (!meta.skip) {
          if (
            tok.word === "endash" ||
            tok.word === "emdash" ||
            tok.word === "tab" ||
            tok.word === "lquote" ||
            tok.word === "rquote" ||
            tok.word === "ldblquote" ||
            tok.word === "rdblquote"
          ) {
            spans.push({ start: tokStart, end: tokEnd, depth, inField: meta.inField, isUnicode: false });
          }
        }
      } else if (tok.type === "esc") {
        if (!meta.skip) {
          spans.push({ start: tokStart, end: tokEnd, depth, inField: meta.inField, isUnicode: false });
        }
      } else if (tok.type === "sym") {
        if (!meta.skip && (tok.sym === "-" || tok.sym === "~" || tok.sym === "_")) {
          spans.push({ start: tokStart, end: tokEnd, depth, inField: meta.inField, isUnicode: false });
        }
      } else if (tok.type === "hex") {
        if (pendingUcFallback > 0) {
          pendingUcFallback--;
          if (meta.skip && spans.length > 0 && spans[spans.length - 1].depth === depth) {
            spans[spans.length - 1].end = tokEnd;
          }
        } else if (!meta.skip) {
          spans.push({ start: tokStart, end: tokEnd, depth, inField: meta.inField, isUnicode: false });
        }
      } else if (tok.type === "text") {
        if (!meta.skip) {
          const lead = meta.visibleStart || 0;
          if (lead > 0) {
            pendingUcFallback = Math.max(0, pendingUcFallback - lead);
            if (spans.length > 0 && spans[spans.length - 1].depth === depth) {
              spans[spans.length - 1].end = tokStart + lead;
            }
          }
          const raw = tok.raw;
          for (let s = lead; s < raw.length; s++) {
            const ch = raw[s];
            if (ch === "\r" || ch === "\n") continue;
            spans.push({ start: tokStart + s, end: tokStart + s + 1, depth, inField: meta.inField, isUnicode: false });
          }
        }
      }
    }

    return spans;
  }

  /**
   * Resolve a visible-text range [startVis, endVis) to a brace-balanced raw RTF slice
   * strictly at a single brace depth outside existing fields. Returns null if unsafe.
   */
  function resolveSafeRawSpan(rtf, spans, startVis, endVis) {
    if (startVis < 0 || endVis <= startVis || endVis > spans.length) return null;
    const baseDepth = spans[startVis].depth;
    for (let k = startVis; k < endVis; k++) {
      if (spans[k].inField || spans[k].depth !== baseDepth) return null;
    }
    const rawStart = spans[startVis].start;
    let rawEnd = spans[endVis - 1].end;
    // Keep Zotero's empty "{}" terminator attached to a trailing \uNNNN escape.
    if (spans[endVis - 1].isUnicode && rtf.slice(rawEnd, rawEnd + 2) === "{}") {
      rawEnd += 2;
    }
    if (!isBalancedRTFSlice(rtf.slice(rawStart, rawEnd))) return null;
    return { rawStart, rawEnd };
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
        const cleanAuthor = authorText.replace(/[\s,，;；:：]+$/g, "").trim();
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
              tip: cleanAuthor ? `${cleanAuthor}, ${yObj.yr}` : yObj.yr,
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
            out.push(makeHyperlinkToBookmark(curRep.bookmark, rawSpan, keepPlainStyle, curRep.tip));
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
    if (opts.citationBookmark) {
      result = wrapWithBookmark(result, opts.citationBookmark);
    }
    return { rtf: result, changed: true, linkedCount };
  }

  function isLikelyBareNumeric(visible) {
    const trimmed = visible.trim();
    if (!trimmed) return false;
    if (!/[0-9]/.test(trimmed)) return false;
    return /^[0-9,\s;\-\u2013\u2014\u2212\u2011\uFF0D~\uFF5E\uFF0C\u3001]+$/.test(trimmed);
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

    const vis = info.visible;
    const hasSquare = vis.includes("[") && vis.includes("]");
    const hasParen = vis.includes("(") && vis.includes(")");

    const regions = [];
    if (hasSquare) {
      const re = /\[([^\[\]]+)\]/g;
      let m;
      while ((m = re.exec(vis)) !== null) {
        if (!isLikelyBareNumeric(m[1])) {
          return { rtf, changed: false, linkedCount: 0, skippedReason: "not_numeric" };
        }
        regions.push({ start: m.index + 1, end: m.index + 1 + m[1].length });
      }
      if (regions.length === 0) {
        return { rtf, changed: false, linkedCount: 0, skippedReason: "not_numeric" };
      }
    } else if (hasParen) {
      const re = /\(([^()]+)\)/g;
      let m;
      while ((m = re.exec(vis)) !== null) {
        if (!isLikelyBareNumeric(m[1])) {
          return { rtf, changed: false, linkedCount: 0, skippedReason: "not_numeric" };
        }
        regions.push({ start: m.index + 1, end: m.index + 1 + m[1].length });
      }
      if (regions.length === 0) {
        return { rtf, changed: false, linkedCount: 0, skippedReason: "not_numeric" };
      }
    } else if (allowBareNumeric && isLikelyBareNumeric(vis)) {
      regions.push({ start: 0, end: vis.length });
    } else {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "not_numeric" };
    }

    const spans = buildVisibleSpans(tokens, info);
    if (spans.length !== vis.length) {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "span_mismatch" };
    }

    // Extend each range-start number across its trailing dash (and surrounding spaces)
    // so range citations like [3-7] have no dead unclickable gap in the center.
    const numRangeRegex = /([0-9]+)(?:([\s\u00A0]*[-\u2013\u2014\u2212\u2011\uFF0D~\uFF5E][\s\u00A0]*)(?=[0-9]+))?/g;
    const replacements = [];

    for (let ri = 0; ri < regions.length; ri++) {
      const region = regions[ri];
      const inner = vis.slice(region.start, region.end);
      numRangeRegex.lastIndex = 0;
      let m;
      while ((m = numRangeRegex.exec(inner)) !== null) {
        const numStr = m[1];
        const visStart = region.start + m.index;
        const digitsEnd = visStart + numStr.length;
        const fullEnd = visStart + m[0].length;

        let resolved = resolveSafeRawSpan(rtf, spans, visStart, fullEnd);
        if (!resolved && fullEnd > digitsEnd) {
          resolved = resolveSafeRawSpan(rtf, spans, visStart, digitsEnd);
        }
        if (resolved) {
          replacements.push({
            rawStart: resolved.rawStart,
            rawEnd: resolved.rawEnd,
            numStr,
          });
        }
      }
    }

    if (replacements.length === 0) {
      return { rtf, changed: false, linkedCount: 0, skippedReason: "no_numbers" };
    }

    let cursor = 0;
    const out = [];
    for (let i = 0; i < replacements.length; i++) {
      const rep = replacements[i];
      if (rep.rawStart < cursor) continue;
      out.push(rtf.slice(cursor, rep.rawStart));
      const displayText = rtf.slice(rep.rawStart, rep.rawEnd);
      out.push(makeHyperlinkRTF(rep.numStr, keepPlainStyle, displayText, `[${rep.numStr}]`));
      cursor = rep.rawEnd;
    }
    out.push(rtf.slice(cursor));

    let result = out.join("");
    // Keep Zotero's own {\rtf wrapper convention without adding \ansi\deff0.
    if (result.slice(0, 5) !== "{\\rtf") {
      result = "{\\rtf " + result + "}";
    }
    if (opts.citationBookmark) {
      result = wrapWithBookmark(result, opts.citationBookmark);
    }

    return { rtf: result, changed: true, linkedCount: replacements.length };
  }

  /**
   * Wrap a citation RTF fragment with {\*\bkmkstart <bm>} ... {\*\bkmkend <bm>}
   * so bibliography entries can jump straight back to it. Preserves outer {\rtf ...}
   * and leading paragraph/ulclear controls safely.
   */
  function wrapWithBookmark(rtf, bookmark) {
    if (!rtf || !bookmark || typeof bookmark !== "string") return rtf;
    if (rtf.includes("\\bkmkstart " + CIT_BOOKMARK_PREFIX)) return rtf;

    let openWrapper = "";
    let closeWrapper = "";
    let inner = rtf;

    if (inner.slice(0, 5) === "{\\rtf") {
      const m = inner.match(/^(\{\\rtf[0-9]*(?:\s+|\\ansi|\\deff[0-9]+)*)/);
      if (m && inner.endsWith("}") && isBalancedRTFSlice(inner)) {
        openWrapper = inner.slice(0, m[0].length);
        closeWrapper = "}";
        inner = inner.slice(m[0].length, -1);
      }
    }

    const { prefix, body } = splitLeadingParaControls(inner);
    if (!body.trim() || !isBalancedRTFSlice(body)) return rtf;

    const wrapped = `${openWrapper}${prefix}{\\*\\bkmkstart ${bookmark}}${body}{\\*\\bkmkend ${bookmark}}${closeWrapper}`;
    return wrapped.slice(0, 5) === "{\\rtf" ? wrapped : "{\\rtf " + wrapped + "}";
  }

  /**
   * Inject a back-link hyperlink onto the entry's leading label ([N]/(N)/N. for numeric,
   * or first 4-digit year for author-date) pointing back to the first in-text citation.
   */
  function injectBackLinkIntoEntry(body, mode, num, backBookmark, keepPlainStyle) {
    if (!body || !backBookmark) return { body, linked: false };
    const tokens = tokenizeRTF(body);
    const info = extractVisibleInfo(tokens);
    if (info.hasField) return { body, linked: false };

    const vis = info.visible;
    let visStart = -1;
    let visEnd = -1;
    let tip = "Back to citation";

    if (mode === "author-date") {
      const ym = vis.match(/(?:^|[^0-9])((?:18|19|20)[0-9]{2}[a-z]?)(?=$|[^0-9])/);
      if (ym) {
        const yr = ym[1];
        visStart = ym.index + ym[0].indexOf(yr);
        visEnd = visStart + yr.length;
      }
    } else {
      const nm = vis.match(/^([\s\u00A0\t]*)(\[[0-9]+\]|\([0-9]+\)|[0-9]+\.|[0-9]+)/);
      if (nm) {
        visStart = nm[1].length;
        visEnd = visStart + nm[2].length;
        tip = num ? `Back to [${num}]` : "Back to citation";
      }
    }

    if (visStart < 0 || visEnd <= visStart) return { body, linked: false };

    const spans = buildVisibleSpans(tokens, info);
    if (spans.length !== vis.length) return { body, linked: false };

    const resolved = resolveSafeRawSpan(body, spans, visStart, visEnd);
    if (!resolved) return { body, linked: false };

    const labelRaw = body.slice(resolved.rawStart, resolved.rawEnd);
    const link = makeHyperlinkToBookmark(backBookmark, labelRaw, keepPlainStyle, tip);
    const nextBody = body.slice(0, resolved.rawStart) + link + body.slice(resolved.rawEnd);
    return { body: nextBody, linked: true };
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
        /^(pard|plain|ql|qr|qj|qc|li|ri|fi|sa|sb|sl|slmult|tx|widctlpar|ltrpar|rtlpar|itap|outlinelevel|s|ls|ilvl|nowidctlpar|hyphpar|keep|keepn|widowctrl|uc|f|fs|lang|langfe|langnp|kerning|charrsid|pararsid|sectrsid|tab|ulclear)$/.test(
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
   * @param {Record<string, string>} [options.backBookmarks] - map of itemId -> ZCL_c_<citId>.
   * @param {boolean} [options.backLinks=true] - Add back-links from bibliography to first citation.
   * @param {boolean} [options.keepPlainStyle=true] - Keep body color & remove underline on back-links.
   * @returns {{ rtf: string, changed: boolean, bookmarkedCount: number, backLinkedCount: number, skippedReason?: string }}
   */
  function linkBibliographyRTF(rtf, options) {
    const opts = options || {};
    const mode = opts.mode === "author-date" ? "author-date" : "numeric";
    const entryIds = Array.isArray(opts.entryIds) ? opts.entryIds : null;
    const backBookmarks = opts.backBookmarks && typeof opts.backBookmarks === "object" ? opts.backBookmarks : null;
    const backLinks = opts.backLinks !== false;
    const keepPlainStyle = opts.keepPlainStyle !== false;

    if (!rtf || typeof rtf !== "string") {
      return { rtf, changed: false, bookmarkedCount: 0, backLinkedCount: 0, skippedReason: "empty" };
    }
    if (
      rtf.includes("\\bkmkstart " + BOOKMARK_PREFIX) ||
      rtf.includes("\\bkmkstart " + ITEM_BOOKMARK_PREFIX)
    ) {
      return { rtf, changed: false, bookmarkedCount: 0, backLinkedCount: 0, skippedReason: "already_bookmarked" };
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
    let backLinkedCount = 0;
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
      let num = null;
      const ids = entryIds && entryIds[entryIndex];
      const singleItemId =
        Array.isArray(ids) && ids.length === 1 && ids[0] !== null && typeof ids[0] !== "undefined"
          ? String(ids[0])
          : null;

      if (mode === "author-date") {
        if (singleItemId !== null) {
          bm = safeItemBookmark(singleItemId);
        }
      } else {
        num = detectEntryNumber(core);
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
      if (!isBalancedRTFSlice(body)) {
        out.push(part);
        continue;
      }

      let finalBody = body;
      if (backLinks && backBookmarks && singleItemId !== null) {
        const backBm = backBookmarks[singleItemId];
        if (backBm) {
          const backRes = injectBackLinkIntoEntry(body, mode, num, backBm, keepPlainStyle);
          if (backRes.linked) {
            finalBody = backRes.body;
            backLinkedCount++;
          }
        }
      }

      seen.add(bm);
      out.push(`${prefix}{\\*\\bkmkstart ${bm}}${finalBody}{\\*\\bkmkend ${bm}}${trailing}`);
      bookmarkedCount++;
    }

    if (bookmarkedCount === 0) {
      return {
        rtf,
        changed: false,
        bookmarkedCount: 0,
        backLinkedCount: 0,
        skippedReason: mode === "author-date" ? "no_item_bookmarks" : "no_numbered_entries",
      };
    }

    let result = openWrapper + out.join("") + closeWrapper;
    if (result.slice(0, 5) !== "{\\rtf") {
      result = "{\\rtf " + result + "}";
    }
    return { rtf: result, changed: true, bookmarkedCount, backLinkedCount };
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
    CIT_BOOKMARK_PREFIX,
    safeItemBookmark,
    safeCitationBookmark,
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
