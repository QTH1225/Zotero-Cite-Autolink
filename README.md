<p align="center">
  <img src="icons/icon-96.png" width="72" alt="Zotero Cite AutoLink icon" />
</p>

<h1 align="center">Zotero Cite AutoLink</h1>

<p align="center">
  <a href="https://github.com/QTH1225/Zotero-Cite-Autolink/releases/latest"><img src="https://img.shields.io/github/v/release/QTH1225/Zotero-Cite-Autolink?color=blue" alt="Latest Release" /></a>
  <a href="https://github.com/QTH1225/Zotero-Cite-Autolink/actions/workflows/release.yml"><img src="https://github.com/QTH1225/Zotero-Cite-Autolink/actions/workflows/release.yml/badge.svg" alt="Build & Test" /></a>
  <img src="https://img.shields.io/badge/Zotero-7--10-CC2936?logo=zotero&logoColor=white" alt="Zotero 7-10" />
  <a href="https://github.com/QTH1225/Zotero-Cite-Autolink/releases"><img src="https://img.shields.io/github/downloads/QTH1225/Zotero-Cite-Autolink/total?color=brightgreen" alt="Downloads" /></a>
  <a href="https://github.com/QTH1225/Zotero-Cite-Autolink/stargazers"><img src="https://img.shields.io/github/stars/QTH1225/Zotero-Cite-Autolink?style=flat" alt="GitHub Stars" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-blue.svg" alt="License: GPL v3" /></a>
</p>

<p align="center">
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
</p>

A lightweight (~27 KB), zero-dependency **Zotero 7–10** plugin that turns static in-text citations into clickable internal hyperlinks jumping straight to their bibliography entries — automatically, as Zotero writes them.

- Pure JavaScript, zero `node_modules`, no PowerShell / Python / VBA macros
- Leaves `Normal.dotm` and `Zotero.dotm` untouched
- Works with custom university and journal CSL styles (reads `citation-format` automatically — no hardcoded style whitelist)
- Injects native RTF bookmarks and hyperlinks, which Word turns into standard `<w:hyperlink w:anchor="..." w:history="1">` (supports `Alt + ←` back navigation, keeps superscript, removes default blue underline, preserves surrounding fonts)

## Download & Install

1. Download **`dist/zotero-cite-autolink-0.2.6.xpi`** (or from [GitHub Releases](https://github.com/QTH1225/Zotero-Cite-Autolink/releases/latest)).
2. Open Zotero → **Tools → Add-ons** (Plugins Manager).
3. Click the **gear icon (⚙️)** in the top-right corner → **Install Plugin From File…** and select the downloaded `.xpi`.
4. Open Zotero's main window and check **Tools → Cite AutoLink ▸**.

## Usage

- **New citations**: Just insert citations and a bibliography normally with Zotero — jump links are injected automatically.
- **Existing documents (one-click re-link)**: Back up your `.docx` first, open it in Word, switch to Zotero's main window, and click **Tools → Cite AutoLink → Force re-link active document**.
- **Direct click without `Ctrl` (Word)**: Go to **File → Options → Advanced → Editing options** and uncheck *Use CTRL + Click to follow hyperlink*.
- **Return to where you were reading**: Press **`Alt + ←`** after jumping to the bibliography.
- **PDF export**: Word exports internal `<w:hyperlink>` anchors natively so links remain clickable in exported PDFs.

## Features

- **Numeric styles**: Supports `中国矿业大学.csl`, GB/T 7714-2015 numeric, IEEE, Vancouver, ACM, MDPI, BMC Medicine, and other bracketed/parenthesized numeric styles (plus unbracketed superscript numeric styles like Nature / Science / ACS / AMA). Handles `[1]`, `[1,3-5]`, `[1], [3]–[5]`, `(2, 4)`, and skips ambiguous cases such as `[1, p. 5]`.
- **Author-date styles**: Matches author surnames + 4-digit years (`(Smith, 2020; Zhang et al., 2021)`, `(Smith, 2020, 2021)`, `(张三, 2024)`) to bibliography entries via `entry_ids`. Keeps italics (e.g. *et al.*) intact and skips uncertain matches safely.
- **Submenu controls (`Tools → Cite AutoLink ▸`)**:
  - `Force re-link active document`
  - `Auto-link numeric citations` (default: on)
  - `Auto-link author-date citations (year)` (default: on)
  - `Bi-directional links (bibliography -> body)` (default: on)
  - `Keep plain text style (no underline)` (default: on)
  - `Debug logging` (default: off)

## Compatibility

| Platform / Editor | Status | Notes |
| --- | --- | --- |
| Windows + Microsoft Word (Zotero 10.0.10) | **Verified end-to-end** (numeric) | `0.2.1+` author-date fix passes unit tests; live re-test pending |
| macOS + Microsoft Word | Untested | Uses the same RTF hook; feedback welcome |
| Win / Mac / Linux + LibreOffice | Untested | Zotero's LibreOffice integration also uses `Rich Text Format`; feedback welcome |
| Google Docs | Not supported | Cloud Docs API cannot receive RTF field/bookmark injection |
| Note styles (e.g. Chicago full note) | Skipped automatically | No standalone numeric/author-date in-text jump target |

## Development

```bash
node --check bootstrap.js
node --check src/rtf-linker.js
node --test tests/rtf-linker.test.js
```

GitHub Actions (`.github/workflows/release.yml`) automatically runs syntax checks, unit tests, and packages `dist/zotero-cite-autolink-<version>.xpi`.

## Star History

<a href="https://www.star-history.com/#QTH1225/Zotero-Cite-Autolink&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=QTH1225/Zotero-Cite-Autolink&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=QTH1225/Zotero-Cite-Autolink&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=QTH1225/Zotero-Cite-Autolink&type=Date" />
  </picture>
</a>

## License

This project is licensed under the [GNU General Public License v3.0](LICENSE).
