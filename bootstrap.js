/*
 * Zotero Cite AutoLink (v0.2.6)
 * Lightweight, zero-dependency Zotero 7-10 bootstrapped plugin.
 *
 * Features:
 *   - Injects native RTF bookmarks & internal hyperlinks at write time (zero delay, no macros)
 *   - Numeric styles (CUMT, GB/T 7714 numeric, IEEE, Vancouver, Nature/ACS/AMA, custom .csl)
 *   - Author-date styles (APA, GB/T 7714 author-date, Harvard, Chicago author-date, etc.)
 *   - One-click "Force re-link active document" to retroactively link existing papers
 *   - Compact Tools -> Cite AutoLink submenu
 */

var PLUGIN_VERSION = "0.2.6";

var PREF_ENABLED = "extensions.zotero-cite-autolink.enabled";
var PREF_AUTHOR_DATE = "extensions.zotero-cite-autolink.linkAuthorDate";
var PREF_BACK_LINKS = "extensions.zotero-cite-autolink.backLinks";
var PREF_KEEP_PLAIN = "extensions.zotero-cite-autolink.keepPlainStyle";
var PREF_DEBUG = "extensions.zotero-cite-autolink.debug";

var INTEGRATION_TYPE_ITEM = 1;
var INTEGRATION_TYPE_BIBLIOGRAPHY = 2;
var FORCE_CITATIONS_FALSE = 0;
var FORCE_CITATIONS_REGENERATE = 1;
var FORCE_CITATIONS_RESET_TEXT = 2;

var _origSetText = null;
var _origUpdateDocument = null;
var _origGetCiteprocBibliography = null;
var _origExecCommand = null;

var _rtfLinker = null;
var _styleFormatCache = new Map();
var _bibEntryIdsBySession = new WeakMap();
var _addedElements = [];
var _rootURI = "";
var _forceRelinkOnce = false;
var _lastAgent = null;
var _runStats = null;

function log(msg) {
  var debugOn = false;
  try {
    debugOn = Boolean(Zotero.Prefs.get(PREF_DEBUG, true));
  } catch (e) {}
  if (debugOn) {
    Zotero.debug("[CiteAutoLink] " + msg);
  }
}

function getPref(key, defaultValue) {
  try {
    var val = Zotero.Prefs.get(key, true);
    return typeof val === "undefined" ? defaultValue : val;
  } catch (e) {
    return defaultValue;
  }
}

function getDefaultAgent() {
  if (_lastAgent) return _lastAgent;
  if (Zotero.isWin) return "WinWord";
  if (Zotero.isMac) return "MacWord16";
  return "OpenOffice";
}

function getStyleFormat(session) {
  try {
    var styleId = session && session.data && session.data.style && session.data.style.styleID;
    if (!styleId) return null;
    if (_styleFormatCache.has(styleId)) {
      return _styleFormatCache.get(styleId);
    }

    var styleObj = Zotero.Styles && Zotero.Styles.get(styleId);
    // Follow dependent style's independent parent if present (styleObj.source is a parent styleID, not XML).
    var visited = 0;
    while (styleObj && styleObj.source && visited < 3) {
      var parentObj = Zotero.Styles && Zotero.Styles.get(styleObj.source);
      if (!parentObj) break;
      styleObj = parentObj;
      visited++;
    }

    var fmt = null;
    if (styleObj && styleObj.categories) {
      if (typeof styleObj.categories === "string") {
        fmt = styleObj.categories.toLowerCase();
      } else if (Array.isArray(styleObj.categories)) {
        if (styleObj.categories.includes("numeric")) fmt = "numeric";
        else if (styleObj.categories.includes("author-date")) fmt = "author-date";
        else if (styleObj.categories.includes("note")) fmt = "note";
      }
    }
    if (!fmt && styleObj && styleObj._class === "note") {
      fmt = "note";
    }
    if (!fmt && styleObj && typeof styleObj.string === "string") {
      fmt = _rtfLinker.detectCSLFormat(styleObj.string);
    }

    if (fmt) {
      _styleFormatCache.set(styleId, fmt);
    }
    return fmt;
  } catch (e) {
    log("getStyleFormat error: " + e);
    return null;
  }
}

function isBareNumericStyle(session) {
  try {
    var styleId = session && session.data && session.data.style && session.data.style.styleID;
    if (!styleId) return false;
    var tail = String(styleId).replace(/\/+$/, "").split("/").pop().toLowerCase();
    return (
      tail === "american-chemical-society" ||
      tail === "american-medical-association" ||
      tail === "nature" ||
      tail === "science"
    );
  } catch (e) {
    return false;
  }
}

