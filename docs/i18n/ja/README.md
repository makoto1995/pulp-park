[简体中文](../../../README.md) · [繁體中文](../zh-Hant/README.md) · [日本語](README.md) · [한국어](../ko/README.md) · [English](../en/README.md) · [Español](../es/README.md) · [Русский](../ru/README.md) · [العربية](../ar/README.md)

<p align="center"><img src="../../images/banner.png" alt="PulpPark · 18+" width="100%"></p>

<p align="center"><strong>成人向けコンテンツ統合クライアント。購読、本棚、ソース管理から閲覧・視聴までひとつに。</strong></p>

<p align="center">同人誌、成人アニメ、JAV、写真集、動画、小説、ゲームを横断して楽しめ、Windows・Linux・Android で統一された操作体験を提供します。</p>

<p align="center">
  <a href="https://github.com/makoto1995/pulp-park/releases/latest"><img src="https://img.shields.io/github/v/release/makoto1995/pulp-park?include_prereleases&amp;label=Download&amp;color=C96442" alt="Download"></a>
  <a href="https://github.com/twobirdsfly/Hentai-Park"><img src="https://img.shields.io/badge/Inspired_by-twobirdsfly%2FHentai--Park-4B6BFB" alt="Inspired by twobirdsfly/Hentai-Park"></a>
  <img src="https://img.shields.io/badge/18%2B-Adult_content-C96442" alt="18+">
  <img src="https://img.shields.io/badge/Windows_%7C_Linux_%7C_Android-333333" alt="Windows | Linux | Android">
</p>

<p align="center"><a href="https://github.com/makoto1995/pulp-park/releases">ダウンロード</a> · <a href="https://github.com/twobirdsfly/Hentai-Park">元リポジトリ</a> · <a href="#features">機能</a> · <a href="#faq">FAQ</a> · <a href="https://github.com/makoto1995/pulp-park/issues">フィードバック</a></p>

> **Inspired by [twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**
> 本プロジェクトは、元リポジトリ **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)** に着想を得て独自に保守・再構築している派生フォークです。原作者とコントリビューターの皆様に心より感謝申し上げます。AGPL-3.0-only ライセンスおよびサードパーティ表記はそのまま保持しています。

> **18+** 現地の法律で認められる成人のみ利用できます。コンテンツは第三者サイトから取得し、本クライアントは配信元のコンテンツをホストしません。

## ダウンロードと対応環境

