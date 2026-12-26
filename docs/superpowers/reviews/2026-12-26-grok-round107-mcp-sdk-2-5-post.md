# 라운드107 — MCP SDK 2.5.0 이 경계가 기대는 동작을 바꾸는가 (1축 · 구현 후)

- **날짜**: 2026-12-26
- **축**: 단 하나 — **"MCP SDK 2.3.1 → 2.5.0 이 툴 인자 검증 · 승인(elicitation) · stdout 청정이 기대는 동작을 바꾸는가"**
- **대상**: PR #122 (`@modelcontextprotocol/server` · `core` 2.5.0 · 새로 들어오는 `@opentelemetry/api` 1.9.1)
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `4b7b6187-7db8-47ca-ad35-b38061df240c` · 두 버전을 설치한 트리에
  같은 스크립트를 한 번씩
- **기준선**: 2.5.0 에서 unit 2077 passed · 8 skipped, integration 96 passed(로컬), CI 다섯 잡 초록. `npm audit` 0건.

## 판정

> `VERDICT: the upgrade is safe for our boundaries — YES`

**두 버전에서 결과가 갈린 입력이 하나도 없다.**

## 두 트리에서 같았던 것

| 입력 | 핸들러 | 결과 |
|---|---|---|
| 여분 키 · 틀린 타입 | 안 돎 | `Input validation error` |
| elicitation `decline` · `cancel` | — | 승인 아님 |
| `accept` + `content: {}` · 모르는 `grant` · `action: "approve"` | — | SDK 가 던진다 → 승인 아님 |
| 응답 없음(타임아웃) · 클라이언트가 elicitation 미지원 | — | 던진다 → 승인 아님 |
| `accept` + `content` 없음 | — | 1회 승인. `approver.test.ts` 가 "모르면 좁은 쪽" 으로 고정한 동작이다 |

stdio 전송은 JSON-RPC 줄만 냈고 `process.stdout` 은 0바이트였다.

## OpenTelemetry — 저자가 실행으로 닫았다

2.5.0 은 `openTelemetry: true` 일 때만 계측을 붙인다. Grok 은 이것을 **소스로만** 봤다(프로브가 SDK 쪽 `@opentelemetry/api` 를
못 찾았다). 저자가 SDK 가 쓰는 바로 그 사본에 전역 TracerProvider 를 물리고 `SECRET_rm` 을 인자로 불렀다:

    기본값(우리 쓰임)       span 0개
    openTelemetry: true    span 6개 · 어느 속성에도 SECRET_rm 없음     ← 프로브가 실제로 잡는다는 양성 대조

⚠ 그 옵션을 켜면 툴 이름과 세션 id 가 나간다. **켜려면 라운드를 하나 더 둔다.**

## 라운드88 과 달라 보이는 것

라운드88 Z1 은 "strict 객체가 자기 소유 `__proto__` 를 거부한다" 였는데, 여기서는 `{"cmd":"a","__proto__":{…}}` 를 보내면
**핸들러가 돈다.** 88 은 zod 를 직접 불렀고 여기는 stdio 전송을 거친 것이다. 옛 · 새 SDK 가 같고, Grok 의 프로브에서
`Object.prototype` 은 오염되지 않았다. 상향이 만든 차이가 아니다.

반박한 항목은 없다.
