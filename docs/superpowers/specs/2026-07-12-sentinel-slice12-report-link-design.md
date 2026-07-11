# Sentinel — 슬라이스 12 설계 문서 (알림 다이제스트에 리포트 링크, P2-6)

- **작성일**: 2026-07-12
- **상태**: **구현 완료**(main 병합 대기, PR 예정) — 단위/통합 167/167, 빌드 0/0, E2E 2/2(무영향)
- **브랜치**: `feat/sentinel-slice12-report-link`
- **대상 범위**: `mail.analyze` 다이제스트에 **대시보드 리포트 상세 URL** 한 줄을 덧붙여, 알림 수신자가 전체
  리포트로 바로 이동할 수 있게 한다. 작고 저위험한 슬라이스.

---

## 1. 개요 (What & Why)
슬라이스 2~10이 다이제스트를 Telegram·Discord·Email·Slack로 팬아웃한다. 다이제스트는 요약뿐이라 상세를
보려면 대시보드를 직접 열어야 했다. 이 슬라이스는 `MailModule:DashboardBaseUrl`이 설정되면 다이제스트 끝에
`🔗 리포트: {baseUrl}/report/{reportId}`를 붙인다. 미설정 시 링크 생략(기존 동작 불변).

### 비목표
- 채널별 리치 링크/버튼(플레인 텍스트 한 줄만). 단축 URL. 인증 토큰이 포함된 서명 링크(대시보드 자체 인증에 위임).

## 2. 아키텍처 결정
- **`MailModuleOptions.DashboardBaseUrl`**(문자열, 기본 `""`). **비밀 아님**(URL) → appsettings 가능.
- **`MailDigest.Format`**에 선택 파라미터 `string? reportUrl = null` 추가. 비어있지 않을 때만 마지막 줄로 링크
  덧붙임. 순수 함수 유지, 기존 3-인자 호출과 하위호환.
- **`MailAnalyzeCapability`**: 리포트 저장으로 얻은 `reportId`로 URL 구성 —
  `DashboardBaseUrl`이 공백이면 `null`, 아니면 `{DashboardBaseUrl.TrimEnd('/')}/report/{reportId}`(이중
  슬래시 방지) — `MailDigest.Format`에 전달.
- **신뢰성/보안**: URL의 두 조각(admin 설정 base + 시스템 생성 `reportId`=`mail-…-{GUID}`)은 모두 신뢰 입력.
  신뢰 불가 데이터 없음. 다이제스트는 여전히 플레인 텍스트(parse_mode 없음) — 각 채널의 마크업 무력화(Slack
  `&<>` 이스케이프 등)와 충돌 없음(일반 URL엔 해당 문자가 없음). 링크는 마지막 줄이라 Discord 2000자·Slack
  3900자 상한에서 가장 먼저 잘릴 수 있음(기존 truncation 동작, 이 슬라이스가 도입한 것 아님).

## 3. 데이터 흐름
```
mail.analyze(notify:true, 트리거 충족) → SaveAsync → reportId
  → reportUrl = base 공백? null : "{base.TrimEnd('/')}/report/{reportId}"
  → MailDigest.Format(report, since, until, reportUrl)  → 팬아웃(Telegram·Discord·Email·Slack)
```

## 4. 테스트 (TDD)
- `MailDigestTests`: url 제공 시 `🔗 리포트:` + 정확한 URL 포함; null/""/공백 시 링크 생략(Theory).
- `CrossRunNotifyTests` + `MailNotifyFactory`: `DashboardBaseUrl="http://localhost:5034/"`(끝 슬래시)로 설정 →
  전송된 다이제스트가 이번 실행 `reportId`로 된 **정확한 단일-슬래시** URL을 포함(엔드투엔드 + TrimEnd 가드).

## 5. 범위 (YAGNI) & 이후
- **포함**: 옵션·포맷터·capability 배선 + 위 테스트 + 문서(appsettings 예시 포함).
- **미포함**: 채널별 리치 포맷, 단축, 서명 링크.
- **이후 P2(대형·방향 결정 필요)**: P2-4 LLM 분류, P2-1 데스크톱, P2-5 동적 플러그인, ApexCharts.
