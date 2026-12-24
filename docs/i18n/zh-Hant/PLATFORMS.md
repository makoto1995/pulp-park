# 平台說明

安裝前先確認目標平台與封裝格式；下載入口見[專案首頁](README.md)與 [GitHub Releases](https://github.com/makoto1995/pulp-park/releases)。

**PulpPark** 基於並受啟發於 **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**，本分支已將 **Windows、Linux 與 Android** 統一收斂至同一套純 Rust + Tauri v2 核心（`clients/web/src-tauri`）與現代響應式介面，三端共用一致的「訂閱 / 書架 / 來源 / 設定」體驗。

<a id="windows"></a>

## Windows（x64）

- **安裝包**：單體可攜 `PulpPark-<version>-windows-x64.exe`（內建 WebView2 承載與獨立站點登入／遊戲視窗），下載即用。系統需安裝 **Microsoft Edge WebView2 執行階段**；若缺少元件或啟動失敗，應用程式會彈出提示說明原因並提供微軟官方下載入口，安裝後重新開啟即可。
- **資料目錄**：預設存放於 `%LOCALAPPDATA%\PulpPark`；若本機已有舊版 `HentaiPark` 資料目錄會自動無損沿用。同目錄建立空檔 `portable.flag` 可切換為可攜模式（資料置於同層 `data/` 目錄），亦可設定環境變數 `PULPPARK_DATA_DIR`。

<a id="linux"></a>

## Linux（x86_64）

- **安裝包**：可攜 `PulpPark-<version>-linux-x86_64.AppImage`（依賴宿主流覽器元件 WebKitGTK 4.1 / GTK3），賦權即可執行：
  ```sh
  chmod +x PulpPark-*-linux-x86_64.AppImage
  ./PulpPark-*-linux-x86_64.AppImage
  ```
- **資料目錄**：預設遵循 XDG 目錄（`$XDG_DATA_HOME/pulp-park` 與 `$XDG_CACHE_HOME/pulp-park`），偵測到舊版 `hentai-park` 目錄時自動無損沿用；支援 `portable.flag` 與 `PULPPARK_DATA_DIR`。
- **建置說明**：見 [Web 與 Tauri 工程說明](../../web/DEVELOPMENT.md)。

<a id="android"></a>

## Android（7.0+）

- **套件名稱與獨立簽名**：採用獨立套件名稱 **`io.pulppark.app`** 與獨立自簽名憑證（`CN=Kann`），可與原版並行安裝互不衝突；後續同憑證版本可直接覆蓋升級保留所有資料。
- **封裝選擇**：
  - `PulpPark-<version>-android-arm64-v8a.apk`：**多數實機推薦**（約 62 MB）；
  - `PulpPark-<version>-android-universal.apk`：包含 `arm64-v8a` + `x86_64`，適合模擬器或未確認架構裝置。
- **站點登入**：內建原生全螢幕 `SiteAuthActivity` 網頁登入，點右上角「完成並同步」於登入頁內直接驗證並同步 Cookie／`localStorage`；若未啟用系統全域代理，請先於「設定 → 網路」填寫代理位址。

<a id="web"></a>

## Web 自行架設

每個執行個體供單一使用者透過桌面或手機瀏覽器存取，可在本機執行或以 Docker 部署。遠端存取需執行個體憑證，建議搭配 HTTPS；部署方式見 [Web 部署說明](../../../clients/web/DEPLOYMENT.md)。各端無自動雲端同步，可透過「設定 → 備份」以加密 `.parkbak` 遷移資料。

## 關於 iOS / macOS 與上游原生用戶端

本分支已移除舊版獨立原生用戶端並聚焦於三端統一 Tauri v2 與自託管 Web。若需使用上游原版 iOS / macOS 或原生端，請造訪原始儲存庫：**[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**。
