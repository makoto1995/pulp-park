[简体中文](../../../README.md) · [繁體中文](../zh-Hant/README.md) · [日本語](../ja/README.md) · [한국어](README.md) · [English](../en/README.md) · [Español](../es/README.md) · [Русский](../ru/README.md) · [العربية](../ar/README.md)

<p align="center"><img src="../../images/banner.png" alt="PulpPark · 18+" width="100%"></p>

<p align="center"><strong>성인 콘텐츠 통합 클라이언트. 구독, 서재, 소스 관리와 감상·독서를 한곳에서.</strong></p>

<p align="center">동인지, 성인 애니메이션, JAV, 화보, 영상, 소설과 게임을 Windows, Linux, Android 세 플랫폼의 통일된 인터페이스로 즐기세요.</p>

<p align="center">
  <a href="https://github.com/makoto1995/pulp-park/releases/latest"><img src="https://img.shields.io/github/v/release/makoto1995/pulp-park?include_prereleases&amp;label=Download&amp;color=C96442" alt="Download"></a>
  <a href="https://github.com/twobirdsfly/Hentai-Park"><img src="https://img.shields.io/badge/Inspired_by-twobirdsfly%2FHentai--Park-4B6BFB" alt="Inspired by twobirdsfly/Hentai-Park"></a>
  <img src="https://img.shields.io/badge/18%2B-Adult_content-C96442" alt="18+">
  <img src="https://img.shields.io/badge/Windows_%7C_Linux_%7C_Android-333333" alt="Windows | Linux | Android">
</p>

<p align="center"><a href="https://github.com/makoto1995/pulp-park/releases">다운로드</a> · <a href="https://github.com/twobirdsfly/Hentai-Park">원본 저장소</a> · <a href="#features">기능</a> · <a href="#faq">FAQ</a> · <a href="https://github.com/makoto1995/pulp-park/issues">문제 제보</a></p>

> **Inspired by [twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**
> 이 프로젝트는 원본 저장소 **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)** 에서 영감을 받아 독립적으로 유지·재설계한 파생 포크입니다. 원작자와 기여자분들께 깊이 감사드리며, AGPL-3.0-only 라이선스와 제3자 고지를 온전히 유지합니다.

> **18+** 현지 법률이 허용하는 성인만 이용할 수 있습니다. 콘텐츠는 외부 사이트에서 제공하며 본 클라이언트는 원본 콘텐츠를 호스팅하지 않습니다.

## 다운로드 및 플랫폼

