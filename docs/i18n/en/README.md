[简体中文](../../../README.md) · [繁體中文](../zh-Hant/README.md) · [日本語](../ja/README.md) · [한국어](../ko/README.md) · [English](README.md) · [Español](../es/README.md) · [Русский](../ru/README.md) · [العربية](../ar/README.md)

<p align="center"><img src="../../images/banner.png" alt="PulpPark · 18+" width="100%"></p>

<p align="center"><strong>An adult content client. Subscriptions, library, sources, reading and watching in one place.</strong></p>

<p align="center">Doujinshi, hentai anime, JAV, photo galleries, videos, novels and games — unified across Windows, Linux and Android.</p>

<p align="center">
  <a href="https://github.com/makoto1995/pulp-park/releases/latest"><img src="https://img.shields.io/github/v/release/makoto1995/pulp-park?include_prereleases&amp;label=Download&amp;color=C96442" alt="Download"></a>
  <a href="https://github.com/twobirdsfly/Hentai-Park"><img src="https://img.shields.io/badge/Inspired_by-twobirdsfly%2FHentai--Park-4B6BFB" alt="Inspired by twobirdsfly/Hentai-Park"></a>
  <img src="https://img.shields.io/badge/18%2B-Adult_content-C96442" alt="18+">
  <img src="https://img.shields.io/badge/Windows_%7C_Linux_%7C_Android-333333" alt="Windows | Linux | Android">
</p>

<p align="center"><a href="https://github.com/makoto1995/pulp-park/releases">Download</a> · <a href="https://github.com/twobirdsfly/Hentai-Park">Original repo</a> · <a href="#features">Features</a> · <a href="#faq">FAQ</a> · <a href="https://github.com/makoto1995/pulp-park/issues">Feedback</a></p>

> **Inspired by [twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**
> **PulpPark** is inspired by and built upon the original **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)** project. Full credit goes to the original author and contributors; the AGPL-3.0-only license and third-party notices remain intact.

> **18+** Adults only, where permitted by local law. Content comes from third-party sites; the client does not host original content.

## Download and platforms

