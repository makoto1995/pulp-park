[简体中文](../../../README.md) · [繁體中文](../zh-Hant/README.md) · [日本語](../ja/README.md) · [한국어](../ko/README.md) · [English](../en/README.md) · [Español](README.md) · [Русский](../ru/README.md) · [العربية](../ar/README.md)

<p align="center"><img src="../../images/banner.png" alt="PulpPark · 18+" width="100%"></p>

<p align="center"><strong>Cliente unificado de contenido para adultos. Suscripciones, biblioteca, fuentes, lectura y vídeo en un solo lugar.</strong></p>

<p align="center">Doujinshi, anime para adultos, JAV, galerías, vídeos, novelas y juegos con una misma experiencia en Windows, Linux y Android.</p>

<p align="center">
  <a href="https://github.com/makoto1995/pulp-park/releases/latest"><img src="https://img.shields.io/github/v/release/makoto1995/pulp-park?include_prereleases&amp;label=Download&amp;color=C96442" alt="Download"></a>
  <a href="https://github.com/twobirdsfly/Hentai-Park"><img src="https://img.shields.io/badge/Inspired_by-twobirdsfly%2FHentai--Park-4B6BFB" alt="Inspired by twobirdsfly/Hentai-Park"></a>
  <img src="https://img.shields.io/badge/18%2B-Adult_content-C96442" alt="18+">
  <img src="https://img.shields.io/badge/Windows_%7C_Linux_%7C_Android-333333" alt="Windows | Linux | Android">
</p>

<p align="center"><a href="https://github.com/makoto1995/pulp-park/releases">Descargar</a> · <a href="https://github.com/twobirdsfly/Hentai-Park">Repositorio original</a> · <a href="#features">Funciones</a> · <a href="#faq">Preguntas</a> · <a href="https://github.com/makoto1995/pulp-park/issues">Comentarios</a></p>