function findCitationForField(session, fieldObj) {
  if (!session || !session.citationsByIndex) return null;
  for (var k in session.citationsByIndex) {
    var cit = session.citationsByIndex[k];
    if (cit && cit.field === fieldObj) {
      return cit;
    }
  }
  return null;
}

function extractItemMeta(citationItem) {
  var id = citationItem && citationItem.id;
  var year = "";
  var authors = [];
  var data = citationItem && citationItem.itemData;

  if (data) {
    if (data.issued && data.issued["date-parts"] && data.issued["date-parts"][0]) {
      year = String(data.issued["date-parts"][0][0] || "");
    } else if (data.issued && data.issued.literal) {
      var lm = String(data.issued.literal).match(/(18|19|20)\d{2}/);
      if (lm) year = lm[0];
    }
    var list = data.author || data.editor || [];
    for (var i = 0; i < list.length; i++) {
      var fam = list[i].family || list[i].literal || "";
      if (fam) authors.push(String(fam).toLowerCase());
    }
  }

  if ((!year || !authors.length) && id && Zotero.Items && typeof Zotero.Items.get === "function") {
    try {
      var zItem = Zotero.Items.get(id);
      if (zItem) {
        if (!year) {
          var y = zItem.getField("year") || zItem.getField("date") || "";
          var ym = String(y).match(/(18|19|20)\d{2}/);
          if (ym) year = ym[0];
        }
        if (!authors.length && typeof zItem.getCreators === "function") {
          var creators = zItem.getCreators() || [];
          for (var c = 0; c < creators.length; c++) {
            var ln = creators[c].lastName || creators[c].name || "";
            if (ln) authors.push(String(ln).toLowerCase());
          }
        }
      }
    } catch (e) {}
  }

  return { id: id, year: year, authors: authors };
}

function patchedExecCommand(agent, command, docId, templateVersion) {
  if (agent && agent !== "http") {
    _lastAgent = agent;
  }
  return _origExecCommand.apply(this, arguments);
}

function patchedUpdateDocument(forceCitations, forceBibliography, ignoreCitationChanges) {
  var enabled = Boolean(getPref(PREF_ENABLED, true));
  var shouldForceReset =
    _forceRelinkOnce || (enabled && Boolean(forceBibliography) && forceCitations === FORCE_CITATIONS_REGENERATE);
  if (_forceRelinkOnce) {
    _forceRelinkOnce = false;
  }
  if (shouldForceReset) {
    log(
      "Force-resetting all citations (forceCitations=" +
        forceCitations +
        " -> RESET_TEXT, forceBibliography=" +
        Boolean(forceBibliography) +
        ")"
    );
    return _origUpdateDocument.call(this, FORCE_CITATIONS_RESET_TEXT, true, Boolean(ignoreCitationChanges));
  }
  return _origUpdateDocument.apply(this, arguments);
}

function patchedGetCiteprocBibliography(citeproc) {
  var bib = _origGetCiteprocBibliography.apply(this, arguments);
  try {
    var session = Zotero.Integration && Zotero.Integration.currentSession;
    if (session && bib && bib[0] && Array.isArray(bib[0].entry_ids)) {
      _bibEntryIdsBySession.set(session, bib[0].entry_ids);
    }
  } catch (e) {
    log("getCiteprocBibliography hook error: " + e);
  }
  return bib;
}

function buildFirstCitationBookmarkMap(session) {
  var map = {};
  if (!session || !session.citationsByIndex || !_rtfLinker) return map;
  var indices = Object.keys(session.citationsByIndex)
    .map(function (k) {
      return Number(k);
    })
    .filter(function (n) {
      return !isNaN(n);
    })
    .sort(function (a, b) {
      return a - b;
    });
  for (var i = 0; i < indices.length; i++) {
    var cit = session.citationsByIndex[indices[i]];
    if (!cit || !cit.citationID || !Array.isArray(cit.citationItems)) continue;
    var citBm = _rtfLinker.safeCitationBookmark(cit.citationID);
    for (var j = 0; j < cit.citationItems.length; j++) {
      var ci = cit.citationItems[j];
      if (!ci || ci.id === null || typeof ci.id === "undefined") continue;
      var key = String(ci.id);
      if (!map[key]) {
        map[key] = citBm;
      }
    }
  }
  return map;
}

