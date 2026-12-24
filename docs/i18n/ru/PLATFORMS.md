# Платформы и установка

Перед загрузкой выберите нужную платформу и сборку. Ссылки на релизы доступны на [главной странице](README.md) и в [GitHub Releases](https://github.com/makoto1995/pulp-park/releases).

**PulpPark** вдохновлён и ответвлён от **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**. Этот форк объединяет **Windows, Linux и Android** на едином ядре Pure-Rust + Tauri v2 (`clients/web/src-tauri`) с общим интерфейсом «Подписки / Библиотека / Источники / Настройки».

<a id="windows"></a>

## Windows (x64)

- **Сборка**: автономный переносной `PulpPark-<version>-windows-x64.exe` на базе WebView2 с нативными окнами входа на сайты и игр. Для работы требуется **Microsoft Edge WebView2 Runtime**; при его отсутствии или сбое запуска PulpPark показывает системное уведомление с причиной и официальной ссылкой на загрузку Microsoft.
- **Каталог данных**: по умолчанию `%LOCALAPPDATA%\PulpPark` (при наличии старой папки `HentaiPark` данные подхватываются автоматически). Создайте пустой файл `portable.flag` рядом с `.exe` для портативного режима (`data/`) или задайте `PULPPARK_DATA_DIR`.

<a id="linux"></a>

## Linux (x86_64)

- **Сборка**: переносной `PulpPark-<version>-linux-x86_64.AppImage` (WebKitGTK 4.1 / GTK3):
  ```sh
  chmod +x PulpPark-*-linux-x86_64.AppImage
  ./PulpPark-*-linux-x86_64.AppImage
  ```
- **Каталог данных**: `$XDG_DATA_HOME/pulp-park` и `$XDG_CACHE_HOME/pulp-park` (с автоматическим сохранением прежнего каталога `hentai-park`), плюс `portable.flag` и `PULPPARK_DATA_DIR`.
- **Сборка из исходников**: см. [Руководство по Web и Tauri](../../web/DEVELOPMENT.md).

<a id="android"></a>

## Android (7.0+)

- **Идентификатор и подпись**: используется отдельный пакет **`io.pulppark.app`** и независимый сертификат (`CN=Kann`), поэтому приложение устанавливается параллельно с оригиналом и обновляется поверх с сохранением данных.
- **Варианты APK**:
  - `PulpPark-<version>-android-arm64-v8a.apk`: **рекомендуется для большинства смартфонов** (~62 МБ);
  - `PulpPark-<version>-android-universal.apk`: `arm64-v8a` + `x86_64` (для эмуляторов и прочих устройств).
- **Вход на сайты**: встроенный полноэкранный WebView (`SiteAuthActivity`) проверяет и синхронизирует сессию прямо перед закрытием окна, показывая понятные сообщения об ошибках при проблемах с входом или прокси.

<a id="web"></a>

## Самостоятельная веб-версия (Self-Hosted)

Подходит для личного запуска локально или в Docker. Для удалённого доступа требуются учётные данные экземпляра и рекомендуется HTTPS; см. [Развёртывание Web](../../../clients/web/DEPLOYMENT.md). Для переноса между устройствами используйте зашифрованные копии `.parkbak` в разделе «Настройки → Резервное копирование».

## О версиях iOS / macOS и оригинальных клиентах

В этом форке удалены устаревшие отдельные нативные клиенты в пользу единого клиента на Tauri v2 и веб-версии. Если вам нужны iOS, macOS или оригинальные нативные клиенты, перейдите в исходный репозиторий: **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**.