> **Inspired by [twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**
> Este proyecto es una bifurcación mantenida de forma independiente, inspirada y construida sobre **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**. Todo nuestro reconocimiento al autor original y a sus colaboradores; la licencia AGPL-3.0-only y los avisos de terceros se conservan íntegros.

> **18+** Solo para adultos y donde lo permita la ley local. El contenido procede de sitios externos; este cliente no lo aloja.

## Descarga y plataformas

- **Versión actual**: [v1.0.30](https://github.com/makoto1995/pulp-park/releases/tag/v1.0.30)

Esta bifurcación unifica **Windows, Linux y Android** sobre un único núcleo en Rust puro + Tauri v2 y una interfaz adaptable, ofreciendo el mismo flujo de Suscripciones / Biblioteca / Fuentes / Ajustes en las tres plataformas:

- **Windows (x64)**: Ejecutable portátil `.exe` independiente basado en WebView2, con ventanas nativas de inicio de sesión y juegos; añade un archivo `portable.flag` junto al ejecutable para activar el modo de datos portátil.
- **Linux (x86_64)**: `.AppImage` portátil (WebKitGTK 4.1) compatible con directorios XDG y el modo portátil `portable.flag`.
- **Android (7.0+)**: `.apk` unificado de Tauri v2 autofirmado (compilaciones `arm64-v8a` y universal) con inicio de sesión nativo en WebView a pantalla completa y sincronización de cookies / `localStorage`. Cuenta con firma e identificador independientes (`io.pulppark.app`) para convivir con la app original.
- **iOS (15.0+, experimental — requiere pruebas propias)**: `.ipa` de Tauri v2 sin firmar para instalación lateral (`arm64`), verificado solo en compilación CI sin pruebas en dispositivo real; fírmalo e instálalo tú mismo con AltStore, SideStore, TrollStore o Sideloadly.
- **Web autoalojada**: También puede [alojarse en un servidor propio](../../../clients/web/DEPLOYMENT.md) para uso personal mediante HTTPS o en una red privada de confianza. No hay sincronización automática en la nube; puedes migrar datos con copias cifradas.

[Plataformas e instalación](PLATFORMS.md) · [Guía de desarrollo Web y Tauri](../../web/DEVELOPMENT.md)

## Primeros pasos

1. **Descubrir (inicio predeterminado)**: Explora directamente estantes con miniaturas recomendadas por categoría y cambia en un toque entre Recomendado, Directorio de sitios, Rankings y búsqueda global.
2. **Suscripciones**: Sigue autores, canales, etiquetas o filtros desde cualquier sitio (o importa tu lista de seguidos) en un feed visual de novedades.
3. **Biblioteca**: Reúne favoritos, descargas, historial y tarjetas de Taberna para retomar o ver sin conexión.
4. **Ajustes**: Configura inicios de sesión (Pixiv, E-Hentai, X, Telegram, FANBOX, etc.), plugins y proxy en **Cuentas y sitios**, elige tu página de inicio predeterminada en **Apariencia** y exporta informes de diagnóstico anonimizados en **Acerca de**.

<a id="features"></a>

## Funciones

| Función | Qué ofrece |
| --- | --- |
| Suscripciones condicionales universales | Sigue secciones + filtros, búsquedas + filtros, etiquetas, capítulos en serie, seguidos y canales con un constructor visual y vista previa en directo antes de guardar. |
| Feed de suscripciones visual | Flujo y cuadrícula de novedades con portadas reales, iconos de fuente, resúmenes, filtros rápidos por sitio o no leídos y barra de «Continuar». |
| Arquitectura unificada en 3 plataformas | Windows, Linux AppImage y Android comparten el mismo núcleo en Rust e interfaz adaptable, con inicio de sesión y verificación web nativos. |
| Búsqueda multisitio y centro de fuentes | Filtra por 2D, 3D y tipo de medio; pega enlaces o códigos para abrir obras directamente; panel de acceso rápido y botones claros de Ajustes / Explorar. |
| Leer y ver | Artículos ilustrados y vídeos; cómics con desplazamiento, páginas y doble página; episodios, velocidad y reanudación de vídeo; marcadores, notas y lectura de novelas en voz alta. |
| Juegos en línea y exportación | Juega títulos HTML5 y Flash (Ruffle) sin instalar nada; descarga cómics, vídeos, audio, novelas y recursos de juegos con exportación a CBZ y PDF. |
| Rankings, fichas y búsqueda inversa | Explora rankings y fichas de doujinshi, anime y JAV, o busca posibles obras a partir de una imagen. |
| Traducción y filtros | Traducción con respaldo automático entre múltiples endpoints para títulos, etiquetas, descripciones, textos, subtítulos y comentarios, priorizando diccionarios locales y bloqueos por etiqueta o autor. |
| Privacidad y copias cifradas | Bloqueo de la app, modo incógnito, portadas borrosas y copias cifradas con AES-256-GCM de tu biblioteca, suscripciones y sesiones opcionales. |

## Sitios y servicios compatibles

[Ver todos los sitios, rankings y servicios de búsqueda inversa de imágenes](SITES.md)

Esta bifurcación añade compatibilidad con `e621`, `H-Flash` y `2AdultFlashGames`, además de correcciones continuas en fuentes existentes (novelas e ilustraciones seguidas de Pixiv, feed de seguidos y publicaciones de X, sincronización de sesión de Telegram, vídeo en alta resolución de Rule34Video, etc.).

**Los complementos de terceros** se publican y mantienen de forma independiente por sus autores. Evalúa su seguridad antes de instalarlos o actualizarlos.

<a id="faq"></a>

## Limitaciones y preguntas

La taberna envía los mensajes, el historial, la definición del personaje, tu perfil de rol y las entradas pertinentes del libro de mundo al servicio de IA que elijas. Puede haber cargos. Las conversaciones de incógnito no se guardan automáticamente, pero generar una respuesta sigue enviando este contexto. Consulta [la taberna y los libros de mundo](SITES.md).

Las sugerencias en línea están desactivadas de forma predeterminada. El modo incógnito las desactiva y pausa las comprobaciones automáticas de suscripciones, biblioteca y actualizaciones.

Las opciones de lectura, reproducción, comentarios, suscripciones y descargas dependen de cada sitio. Consulta lo que ofrece cada fuente en la app.

La búsqueda por imagen envía imágenes al servicio elegido y el historial local no está cifrado. Al pegar cookies manualmente las credenciales son visibles; ten cuidado al compartir pantalla.

**¿No puedes abrir un sitio o contenido?**

Comprueba tu conexión y ajustes de proxy, e inicia sesión, confirma tu edad o completa la verificación del sitio según se indique. Algunas regiones pueden requerir VPN o proxy. Las comprobaciones automáticas de fecha de nacimiento usan la fecha fija 1999-12-31 únicamente tras confirmar la mayoría de edad en el dispositivo y nunca leen tu fecha real.

**¿Cómo guardo y migro favoritos, suscripciones y progreso?**

Exporta o restaura copias desde Ajustes → Copia de seguridad. Las copias que incluyan cuentas de sitios o cookies requieren cifrado obligatorio.

**¿Cómo informo de un problema?**

Abre un reporte en [Issues](https://github.com/makoto1995/pulp-park/issues) indicando la versión de la app, plataforma, sitio y pasos para reproducirlo. No incluyas cuentas reales, cookies, tokens, copias de seguridad ni URL firmadas completas.

[Guía de registros](DIAGNOSTICS.md)

## Créditos y origen (Inspired by)

Este repositorio está inspirado y bifurcado a partir de **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**. Sobre la sólida base de su motor de fuentes en Rust y ecosistema de complementos, esta bifurcación se centra en:

- Unificar Windows, Linux AppImage y Android en una sola experiencia Rust puro + Tauri v2;
- Rediseñar el seguimiento diario en torno a Suscripciones / Biblioteca / Fuentes / Ajustes con suscripciones condicionales universales;
- Mejorar de forma continua los inicios de sesión, la reproducción, la fiabilidad de la traducción y el acabado multiplataforma.

Si prefieres los clientes nativos originales o quieres seguir el desarrollo principal, visita el repositorio original: 👉 **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**

---

[AGPL-3.0 · Licencia](../../../LICENSE) · [Avisos de terceros](../../licenses/README.md) · [Plataformas](PLATFORMS.md) · [Repositorio original](https://github.com/twobirdsfly/Hentai-Park)