- **현재 버전**: [v1.0.24](https://github.com/makoto1995/pulp-park/releases/tag/v1.0.24)

이 포크는 **Windows, Linux, Android**를 하나의 순수 Rust + Tauri v2 코어와 반응형 UI로 통합해 세 플랫폼 어디서나 동일한 「구독 / 서재 / 소스 / 설정」 경험을 제공합니다.

- **Windows(x64)**: WebView2 기반 단일 포터블 `.exe`(독립 사이트 로그인·게임 창 내장). 실행 파일 옆에 `portable.flag`를 두면 포터블 데이터 모드로 전환됩니다.
- **Linux(x86_64)**: 포터블 `.AppImage`(WebKitGTK 4.1). 실행 권한만 주면 바로 사용할 수 있으며 XDG 디렉터리와 `portable.flag`를 지원합니다.
- **Android(7.0+)**: 통합 Tauri v2 자체 서명 `.apk`(`arm64-v8a` 및 유니버설 빌드). 네이티브 전체 화면 WebView 로그인과 Cookie / `localStorage` 동기화를 지원하며, 독립된 서명과 패키지 ID(`io.pulppark.app`)를 사용해 원본 앱과 나란히 설치할 수 있습니다.
- **iOS(15.0+, 실험적 · 직접 테스트 필요)**: 통합 Tauri v2 미서명 사이드로드 `.ipa`(`arm64`). CI 빌드만 검증되었으며 실기기 테스트가 없으므로 AltStore / SideStore / TrollStore / Sideloadly 등으로 직접 서명·설치해 테스트해 주세요.
- **Web 셀프 호스팅**: 개인용으로 [직접 호스팅](../../../clients/web/DEPLOYMENT.md)할 수 있습니다. 원격 접속에는 인스턴스 인증 정보가 필요하며 HTTPS를 권장합니다. 기기 간 자동 클라우드 동기화는 없으며 암호화 백업으로 이전할 수 있습니다.

[플랫폼 및 설치 안내](PLATFORMS.md) · [Web 및 Tauri 개발 가이드](../../web/DEVELOPMENT.md)

## 시작하기

1. **발견(기본 홈)**: 앱을 열자마자 분야별 추천 썸네일 선반을 바로 탐색하고, 상단에서 추천·사이트 디렉터리·랭킹과 전체 검색으로 원탭 전환할 수 있습니다.
2. **구독**: 사이트 목록이나 필터 결과에서 조건 구독을 추가하거나 기존 팔로우 목록을 가져와 커버 카드 피드로 새 업데이트를 모아 봅니다.
3. **서재**: 즐겨찾기, 다운로드, 감상 기록, 선술집 캐릭터 카드를 한곳에서 이어보기·오프라인 감상합니다.
4. **설정**: 상단 **계정 및 사이트**에서 Pixiv·E-Hentai·X·Telegram·FANBOX 로그인, 플러그인 관리, 프록시를 한 번에 설정하고, **외관**에서 기본 시작 페이지를 바꾸거나 **정보**에서 익명화 진단 리포트를 내보낼 수 있습니다.

<a id="features"></a>

## 주요 기능

| 기능 | 사용 경험 |
| --- | --- |
| 전체 사이트 조건 구독 | 피드+필터, 검색어+필터, 태그, 연재 작품, 원본 팔로우와 채널 업데이트 추적. 저장 전 실시간 매칭 미리보기를 제공하는 시각적 조건 빌더 포함. |
| 풍부한 구독 피드 | 실제 표지, 소스 아이콘, 작가 요약, 소스 필터 칩, 안 읽음 필터, 「이어 보기」 바를 갖춘 피드 및 그리드 보기. |
| 3대 플랫폼 통합 아키텍처 | Windows, Linux AppImage, Android가 동일한 Rust 코어와 반응형 UI를 공유하며 네이티브 창/전체 화면 웹 로그인 및 인증을 지원합니다. |
| 통합 검색과 소스 허브 | 2D·3D 및 미디어 유형별 교차 검색, 링크·품번 바로 열기, 빠른 로그인 영역과 명확한 설정/탐색 버튼 제공. |
| 읽기와 감상 | 이미지 기사와 영상, 만화 스크롤·페이지·양면 보기, 영상 회차·배속·이어 보기, 소설 책갈피·주석·읽어주기. |
| 온라인 게임과 오프라인 내보내기 | 설치 없이 HTML5 및 Flash(Ruffle) 웹 게임을 플레이하고 만화·영상·음성·소설·게임 리소스를 다운로드하며 CBZ / PDF 내보내기를 지원합니다. |
| 순위, 메타데이터와 역검색 | 동인지, 성인 애니메이션, JAV 순위와 작품 정보를 탐색하고 이미지로 후보 작품을 찾을 수 있습니다. |
| 번역과 필터 | 제목, 태그, 소개, 본문, 자막, 댓글에 다중 엔드포인트 자동 폴백 번역을 적용하며 현재 언어 사전 우선 및 태그/작가 차단 규칙을 지원합니다. |
| 개인정보와 암호화 백업 | 앱 잠금, 시크릿 모드, 표지 흐림, AES-256-GCM 기반 서재·구독·세션 암호화 백업 및 복원. |

## 지원 사이트 및 서비스

[전체 사이트, 순위 및 이미지 역검색 서비스 보기](SITES.md)

이 포크에서는 `e621`, `H-Flash`, `2AdultFlashGames` 등의 사이트 지원을 추가했으며 Pixiv 팔로우 소설/일러스트, X 팔로잉 피드·게시물 상세, Telegram 세션 동기화, Rule34Video 고화질 스트림 등 기존 소스를 지속적으로 개선하고 있습니다.

**서드파티 플러그인**은 각 작성자가 독립적으로 배포하고 관리합니다. 설치나 업데이트 전에 안전성을 직접 평가하세요.

<a id="faq"></a>

## 제한 사항 및 FAQ

선술집은 메시지, 대화 기록, 캐릭터 설정, 페르소나 및 일치하는 세계관 책 항목을 선택한 AI 서비스로 전송하며 요금이 발생할 수 있습니다. 시크릿 대화는 자동 저장되지 않지만 응답 생성 시에는 동일한 컨텍스트가 전송됩니다. [선술집과 세계관 책](SITES.md)

온라인 검색 제안은 기본적으로 꺼져 있습니다. 시크릿 모드에서는 온라인 제안을 비활성화하고 구독·서재·업데이트 자동 확인을 일시 중지합니다.

읽기, 재생, 댓글, 구독과 다운로드 지원은 사이트마다 다르므로 앱 내 표시를 확인하세요.

이미지 검색은 선택한 서비스로 이미지를 전송하며 로컬 검색 기록은 암호화되지 않습니다. 수동으로 Cookie를 붙여 넣을 때 인증 정보가 화면에 표시되므로 화면 공유 시 주의하세요.

**사이트나 콘텐츠가 열리지 않나요?**

네트워크와 프록시 설정을 확인한 뒤 안내에 따라 로그인, 연령 확인 또는 사이트 인증을 완료하세요. 지역에 따라 VPN이나 프록시가 필요할 수 있습니다. 자동 생일 확인은 기기에서 성인 확인을 마친 경우에만 고정 날짜 1999-12-31을 사용하며 실제 생일은 읽지 않습니다.

**즐겨찾기, 구독과 진행 상황을 보관·이전하려면?**

「설정 → 백업」에서 백업 파일을 내보내거나 복원할 수 있습니다. 사이트 계정이나 Cookie가 포함된 백업은 반드시 암호화해야 합니다.

**문제를 제보하려면?**

[Issues](https://github.com/makoto1995/pulp-park/issues)에 앱 버전, 플랫폼, 사이트 이름과 재현 단계를 남겨 주세요. 실제 계정, Cookie, Token, 백업 파일이나 서명 URL 전체는 첨부하지 마세요.

[로그 안내](DIAGNOSTICS.md)

## 감사 및 기원 (Inspired by)

이 저장소는 **[twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)** 에서 영감을 받아 포크·발전시킨 프로젝트입니다. 원본 프로젝트의 탄탄한 Rust 소스 런타임과 플러그인 생태계를 기반으로 다음 방향에 집중하고 있습니다.

- Windows, Linux AppImage, Android 3개 플랫폼을 단일 순수 Rust + Tauri v2 경험으로 통합
- 일상적인 새 글 추적에 맞춘 「구독 / 서재 / 소스 / 설정」 워크플로우와 전 사이트 공통 조건 구독 재설계
- 사이트 로그인, 재생, 번역 안정성 및 크로스 플랫폼 사용성 지속 개선

원본 네이티브 클라이언트를 선호하거나 업스트림 최신 소식을 확인하고 싶다면 원본 저장소를 방문해 주세요: 👉 **[https://github.com/twobirdsfly/Hentai-Park](https://github.com/twobirdsfly/Hentai-Park)**

---

[AGPL-3.0 · 라이선스](../../../LICENSE) · [제3자 고지](../../licenses/README.md) · [플랫폼](PLATFORMS.md) · [원본 저장소](https://github.com/twobirdsfly/Hentai-Park)
