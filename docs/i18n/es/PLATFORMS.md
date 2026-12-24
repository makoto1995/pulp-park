# Plataformas e instalación

Comprueba tu plataforma y tipo de paquete antes de descargar. Consulta la [página principal](README.md) y [GitHub Releases](https://github.com/makoto1995/pulp-park/releases).

**PulpPark** está inspirado y bifurcado de **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**. Unifica **Windows, Linux y Android** sobre un único núcleo en Rust puro + Tauri v2 (`clients/web/src-tauri`) e interfaz adaptable, compartiendo el flujo de Suscripciones / Biblioteca / Fuentes / Ajustes en las tres plataformas.

<a id="windows"></a>

## Windows (x64)

- **Paquete**: Ejecutable portátil independiente `PulpPark-<version>-windows-x64.exe` basado en WebView2, con ventanas nativas de inicio de sesión y juegos. Requiere **Microsoft Edge WebView2 Runtime** en el sistema; si falta o no puede iniciarse, PulpPark muestra un aviso con el motivo y el enlace oficial de descarga de Microsoft.
- **Directorio de datos**: `%LOCALAPPDATA%\PulpPark` por defecto (reutiliza automáticamente una carpeta previa `HentaiPark` si existe). Coloca un archivo vacío `portable.flag` junto al `.exe` para modo portátil (`data/`), o define `PULPPARK_DATA_DIR`.

<a id="linux"></a>

## Linux (x86_64)

- **Paquete**: `PulpPark-<version>-linux-x86_64.AppImage` portátil (WebKitGTK 4.1 / GTK3):
  ```sh
  chmod +x PulpPark-*-linux-x86_64.AppImage
  ./PulpPark-*-linux-x86_64.AppImage
  ```
- **Directorio de datos**: `$XDG_DATA_HOME/pulp-park` y `$XDG_CACHE_HOME/pulp-park` (compatible con carpetas previas `hentai-park`), además de `portable.flag` y `PULPPARK_DATA_DIR`.
- **Compilación**: Consulta la [Guía de desarrollo Web y Tauri](../../web/DEVELOPMENT.md).

<a id="android"></a>

## Android (7.0+)

- **Identificador y firma independientes**: Usa **`io.pulppark.app`** y certificado autofirmado independiente (`CN=Kann`), lo que permite convivir con la app original y actualizar conservando tus datos.
- **Variantes de APK**:
  - `PulpPark-<version>-android-arm64-v8a.apk`: **Recomendado para la mayoría de teléfonos** (~62 MB);
  - `PulpPark-<version>-android-universal.apk`: Incluye `arm64-v8a` + `x86_64` (ideal para emuladores).
- **Inicio de sesión en sitios**: `SiteAuthActivity` abre un WebView nativo a pantalla completa y valida la cuenta antes de cerrarse, mostrando mensajes claros si falta iniciar sesión o falla el proxy.

<a id="web"></a>

## Web autoalojada

Puede ejecutarse en local o con Docker para un solo usuario. El acceso remoto requiere credencial de instancia y se recomienda HTTPS. Consulta [Despliegue Web](../../../clients/web/DEPLOYMENT.md). Para migrar entre dispositivos usa copias cifradas `.parkbak` en Ajustes → Copia de seguridad.

## Sobre iOS / macOS y clientes nativos originales

Esta bifurcación retiró los antiguos clientes nativos independientes para centrarse en Tauri v2 unificado y Web autoalojada. Si necesitas iOS, macOS o los clientes nativos originales, visita **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**.