function patchedSetText(text) {
  try {
    var enabled = Boolean(getPref(PREF_ENABLED, true));
    var linkAuthorDate = Boolean(getPref(PREF_AUTHOR_DATE, true));
    var backLinks = Boolean(getPref(PREF_BACK_LINKS, true));
    var keepPlainStyle = Boolean(getPref(PREF_KEEP_PLAIN, true));
    var session = Zotero.Integration && Zotero.Integration.currentSession;

    if (enabled && _rtfLinker && session && session.outputFormat === "rtf" && typeof text === "string") {
      var fmt = getStyleFormat(session);
      var isNumeric = fmt === "numeric";
      var isAuthorDate = fmt === "author-date";

      if (this.type === INTEGRATION_TYPE_BIBLIOGRAPHY) {
        var entryIds = _bibEntryIdsBySession.get(session) || null;
        var backBookmarks = backLinks ? buildFirstCitationBookmarkMap(session) : null;
        if (isNumeric || fmt === null) {
          var bibRes = _rtfLinker.linkBibliographyRTF(text, {
            mode: "numeric",
            entryIds: entryIds,
            backBookmarks: backBookmarks,
            backLinks: backLinks,
            keepPlainStyle: keepPlainStyle,
          });
          log(
            "BIB[numeric] fmt=" +
              fmt +
              " changed=" +
              bibRes.changed +
              " count=" +
              bibRes.bookmarkedCount +
              " back=" +
              bibRes.backLinkedCount +
              (bibRes.skippedReason ? " skip=" + bibRes.skippedReason : "")
          );
          if (bibRes.changed) {
            text = bibRes.rtf;
            if (_runStats) {
              _runStats.bibEntries += bibRes.bookmarkedCount;
              _runStats.backLinks += bibRes.backLinkedCount;
            }
          }
        } else if (isAuthorDate && linkAuthorDate) {
          var adBibRes = _rtfLinker.linkBibliographyRTF(text, {
            mode: "author-date",
            entryIds: entryIds,
            backBookmarks: backBookmarks,
            backLinks: backLinks,
            keepPlainStyle: keepPlainStyle,
          });
          log(
            "BIB[author-date] changed=" +
              adBibRes.changed +
              " count=" +
              adBibRes.bookmarkedCount +
              " back=" +
              adBibRes.backLinkedCount +
              (adBibRes.skippedReason ? " skip=" + adBibRes.skippedReason : "")
          );
          if (adBibRes.changed) {
            text = adBibRes.rtf;
            if (_runStats) {
              _runStats.bibEntries += adBibRes.bookmarkedCount;
              _runStats.backLinks += adBibRes.backLinkedCount;
            }
          }
        }
      } else if (this.type === INTEGRATION_TYPE_ITEM) {
        var citObj = findCitationForField(session, this);
        var citationBookmark =
          backLinks && citObj && citObj.citationID ? _rtfLinker.safeCitationBookmark(citObj.citationID) : null;

        if (fmt === null || isNumeric) {
          var citRes = _rtfLinker.linkCitationRTF(text, {
            keepPlainStyle: keepPlainStyle,
            allowBareNumeric: isNumeric && isBareNumericStyle(session),
            citationBookmark: citationBookmark,
          });
          log(
            "CIT[numeric] fmt=" +
              fmt +
              " changed=" +
              citRes.changed +
              " count=" +
              citRes.linkedCount +
              (citationBookmark ? " bm=" + citationBookmark : "") +
              (citRes.skippedReason ? " skip=" + citRes.skippedReason : "")
          );
          if (citRes.changed) {
            text = citRes.rtf;
            if (_runStats) _runStats.citations += 1;
          }
        } else if (isAuthorDate && linkAuthorDate) {
          var rawItems = (citObj && citObj.citationItems) || [];
          var items = rawItems.map(extractItemMeta);
          var adCitRes = _rtfLinker.linkAuthorDateCitationRTF(text, items, {
            keepPlainStyle: keepPlainStyle,
            citationBookmark: citationBookmark,
          });
          log(
            "CIT[author-date] items=" +
              items.length +
              " changed=" +
              adCitRes.changed +
              " count=" +
              adCitRes.linkedCount +
              (citationBookmark ? " bm=" + citationBookmark : "") +
              (adCitRes.skippedReason ? " skip=" + adCitRes.skippedReason : "")
          );
          if (adCitRes.changed) {
            text = adCitRes.rtf;
            if (_runStats) _runStats.citations += 1;
          }
        }
      }
    }
  } catch (e) {
    Zotero.logError(e);
  }

  return _origSetText.call(this, text);
}