- **Current release**: [v1.0.23](https://github.com/makoto1995/pulp-park/releases/tag/v1.0.23)

This fork unifies **Windows, Linux, and Android** on a single Pure-Rust + Tauri v2 core and responsive UI, delivering the same Subscriptions / Library / Sources / Settings workflow everywhere:

- **Windows (x64)**: Standalone portable `.exe` powered by WebView2 with native login & game windows; place a `portable.flag` beside the executable for portable data storage.
- **Linux (x86_64)**: Portable `.AppImage` (WebKitGTK 4.1) supporting XDG directories and `portable.flag` portable mode.
- **Android (7.0+)**: Unified self-signed Tauri v2 `.apk` (`arm64-v8a` & universal builds) with native fullscreen WebView login and Cookie / `localStorage` sync. Signed with an independent certificate and application ID (`io.pulppark.app`) so it installs cleanly alongside the original app.
- **iOS (15.0+, Experimental — Self-Test Required)**: Unified Tauri v2 unsigned sideloadable `.ipa` (`arm64`), CI-packaged without on-device testing; self-sign and test via AltStore, SideStore, TrollStore, or Sideloadly.
- **Self-hosted Web**: Can also be [self-hosted](../../../clients/web/DEPLOYMENT.md) for single-user use over HTTPS or a trusted private network.

[Platforms and installation](PLATFORMS.md) · [Web & Tauri engineering guide](../../web/DEVELOPMENT.md)

## Get started

1. **Discover (Default Home)**: Browse recommended thumbnail shelves by category right away, with one-tap switching across Recommended, Site Directory, Rankings, and global search.
2. **Subscriptions**: Follow creators, channels, tags, or filter/search conditions from any site page (or import existing following lists) in a cover-card updates feed.
3. **Library**: Keep favorites, downloads, and reading history together, with local TXT/EPUB and Tachiyomi/EhViewer folder import for instant resume and offline reading.
4. **Settings**: Manage site logins (Pixiv, E-Hentai, X, Telegram, FANBOX, etc.), plugin installations, and network proxy under **Accounts & Sites**, pick your default start page under **Appearance**, and export sanitized diagnostic reports under **About**.

<a id="features"></a>

## Features

| Feature | What you get |
| --- | --- |
| Universal conditional subscriptions | Track feeds + filters, search queries + filters, tags, serialized chapters, and creator posts with a visual condition builder and live match preview. |
| Rich subscription feed | Cover-backed update stream and grid with source avatars, summaries, source filter chips, unread filters, and a quick Continue strip. |
| Unified cross-platform shell | Windows, Linux AppImage and Android share one Rust core and responsive interface, complete with native web login and verification. |
| Cross-site search & Source Hub | Filter by 2D, 3D and media type; paste links or codes to jump directly; quick login spotlight and explicit Settings / Browse controls. |
| Read and watch | Gossip articles and video; scrolling, paged and two-page comics; video episodes, speed and resume; novel bookmarks, notes and read-aloud. |
| Online games & offline export | Play HTML5 and Flash (Ruffle) browser games; download comics, videos, audio, novels and game resources; export CBZ and PDF. |
| Rankings, metadata & reverse search | Browse doujinshi, anime and JAV rankings and work metadata, or find candidate works from an image. |
| Translation & filtering | Multi-endpoint fallback translation for titles, tags, descriptions, text, subtitles and comments, with local dictionaries first and tag/author block rules. |
| Privacy & encrypted backup | App lock, incognito mode, blurred covers, and AES-256-GCM encrypted backups of your library, subscriptions and optional site sessions. |

## Supported sites and services

[View all sites, rankings and reverse image search services](SITES.md)

Includes added support for `e621`, `H-Flash`, and `2AdultFlashGames`, plus fixes across Pixiv followed novels/illustrations, X followed feeds/posts, Telegram session sync, Rule34Video high-res streams, and more.

**Third-party plugins** are published and maintained independently by their authors. Evaluate safety before installing or updating third-party scripts.

<a id="faq"></a>

## Limitations and FAQ

The Character Cards section focuses on browsing, previewing, and downloading original PNG/JSON character cards and lorebooks for external clients such as TauriTavern or SillyTavern (the built-in Tavern chat workbench has been removed). See [Character cards and lorebooks](SITES.md).

Online suggestions are off by default. Incognito mode disables online suggestions and pauses automatic checks for subscriptions, library changes and updates.

Reading, playback, comments, subscriptions and downloads vary by site. Check what the app offers for each site.

Image search sends images to the selected service; local image search history is unencrypted. Passwords and cookies are visible during manual paste sign-in, so take care when sharing your screen.

**A site will not open or content is unavailable?**

Check your network and proxy settings, then sign in, confirm your age or complete site verification as prompted. Some regions may require a VPN or proxy; content and access are controlled by the original site.

**How do I keep favorites, subscriptions and progress?**

Export or restore backups under Settings → Backup. Backups containing site accounts or cookies require encryption.

**How do I report an issue?**

Use [Issues](https://github.com/makoto1995/pulp-park/issues) and include the app version, platform, site and steps to reproduce. Redact accounts, cookies, tokens, backups and full signed URLs.

[Log guide](DIAGNOSTICS.md)

## Credits & Origin (Inspired by)

This repository is inspired by and forked from **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**. Building on the upstream Rust source runtime and plugin ecosystem, this fork focuses on:

- Unifying Windows, Linux AppImage, and Android onto a single Pure-Rust + Tauri v2 experience;
- Redesigning everyday tracking around Subscriptions / Library / Sources / Settings with universal conditional subscriptions;
- Ongoing fixes for site logins, playback, translation reliability, and cross-platform polish.

To follow upstream development or try the original native clients, visit the original repository: 👉 **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**

---

[AGPL-3.0 · License](../../../LICENSE) · [Third-party notices](../../licenses/README.md) · [Platforms](PLATFORMS.md) · [Original repo](https://github.com/twobirdsfly/Hentai-Park)
