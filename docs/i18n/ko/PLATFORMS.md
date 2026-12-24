# 플랫폼 및 설치 안내

다운로드 전에 대상 플랫폼과 패키지 형식을 확인하세요. 다운로드는 [프로젝트 홈](README.md)과 [GitHub Releases](https://github.com/makoto1995/pulp-park/releases)에서 받을 수 있습니다.

**PulpPark**는 **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)** 에서 영감을 받은 독립 포크입니다. **Windows, Linux, Android**를 단일 순수 Rust + Tauri v2 코어(`clients/web/src-tauri`)와 반응형 UI로 통합해 세 플랫폼 모두 동일한 「구독 / 서재 / 소스 / 설정」 경험을 제공합니다.

<a id="windows"></a>

## Windows (x64)

- **패키지**: WebView2 기반 단일 포터블 `PulpPark-<version>-windows-x64.exe`(독립 로그인·게임 창 내장). 별도 설치 없이 바로 실행할 수 있습니다. 시스템에 **Microsoft Edge WebView2 런타임**이 필요하며, 누락되거나 시작에 실패하면 원인을 안내하고 Microsoft 공식 다운로드 링크를 제공합니다.
- **데이터 경로**: 기본 `%LOCALAPPDATA%\PulpPark`(기존 `HentaiPark` 폴더가 있으면 자동으로 이어서 사용). 실행 파일 옆에 빈 `portable.flag`를 두면 포터블 모드(`data/`)로 동작하며 `PULPPARK_DATA_DIR` 환경 변수도 지원합니다.

<a id="linux"></a>

## Linux (x86_64)

- **패키지**: 포터블 `PulpPark-<version>-linux-x86_64.AppImage`(WebKitGTK 4.1 / GTK3):
  ```sh
  chmod +x PulpPark-*-linux-x86_64.AppImage
  ./PulpPark-*-linux-x86_64.AppImage
  ```
- **데이터 경로**: `$XDG_DATA_HOME/pulp-park` 및 `$XDG_CACHE_HOME/pulp-park`(기존 `hentai-park` 폴더 자동 호환). `portable.flag`와 `PULPPARK_DATA_DIR`을 지원합니다.
- **빌드 안내**: [Web 및 Tauri 개발 가이드](../../web/DEVELOPMENT.md)를 참고하세요.

<a id="android"></a>

## Android (7.0+)

- **패키지 ID 및 독립 서명**: 독립 패키지 ID **`io.pulppark.app`** 와 자체 서명 인증서(`CN=Kann`)를 사용해 원본 앱과 함께 설치할 수 있으며, 이후 동일 서명 버전으로 데이터를 유지한 채 덮어쓰기 업데이트가 가능합니다.
- **APK 선택**:
  - `PulpPark-<version>-android-arm64-v8a.apk`: **대부분의 실제 스마트폰 권장**(약 62 MB)
  - `PulpPark-<version>-android-universal.apk`: `arm64-v8a` + `x86_64` 포함(에뮬레이터용)
- **사이트 로그인**: 전체 화면 네이티브 WebView(`SiteAuthActivity`)에서 로그인 후 우측 상단 버튼으로 즉시 검증·동기화합니다. 기기 전체 VPN을 쓰지 않는 경우 「설정 → 네트워크」에서 프록시를 설정하세요.

<a id="web"></a>

## Web 셀프 호스팅

1인용으로 로컬 또는 Docker에서 직접 운영할 수 있습니다. 원격 접속 시 인스턴스 인증 정보가 필요하며 HTTPS를 권장합니다. 자세한 내용은 [Web 배포 안내](../../../clients/web/DEPLOYMENT.md)를 참고하세요. 기기 간 데이터 이전은 「설정 → 백업」의 암호화 `.parkbak` 파일을 사용합니다.

## iOS / macOS 및 원본 네이티브 클라이언트

이 포크는 구형 개별 네이티브 클라이언트를 제거하고 통합 Tauri v2와 셀프 호스팅 Web에 집중합니다. iOS / macOS 또는 원본 네이티브 앱이 필요하다면 **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)** 를 방문해 주세요.