async function forceRelinkActiveDocument() {
  var agent = getDefaultAgent();
  log("Triggering force re-link with agent=" + agent);
  _forceRelinkOnce = true;
  _runStats = { citations: 0, bibEntries: 0, backLinks: 0 };
  try {
    await Zotero.Integration.execCommand(agent, "refresh", null);
    try {
      var stats = _runStats;
      var pw = new Zotero.ProgressWindow({ closeOnClick: true });
      pw.changeHeadline("Zotero Cite AutoLink v" + PLUGIN_VERSION);
      pw.addDescription(
        "Citations linked: " +
          stats.citations +
          " | Bib entries: " +
          stats.bibEntries +
          " (back-links: " +
          stats.backLinks +
          ")"
      );
      pw.show();
      pw.startCloseTimer(4500);
    } catch (eToast) {}
  } catch (e) {
    Zotero.logError(e);
    try {
      Services.prompt.alert(
        null,
        "Zotero Cite AutoLink",
        "Could not refresh the active document via " + agent + ":\n" + e
      );
    } catch (e2) {}
  } finally {
    _forceRelinkOnce = false;
    _runStats = null;
  }
}

function addToolsMenuItems(window) {
  try {
    var doc = window.document;
    var toolsPopup = doc.getElementById("menu_ToolsPopup");
    if (!toolsPopup) return;
    if (doc.getElementById("zotero-cite-autolink-menu")) return;

    var makeCheckItem = function (id, label, prefKey, defaultVal) {
      var item = doc.createXULElement("menuitem");
      item.id = id;
      item.setAttribute("type", "checkbox");
      item.setAttribute("label", label);
      item.setAttribute("checked", String(Boolean(getPref(prefKey, defaultVal))));
      item.addEventListener("command", function () {
        var next = !Boolean(getPref(prefKey, defaultVal));
        Zotero.Prefs.set(prefKey, next, true);
        item.setAttribute("checked", String(next));
      });
      return item;
    };

    var sep = doc.createXULElement("menuseparator");
    sep.id = "zotero-cite-autolink-sep";

    var menu = doc.createXULElement("menu");
    menu.id = "zotero-cite-autolink-menu";
    menu.setAttribute("label", "Cite AutoLink");

    var popup = doc.createXULElement("menupopup");
    popup.id = "zotero-cite-autolink-popup";
    popup.addEventListener("popupshowing", function () {
      var pairs = [
        ["zotero-cite-autolink-enable", PREF_ENABLED, true],
        ["zotero-cite-autolink-authordate", PREF_AUTHOR_DATE, true],
        ["zotero-cite-autolink-backlinks", PREF_BACK_LINKS, true],
        ["zotero-cite-autolink-plain", PREF_KEEP_PLAIN, true],
        ["zotero-cite-autolink-debug", PREF_DEBUG, false],
      ];
      for (var i = 0; i < pairs.length; i++) {
        var el = doc.getElementById(pairs[i][0]);
        if (el) el.setAttribute("checked", String(Boolean(getPref(pairs[i][1], pairs[i][2]))));
      }
    });

    var miForce = doc.createXULElement("menuitem");
    miForce.id = "zotero-cite-autolink-forcerelink";
    miForce.setAttribute("label", "Force re-link active document");
    miForce.addEventListener("command", function () {
      forceRelinkActiveDocument();
    });

    var innerSep1 = doc.createXULElement("menuseparator");
    var miEnable = makeCheckItem(
      "zotero-cite-autolink-enable",
      "Auto-link numeric citations",
      PREF_ENABLED,
      true
    );
    var miAD = makeCheckItem(
      "zotero-cite-autolink-authordate",
      "Auto-link author-date citations (year)",
      PREF_AUTHOR_DATE,
      true
    );
    var miBack = makeCheckItem(
      "zotero-cite-autolink-backlinks",
      "Bi-directional links (bibliography -> body)",
      PREF_BACK_LINKS,
      true
    );
    var miPlain = makeCheckItem(
      "zotero-cite-autolink-plain",
      "Keep plain text style (no underline)",
      PREF_KEEP_PLAIN,
      true
    );
    var innerSep2 = doc.createXULElement("menuseparator");
    var miDebug = makeCheckItem(
      "zotero-cite-autolink-debug",
      "Debug logging",
      PREF_DEBUG,
      false
    );

    popup.appendChild(miForce);
    popup.appendChild(innerSep1);
    popup.appendChild(miEnable);
    popup.appendChild(miAD);
    popup.appendChild(miBack);
    popup.appendChild(miPlain);
    popup.appendChild(innerSep2);
    popup.appendChild(miDebug);
    menu.appendChild(popup);

    toolsPopup.appendChild(sep);
    toolsPopup.appendChild(menu);
    _addedElements.push(sep, menu);
  } catch (e) {
    Zotero.logError(e);
  }
}

