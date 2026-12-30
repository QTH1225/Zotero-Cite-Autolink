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
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

一款轻量级（约 27 KB）、零依赖的 **Zotero 7–10** 插件。在 Zotero 写入正文引文与文末参考文献表时，直接通过原生 RTF 注入书签与内部超链接，实现**插入即自带跳转**。

- 纯原生 JavaScript，无 `node_modules`，无需 PowerShell / Python / VBA 宏
- 不修改 `Normal.dotm` 和 `Zotero.dotm`，不影响其他 Word 文档
- 自动读取文档关联 CSL 的 `citation-format` 类型，**没有写死样式白名单**，兼容高校/期刊自定义 `.csl`
- 注入的 RTF 超链接会被 Word 自动转为标准 `<w:hyperlink w:anchor="..." w:history="1">`（原生支持 **`Alt + ←` 返回**、保留上标、无默认蓝色下划线、继承原字体）

## 下载与安装

1. 直接下载仓库中的 **[`dist/zotero-cite-autolink-0.2.6.xpi`](dist/zotero-cite-autolink-0.2.6.xpi)**（或从 [GitHub Releases](https://github.com/QTH1225/Zotero-Cite-Autolink/releases/latest) 下载最新版本）。
2. 打开 Zotero → **工具 → 插件**（Tools → Add-ons）。
3. 点击右上角 **⚙️ 齿轮图标** → **Install Plugin From File…（从文件安装插件）**，选中下载的 `.xpi` 文件。
4. 回到 Zotero 主窗口，可在 **工具 → `Cite AutoLink ▸`** 看到插件子菜单。

## 使用方法

- **新插入文献**：像平时一样在 Word 里用 Zotero 插引文和参考文献表，跳转链接会自动生成。
- **老文档一次性补齐跳转**：先备份 `.docx` 副本，在 Word 中打开该文档并保持为当前窗口，然后切回 Zotero 主窗口点击 **工具 → `Cite AutoLink ▸` → `Force re-link active document`**，即可一次性强制重写全部引文和参考文献并补齐跳转（无需手动来回切换样式）。
- **免按 `Ctrl` 直接单击跳转（Word）**：**文件 → 选项 → 高级 → 编辑选项** → 取消勾选「用 CTRL + 单击跟踪超链接」。
- **跳到参考文献后快速返回正文**：按 **`Alt + ←`**。
- **导出 PDF**：Word 会原生保留 `<w:hyperlink>` 内部跳转，导出的 PDF 可直接点击跳转。

## 功能与样式支持

- **顺序编码制（`numeric`）**：支持 `中国矿业大学.csl`、各高校自改 GB/T 7714 顺序编码制、IEEE、Vancouver、ACM、MDPI、BMC Medicine 等（以及 Nature / Science / ACS / AMA 等无括号纯上标数字样式）。正文支持 `[1]`、`[1,3-5]`、`[1], [3]–[5]`、`(2, 4)`；遇到 `[1, p. 5]` 等混入非数字内容的引用会保守跳过，防止把页码误跳成文献编号。
- **著者-出版年制（`author-date`）**：通过 `entry_ids` 给文献表条目打书签，按**作者姓氏 + 4 位年份**匹配正文年份（支持 `(Smith, 2020; Zhang et al., 2021)`、`(Smith, 2020, 2021)`、`(张三, 2024)` 等，保留 *et al.* 斜体，错配时安全跳过）。
- **菜单开关（`工具 → Cite AutoLink ▸`）**：
  - `Force re-link active document`（老文档一键重链）
  - `Auto-link numeric citations`（顺序编码自动跳转，默认开）
  - `Auto-link author-date citations (year)`（著者-出版年年份自动跳转，默认开）
  - `Bi-directional links (bibliography -> body)`（双向跳转：文末参考文献跳回正文首次引用处，默认开）
  - `Keep plain text style (no underline)`（保留正文样式、无下划线，默认开）
  - `Debug logging`（调试日志，默认关）

## 兼容性状态

| 平台 / 编辑器 | 状态 | 说明 |
| --- | --- | --- |
| Windows + Microsoft Word（Zotero 10.0.10） | **顺序编码已真机实测通过** | `0.2.1+` 著者年识别修复已过单测，待升级后真机复测 |
| macOS + Microsoft Word | 未实测 | 走同一 RTF 钩子，欢迎反馈 |
| Win / Mac / Linux + LibreOffice | 未实测 | LibreOffice 插件同样走 `Rich Text Format`，欢迎反馈 |
| Google Docs | 不支持 | 云端 API 无法通过 RTF 注入书签/超链接 |
| 脚注/尾注样式（如 Chicago full note） | 自动跳过 | 无独立文末编号/著者年跳转目标 |

## 开发与测试

```bash
node --check bootstrap.js
node --check src/rtf-linker.js
node --test tests/rtf-linker.test.js
```

GitHub Actions（`.github/workflows/release.yml`）会在推送/打 tag 时自动执行语法检查、单元测试并打包 `.xpi`。

## Star History

<a href="https://www.star-history.com/#QTH1225/Zotero-Cite-Autolink&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=QTH1225/Zotero-Cite-Autolink&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=QTH1225/Zotero-Cite-Autolink&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=QTH1225/Zotero-Cite-Autolink&type=Date" />
  </picture>
</a>

## 许可证

本项目采用 [GNU General Public License v3.0](LICENSE) 许可证开源。
