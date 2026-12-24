# 対応環境とインストール

ダウンロード前に対象プラットフォームとパッケージ種別をご確認ください。配布ページは[プロジェクト概要](README.md)および [GitHub Releases](https://github.com/makoto1995/pulp-park/releases) を参照してください。

**PulpPark** は **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)** に着想を得た派生フォークです。**Windows・Linux・Android** を単一の純 Rust + Tauri v2 コア（`clients/web/src-tauri`）と共通 UI に統合し、3 プラットフォームで一貫した「購読 / 本棚 / ソース / 設定」体験を提供します。

<a id="windows"></a>

## Windows（x64）

- **パッケージ**：WebView2 ベースの単体ポータブル `PulpPark-<version>-windows-x64.exe`（独立したログイン・ゲームウィンドウ内蔵）。そのまま起動できます。システムに **Microsoft Edge WebView2 ランタイム**が必要です。未インストールまたは起動失敗時は理由を案内し、Microsoft 公式のダウンロードリンクを提示します。
- **データ保存先**：既定では `%LOCALAPPDATA%\PulpPark`（既存の旧 `HentaiPark` フォルダがある場合は自動で引き継ぎます）。実行ファイルと同じフォルダに空の `portable.flag` を置くとポータブルモード（`data/`）で動作します。`PULPPARK_DATA_DIR` も指定可能です。

<a id="linux"></a>

## Linux（x86_64）

- **パッケージ**：ポータブル `PulpPark-<version>-linux-x86_64.AppImage`（WebKitGTK 4.1 / GTK3 利用）：
  ```sh
  chmod +x PulpPark-*-linux-x86_64.AppImage
  ./PulpPark-*-linux-x86_64.AppImage
  ```
- **データ保存先**：`$XDG_DATA_HOME/pulp-park` と `$XDG_CACHE_HOME/pulp-park`（旧 `hentai-park` があれば自動引き継ぎ）。`portable.flag` および `PULPPARK_DATA_DIR` に対応します。
- **ビルド手順**：[Web・Tauri 開発ガイド](../../web/DEVELOPMENT.md) を参照してください。

<a id="android"></a>

## Android（7.0+）

- **パッケージ ID と独自署名**：独立したパッケージ ID **`io.pulppark.app`** と独自リリース署名（`CN=Kann`）を採用しており、オリジナル版と共存インストール可能です。同一署名の更新版はデータを保持したまま上書きできます。
- **APK の選び方**：
  - `PulpPark-<version>-android-arm64-v8a.apk`：**ほとんどの実機におすすめ**（約 62 MB）
  - `PulpPark-<version>-android-universal.apk`：`arm64-v8a` + `x86_64` 同梱（エミュレーター向け）
- **サイトログイン**：全画面 WebView（`SiteAuthActivity`）でログインし、右上のボタンでその場で認証・同期します。システム全体の VPN を使わない場合は「設定 → ネットワーク」でプロキシを設定してください。

<a id="web"></a>

## セルフホスト Web

個人利用向けにローカルまたは Docker で稼働できます。リモート接続には認証情報が必要で、HTTPS の利用を推奨します。詳細は [Web デプロイ手順](../../../clients/web/DEPLOYMENT.md) を参照してください。端末間移行は「設定 → バックアップ」の暗号化 `.parkbak` を利用します。

## iOS / macOS および元リポジトリのネイティブ版について

本フォークでは旧個別ネイティブクライアントを廃止し、Tauri v2 統合版とセルフホスト Web に専念しています。iOS / macOS や元祖ネイティブ版が必要な場合は **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)** をご覧ください。
