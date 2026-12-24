# Platforms and Installation

Check your target platform and package type before downloading. See the [project README](README.md) and [GitHub Releases](https://github.com/makoto1995/pulp-park/releases).

**PulpPark** is inspired by and forked from **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**. This fork unifies **Windows, Linux, and Android** onto a single Pure-Rust + Tauri v2 core (`clients/web/src-tauri`) and responsive UI, delivering the same Subscriptions / Library / Sources / Settings workflow across all three platforms.

<a id="windows"></a>

## Windows (x64)

- **Package**: Standalone portable `PulpPark-<version>-windows-x64.exe` powered by WebView2 with dedicated site sign-in and game windows. Download and run directly—no separate Node.js runtime required. Requires **Microsoft Edge WebView2 Runtime** on the system; if it is missing or fails to start, PulpPark shows a native dialog explaining the reason with an official Microsoft download link.
- **Data directory**: Stored in `%LOCALAPPDATA%\PulpPark` by default (automatically reusing an existing legacy `%LOCALAPPDATA%\HentaiPark` folder if present). Place an empty `portable.flag` beside the `.exe` for portable `data/` storage, or set `PULPPARK_DATA_DIR`.

<a id="linux"></a>

## Linux (x86_64)

- **Package**: Portable `PulpPark-<version>-linux-x86_64.AppImage` (using host WebKitGTK 4.1 / GTK3):
  ```sh
  chmod +x PulpPark-*-linux-x86_64.AppImage
  ./PulpPark-*-linux-x86_64.AppImage
  ```
- **Data directory**: Uses `$XDG_DATA_HOME/pulp-park` and `$XDG_CACHE_HOME/pulp-park` (reusing legacy `hentai-park` directories if present). Supports `portable.flag` and `PULPPARK_DATA_DIR`.
- **Build guide**: See [Web & Tauri Engineering Guide](../../web/DEVELOPMENT.md).

<a id="android"></a>

## Android (7.0+)

- **Package ID & independent signing**: Uses application ID **`io.pulppark.app`** and an independent self-signed certificate (`CN=Kann`), allowing clean side-by-side installation alongside the upstream app and in-place upgrades across PulpPark releases.
- **APK variants**:
  - `PulpPark-<version>-android-arm64-v8a.apk`: **Recommended for most phones** (~62 MB);
  - `PulpPark-<version>-android-universal.apk`: Includes `arm64-v8a` + `x86_64` for emulators or mixed devices.
- **Site sign-in & network**: Native fullscreen `SiteAuthActivity` verifies credentials directly when tapping Done & Sync and shows inline feedback on errors. If you do not use a system-wide VPN, configure your proxy under Settings → Network.
- **Network security**: Cleartext HTTP is restricted strictly to loopback (`127.0.0.1` / `localhost`) for the embedded Rust core; all external site requests enforce HTTPS and TLS certificate verification.

<a id="web"></a>

## Self-Hosted Web

Run locally or via Docker for single-user browser access across desktop and mobile. Remote access requires an instance credential and HTTPS is recommended. See [Web Deployment](../../../clients/web/DEPLOYMENT.md). Devices do not cloud-sync automatically; export encrypted `.parkbak` backups under Settings → Backup to migrate data.

## iOS / macOS & Upstream Native Clients

This fork retired the legacy standalone native clients to focus on the unified Tauri v2 experience and self-hosted Web. If you need upstream iOS, macOS, or legacy native clients, please visit **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**.