function removeToolsMenuItems() {
  for (var i = 0; i < _addedElements.length; i++) {
    try {
      if (_addedElements[i] && _addedElements[i].parentNode) {
        _addedElements[i].parentNode.removeChild(_addedElements[i]);
      }
    } catch (e) {}
  }
  _addedElements = [];
}

function install(data, reason) {}

function uninstall(data, reason) {}

async function startup(data, reason) {
  _rootURI = data.rootURI || "";
  await Zotero.initializationPromise;

  var defaults = [
    [PREF_ENABLED, true],
    [PREF_AUTHOR_DATE, true],
    [PREF_BACK_LINKS, true],
    [PREF_KEEP_PLAIN, true],
    [PREF_DEBUG, false],
  ];
  for (var d = 0; d < defaults.length; d++) {
    if (typeof Zotero.Prefs.get(defaults[d][0], true) === "undefined") {
      Zotero.Prefs.set(defaults[d][0], defaults[d][1], true);
    }
  }

  var scope = {};
  Services.scriptloader.loadSubScript(_rootURI + "src/rtf-linker.js?v=" + PLUGIN_VERSION, scope);
  _rtfLinker = scope.ZoteroCiteAutoLinkRTF || globalThis.ZoteroCiteAutoLinkRTF;
  if (!_rtfLinker) {
    Zotero.debug("[CiteAutoLink] ERROR: Failed to load src/rtf-linker.js");
    return;
  }

  if (Zotero.Integration) {
    if (typeof Zotero.Integration.execCommand === "function" && !_origExecCommand) {
      _origExecCommand = Zotero.Integration.execCommand;
      Zotero.Integration.execCommand = patchedExecCommand;
    }

    if (
      Zotero.Integration.Session &&
      Zotero.Integration.Session.prototype &&
      typeof Zotero.Integration.Session.prototype.updateDocument === "function" &&
      !_origUpdateDocument
    ) {
      _origUpdateDocument = Zotero.Integration.Session.prototype.updateDocument;
      Zotero.Integration.Session.prototype.updateDocument = patchedUpdateDocument;
    }

    if (
      Zotero.Integration.Bibliography &&
      Zotero.Integration.Bibliography.prototype &&
      typeof Zotero.Integration.Bibliography.prototype.getCiteprocBibliography === "function" &&
      !_origGetCiteprocBibliography
    ) {
      _origGetCiteprocBibliography = Zotero.Integration.Bibliography.prototype.getCiteprocBibliography;
      Zotero.Integration.Bibliography.prototype.getCiteprocBibliography = patchedGetCiteprocBibliography;
    }

    if (
      Zotero.Integration.Field &&
      Zotero.Integration.Field.prototype &&
      typeof Zotero.Integration.Field.prototype.setText === "function" &&
      !_origSetText
    ) {
      _origSetText = Zotero.Integration.Field.prototype.setText;
      Zotero.Integration.Field.prototype.setText = patchedSetText;
    }

    Zotero.debug("[CiteAutoLink] v" + PLUGIN_VERSION + " hooks installed");
  }

  var windows = Zotero.getMainWindows ? Zotero.getMainWindows() : [];
  for (var i = 0; i < windows.length; i++) {
    addToolsMenuItems(windows[i]);
  }
}

function onMainWindowLoad({ window }) {
  addToolsMenuItems(window);
}

function onMainWindowUnload({ window }) {
  _addedElements = _addedElements.filter(function (el) {
    return el && el.ownerDocument && el.ownerDocument !== window.document;
  });
}

function shutdown(data, reason) {
  if (_origSetText && Zotero.Integration && Zotero.Integration.Field) {
    Zotero.Integration.Field.prototype.setText = _origSetText;
    _origSetText = null;
  }
  if (_origUpdateDocument && Zotero.Integration && Zotero.Integration.Session) {
    Zotero.Integration.Session.prototype.updateDocument = _origUpdateDocument;
    _origUpdateDocument = null;
  }
  if (_origGetCiteprocBibliography && Zotero.Integration && Zotero.Integration.Bibliography) {
    Zotero.Integration.Bibliography.prototype.getCiteprocBibliography = _origGetCiteprocBibliography;
    _origGetCiteprocBibliography = null;
  }
  if (_origExecCommand && Zotero.Integration) {
    Zotero.Integration.execCommand = _origExecCommand;
    _origExecCommand = null;
  }
  removeToolsMenuItems();
  _styleFormatCache.clear();
  _forceRelinkOnce = false;
  _rtfLinker = null;
  Zotero.debug("[CiteAutoLink] Shutdown complete");
}
