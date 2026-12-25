[简体中文](../../../README.md) · [繁體中文](README.md) · [日本語](../ja/README.md) · [한국어](../ko/README.md) · [English](../en/README.md) · [Español](../es/README.md) · [Русский](../ru/README.md) · [العربية](../ar/README.md)

<p align="center"><img src="../../images/banner.png" alt="PulpPark · 18+" width="100%"></p>

<p align="center"><strong>成人內容聚合用戶端。訂閱、書架、來源管理與閱讀觀看，一站完成。</strong></p>

<p align="center">匯聚本子、裏番、JAV、寫真、影片、小說與遊戲，覆蓋 Windows、Linux 與 Android 三端統一介面。</p>

<p align="center">
  <a href="https://github.com/makoto1995/pulp-park/releases/latest"><img src="https://img.shields.io/github/v/release/makoto1995/pulp-park?include_prereleases&amp;label=Download&amp;color=C96442" alt="Download"></a>
  <a href="https://github.com/twobirdsfly/Hentai-Park"><img src="https://img.shields.io/badge/Inspired_by-twobirdsfly%2FHentai--Park-4B6BFB" alt="Inspired by twobirdsfly/Hentai-Park"></a>
  <img src="https://img.shields.io/badge/18%2B-Adult_content-C96442" alt="18+">
  <img src="https://img.shields.io/badge/Windows_%7C_Linux_%7C_Android-333333" alt="Windows | Linux | Android">
</p>

<p align="center"><a href="https://github.com/makoto1995/pulp-park/releases">下載</a> · <a href="https://github.com/twobirdsfly/Hentai-Park">原始儲存庫</a> · <a href="#features">功能</a> · <a href="#faq">常見問題</a> · <a href="https://github.com/makoto1995/pulp-park/issues">回報</a></p>