- **最新バージョン**：[v1.0.27](https://github.com/makoto1995/pulp-park/releases/tag/v1.0.27)

本フォークでは **Windows・Linux・Android** を単一の純 Rust + Tauri v2 コアとレスポンシブ UI に統合し、3 プラットフォーム共通の「購読 / 本棚 / ソース / 設定」ワークフローを提供します：

- **Windows（x64）**：WebView2 ベースの単体ポータブル `.exe`（独立したログイン・ゲームウィンドウを内蔵）。実行ファイル横に `portable.flag` を置くとポータブルデータモードで動作します。
- **Linux（x86_64）**：ポータブル `.AppImage`（WebKitGTK 4.1）。実行権限を付与するだけですぐ起動でき、XDG ディレクトリと `portable.flag` に対応します。
- **Android（7.0+）**：Tauri v2 統合型の独自署名 `.apk`（実機向け `arm64-v8a` とユニバーサル版）。ネイティブ全画面 WebView ログインと Cookie / `localStorage` 同期を備え、独立した署名とパッケージ ID（`io.pulppark.app`）によりオリジナル版と共存インストールできます。
- **iOS（15.0+・実験的・各自でテスト必要）**：Tauri v2 統合型の未署名サイドロード用 `.ipa`（`arm64`）。CI ビルドのみ確認済みで実機テスト未実施のため、AltStore / SideStore / TrollStore / Sideloadly 等で各自署名・導入のうえお試しください。
- **セルフホスト Web**：個人利用向けに[セルフホスト](../../../clients/web/DEPLOYMENT.md)も可能です。リモートアクセスにはインスタンス認証情報が必要で、HTTPS の利用を推奨します。端末間の自動クラウド同期はなく、暗号化バックアップで移行します。

[対応環境とインストール](PLATFORMS.md) · [Web・Tauri 開発ガイド](../../web/DEVELOPMENT.md)

## はじめ方

1. **発見（既定ホーム）**：起動直後からジャンル別のサムネイルおすすめ棚を一覧でき、上部から「おすすめ・サイト一覧・ランキング」や全体検索へワンタップで切り替えられます。
2. **購読**：任意のサイトや絞り込み画面から条件購読を追加したり、元サイトのフォロー一覧を取り込んでカバー付きカードで新着をまとめて確認できます。
3. **本棚**：お気に入り・ダウンロード・閲覧履歴・酒場キャラカードを一括管理し、続きから視聴・オフライン閲覧できます。
4. **設定**：最上部の「アカウントとサイト」で Pixiv・E-Hentai・X・Telegram・FANBOX のログイン、プラグイン管理、プロキシをまとめて設定可能。外観から既定の起動ページ変更や、アプリ情報からの匿名化診断ログ出力にも対応しています。

<a id="features"></a>

## 主な機能

| 機能 | できること |
| --- | --- |
| 全サイト条件購読 | カテゴリ＋絞り込み、キーワード＋絞り込み、タグ、連載作品、元サイトのフォローやチャンネルを追跡。保存前にリアルタイムで一致結果をプレビューできる条件ビルダーを搭載。 |
| リッチ購読フィード | 実際の表紙、サイトアイコン、作者要約、サイト絞り込みチップ、未読フィルター、「続きから」バーを備えたモダンなフィード／グリッド表示。 |
| 3 プラットフォーム統一構成 | Windows、Linux AppImage、Android が単一の Rust コアと UI を共有し、ネイティブウィンドウ／全画面 WebView でのログイン・認証に対応。 |
| 横断検索とソースハブ | 二次元・三次元やメディア種別で横断検索し、URL や品番の貼り付けで直接開けます。クイックログインエリアと分かりやすい設定／閲覧ボタンを用意。 |
| 読む・観る | 画像付き記事と動画、漫画のスクロール／ページ送り／見開き、動画のエピソード選択・倍速・続き再生、小説のしおり・注釈・読み上げに対応。 |
| オンラインゲームと書き出し | インストール不要で HTML5・Flash（Ruffle）ブラウザゲームをプレイ可能。漫画・動画・音声・小説・ゲームリソースをダウンロードし、CBZ / PDF 出力にも対応。 |
| ランキング・資料・画像検索 | 同人誌・成人アニメ・JAV のランキングや作品資料の閲覧、画像を使った逆引き検索に対応。 |
| 翻訳とフィルター | タイトル・タグ・説明・本文・字幕・コメントを複数エンドポイント自動フォールバックで翻訳。ローカル辞書優先とタグ／作者ごとの非表示ルールに対応。 |
| プライバシーと暗号化バックアップ | アプリロック、シークレットモード、表紙ぼかし、AES-256-GCM による書庫・購読・セッションの暗号化バックアップと復元。 |

## 対応サイトとサービス

[対応サイト一覧・ランキング・画像検索サービスを見る](SITES.md)

本フォークでは `e621`、`H-Flash`、`2AdultFlashGames` などのサイト対応を追加し、既存ソース（Pixiv フォロー新着の小説・イラスト、X フォロー中フィードと投稿詳細、Telegram ログイン同期、Rule34Video 高画質ストリーム等）の修正も継続しています。

**サードパーティ製プラグイン**は各作者が独自に公開・保守しています。インストールや更新の前に安全性を各自ご確認ください。

<a id="faq"></a>

## 制限と FAQ

酒場では、メッセージ、会話履歴、キャラクター設定、ペルソナ、条件に一致した世界設定集を指定の AI サービスへ送信します。利用料が発生する場合があります。シークレット会話は自動保存されませんが、返信生成時にはこれらの情報が送信されます。[酒場と世界設定集](SITES.md)

オンライン検索候補は初期設定でオフです。シークレットモードではオンライン候補を無効にし、購読・書庫・更新の自動チェックを一時停止します。

閲覧、再生、コメント、購読、ダウンロードの対応範囲はサイトごとに異なります。アプリ内の表示をご確認ください。

画像検索は選択したサービスに画像を送信します。端末内の画像検索履歴は暗号化されません。手動で Cookie を貼り付ける際は認証情報が表示されるため、画面共有にご注意ください。

**サイトやコンテンツが開けない場合は？**

ネットワークとプロキシ設定を確認し、案内に従ってログイン・年齢確認・サイト認証を行ってください。地域によって VPN やプロキシが必要になる場合があります。対応する誕生日確認は端末内で成人確認済みの場合に限り固定日付 1999-12-31 を使用し、実際の誕生日は読み取りません。

**お気に入り・購読・進捗を移行するには？**

「設定 → バックアップ」からバックアップファイルを書き出し・復元できます。サイトアカウントや Cookie を含むバックアップは暗号化が必須です。

**問題を報告するには？**

[Issues](https://github.com/makoto1995/pulp-park/issues) にアプリバージョン、プラットフォーム、サイト名、再現手順を記載してください。アカウント情報、Cookie、Token、バックアップファイル、署名付き URL は含めないでください。

[ログガイド](DIAGNOSTICS.md)

## 謝辞と起源（Inspired by）

本リポジトリは **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)** に着想を得てフォーク・発展させたプロジェクトです。元プロジェクトの優れた Rust ソースランタイムとプラグイン基盤を土台に、以下の点に注力しています：

- Windows・Linux AppImage・Android の 3 プラットフォームを単一の純 Rust + Tauri v2 体験へ統一
- 日常の巡回に合わせた「購読 / 本棚 / ソース / 設定」UI と全サイト共通の条件購読ワークフローへの再設計
- 各サイトのログイン・再生・翻訳の安定性およびクロスプラットフォーム細部の継続改善

元祖ネイティブクライアントをお求めの方や上流の最新動向を確認したい方は、ぜひ元リポジトリをご覧ください：👉 **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**

---

[AGPL-3.0 · ライセンス](../../../LICENSE) · [第三者表記](../../licenses/README.md) · [対応環境](PLATFORMS.md) · [元リポジトリ](https://github.com/twobirdsfly/Hentai-Park)