> **Inspired by [twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**
> **PulpPark** 基於並受啟發於原始專案 **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**，為獨立維護與重塑的衍生分支。在此向原作者與社群貢獻者致謝，並完整保留原專案之 AGPL-3.0-only 授權與第三方聲明。

> **18+** 僅限成年人在當地法律允許的範圍內使用。內容來自第三方網站；用戶端不託管原站內容。

## 下載與平台

- **目前版本**：[v1.0.25](https://github.com/makoto1995/pulp-park/releases/tag/v1.0.25)

本分支已將 **Windows、Linux 與 Android** 統一至同一套純 Rust + Tauri v2 核心與響應式介面，三端共用一致的「訂閱 / 書架 / 來源 / 設定」體驗：

- **Windows（x64）**：單體可攜 `.exe`（內建 WebView2 承載與獨立登入/遊戲視窗），下載即用。
- **Linux（x86_64）**：可攜 `.AppImage`（WebKitGTK 4.1），支援 XDG 目錄與 `portable.flag` 可攜模式。
- **Android（7.0+）**：統一 Tauri v2 自簽名 `.apk`，內建原生全螢幕網頁登入與 Cookie / `localStorage` 同步，使用獨立套件名稱 `io.pulppark.app` 與獨立簽名，可與原版並行安裝。
- **iOS（15.0+，實驗性・需自行測試）**：統一 Tauri v2 未簽名側載 `.ipa`（`arm64`），僅驗證 CI 打包通過、暫無實機測試，請使用 AltStore / SideStore / TrollStore / Sideloadly 等工具自行簽名安裝並測試。
- **Web 自行架設**：可[自行部署](../../../clients/web/DEPLOYMENT.md)供個人使用，遠端存取需憑證並建議使用 HTTPS。

[平台說明與安裝方式](PLATFORMS.md) · [Web 與 Tauri 工程說明](../../web/DEVELOPMENT.md)

## 快速上手

1. **發現（預設首頁）**：開啟即可依領域瀏覽精選站點的縮圖推薦牆，頂部一鍵切換「推薦 / 站點目錄 / 排行榜」或全域搜尋，第一眼就能找到想看的內容。
2. **訂閱**：集中追蹤畫師、頻道、標籤與關鍵字更新；在任意站點分類或篩選頁面點「訂閱目前條件」，或批次匯入原站關注清單，以封面卡片流集中閱讀。
3. **書架**：統一收納收藏、下載與閱讀紀錄，支援匯入本機 TXT / EPUB 書籍與 Tachiyomi / EhViewer 下載目錄，隨時續看或離線瀏覽。
4. **設定**：頂部「帳號與站點」集中設定 Pixiv / E-Hentai / X / Telegram / FANBOX 登入、外掛管理與代理網路；支援於「外觀」自訂預設啟動頁，並可於「關於」匯出脫敏診斷報告。

<a id="features"></a>

## 功能概覽

| 功能 | 使用體驗 |
| --- | --- |
| 全站條件訂閱 | 支援依欄目+篩選、關鍵字+篩選、標籤、連載章節與原站追蹤更新，視覺化條件建構器支援儲存前即時預覽。 |
| 訂閱資訊流 | 帶真實封面、來源圖示、摘要、來源篩選膠囊與資訊流/網格切換的現代化更新頁，內建「繼續看」快捷列。 |
| 三端統一架構 | Windows、Linux AppImage 與 Android 共用 Rust 核心與響應式介面，支援原生視窗/全螢幕網頁登入。 |
| 跨站搜尋與來源中心 | 依二次元、三次元與媒體類型跨站搜尋，貼上連結或番號直達作品；來源頁提供帳號快捷區與雙按鈕操作。 |
| 閱讀與觀看 | 吃瓜圖文與影片；漫畫捲動、翻頁與雙頁閱讀；影片選集、倍速與續播；小說書籤、標註與朗讀。 |
| 線上遊戲與離線匯出 | 免安裝遊玩 HTML5 與 Flash（Ruffle）網頁遊戲；下載各類作品並支援 CBZ / PDF 匯出。 |
| 榜單、資料與反搜 | 瀏覽本子、裏番與 JAV 榜單及作品資料，支援以圖反搜尋找作品線索。 |
| 翻譯與過濾 | 多端點自動降級翻譯標題、標籤、簡介、內文與評論，優先使用目前語言詞包並依標籤/作者封鎖。 |
| 隱私與加密備份 | 應用程式鎖、無痕模式、封面模糊，以及 AES-256-GCM 加密之書庫/訂閱/工作階段備份還原。 |

## 支援的站點與服務

[查看完整站點清單、排行榜與圖片反搜服務](SITES.md)

**第三方外掛**由各自作者獨立發布與維護，安裝或更新前請自行評估安全性。

<a id="faq"></a>

## 必要限制與常見問題

角色卡與世界書頁面專注於探索、預覽與原格式（PNG / JSON）下載，內建酒館聊天工作台已移除，下載後的檔案可直接匯入 TauriTavern / SillyTavern 等用戶端使用。詳見[角色卡與世界書](SITES.md)。

線上搜尋建議預設關閉。無痕模式會關閉線上建議，並暫停自動檢查訂閱、書庫與更新。

**網站打不開或內容不可用？**

請先檢查網路與代理，再依提示登入、完成年齡確認或站點驗證。部分地區可能需要 VPN 或代理。

**如何保留收藏與進度？**

於「設定 → 備份」匯出或還原備份。包含站點帳號或 Cookie 的備份強制加密。

**如何回報問題？**

請透過 [Issues](https://github.com/makoto1995/pulp-park/issues) 提供版本、平台、站點與重現步驟，並隱藏真實帳號、Cookie、Token 與備份檔案。

[日誌說明](DIAGNOSTICS.md)

## 致謝與專案起源（Inspired by）

本專案衍生並受啟發於 **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**，若想關注上游最新進展或使用原版原生用戶端，歡迎前往原始儲存庫：👉 **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**

---

[AGPL-3.0 · 授權條款](../../../LICENSE) · [第三方聲明](../../licenses/README.md) · [平台說明](PLATFORMS.md) · [原始儲存庫](https://github.com/twobirdsfly/Hentai-Park)
