# 라운드61 — 전면 감사 1/5: 백로그·문서 주장 ↔ 코드 전면 대조

- **대상**: `backlog.md` 의 **열린 항목 전수** + "기계 게이트가 있다" 는 DONE 주장 5건
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `effort: high` · 세션 `01a0935b`
- **시점**: 1-T 착지 후 **후속 범위를 다시 파악하기 위한 전면 감사**(소유자 지시 2026-09-12)
- **묻는 것**: 열린 항목이 아직 진짜인가 · `DONE` 이 실제로 `DONE` 인가

**판정: `BACKLOG-STALE`.** 22개를 전수 분류했고 **둘이 이미 해소돼 있었다.**
그리고 **열린 항목이 21개가 아니라 22개였다** — 하나가 조사 방법에 가려져 있었다.

이 저장소가 [B-59]·[B-79] 로 *"한 번도 전수로 안 했다"* 고 적어 둔 축이다. 이제 했다.

## ⚠ 가장 중요한 발견 — **조사 방법이 항목 하나를 가린다**

`CLAUDE.md` 는 매 세션 이렇게 지시한다:

> `backlog.md` 에서 `### B-` 중 `DONE` 이 아닌 것이 진실원이다.

그런데 **[B-93] 의 제목 자체가 `` `**DONE**` `` 을 인용한다**(계획의 그 표기를 논하는
항목이기 때문이다). 그래서 지시대로 `grep -v DONE` 하면 **그 항목이 사라진다.**
이 세션의 내 조사도 정확히 그렇게 놓쳤다.

⚠ **Grok 의 메커니즘 설명은 틀렸다 — 저자가 반박한다.** Grok 은
`doc-integrity.test.ts:223` 의 스킵이 먹는다고 했는데, 그 정규식은 `` /`DONE`/ ``
(백틱으로 감싼 DONE)이고 B-93 의 제목은 `` `**DONE**` `` 이라 **매칭되지 않는다.**
직접 쟀다:

    doc-integrity 의 /`DONE`/ 가 먹는가:   false
    CLAUDE.md 가 지시한 grep -v DONE:      true

즉 **기계 게이트는 멀쩡하고 사람·에이전트가 쓰는 방법이 가린다.** 결론은 같지만
고칠 자리가 다르다 — 테스트가 아니라 `CLAUDE.md` 의 문장이다.

## 이미 해소된 것 둘 — 닫아야 한다

- **B-91**(호스트 셸이 인용기 왕복의 숨은 변수다) — **본문이 이미 해소를 적고 있다**:
  *"[B-30] 이 착지하면서 그 대조가 상시로 돈다(2026-09-09) — `integration` 잡이 우분투
  러너에서 같은 하네스를 돌린다."* 확인: `.github/workflows/ci.yml:55-71`.
  헤더에 `DONE` 표기를 안 붙여서 **열린 채로 보였다.**
- **B-55**(포인터가 틀린 태스크를 가리킴) — 게이트가 실재한다:
  `doc-integrity.test.ts:191-252` 가 계획 포인터와 백로그 소유 태스크를 양방향으로 맞춘다.

## 아직 진짜인 것 (증거와 함께)

| ID | 왜 아직 진짜인가 | 증거 |
|---|---|---|
| B-90 | dist/src 혼용이 주석뿐, 린트 없음 | `eslint.config.js` 에 `no-restricted-imports` 없음 |
| B-95 | `bytesReturned` 가 join `\n` 을 안 셈 | `pipeline.ts:532-536` (`abc`+`err-tail`→11, 본문은 12) |
| B-87 | 미지원 셸 게이트가 둘 다 살아 있음 | `assemble.ts:202` · `pipeline.ts:202` |
| B-86 | 적대 검증이 단일 공급자 | `grok-round` 스킬이 Grok 전용 |
| B-105 | 30분 유휴가 여전히 박힌 상수 | `schema.ts:245` `CLIENT_IDLE_MS` |
| B-112 | `trust remove` 부재 | `trust-cli.ts:44-67` USAGE 가 `add\|list` |
| B-125 | 터널 설정이 운영자 표면에 0건 | `examples/` 에 `monitoring.config.json` 뿐 |
| B-93 | 계획 `**DONE**` ↔ 백로그 대조 없음 | 위 "가린다" 항목 자체 |
| B-16 | `PLANNED` + 소유 태스크 착지 게이트 없음 | `doc-integrity` 에 결번·포인터만 |
| B-28 · B-61 | 리뷰 파일 존재·결번 게이트 없음 | `reviews/` 가 `doc-integrity.test.ts:44` 에서 제외 |
| B-40 | `remoteRoots` 가 `pathUnderIssue` 를 안 탐 | `schema.ts:303-305` 가 `startsWith('/')` 뿐 |
| B-73 | 커버리지 미배선 | 루트 `package.json` 에 coverage 스크립트·의존성 없음 |
| B-75 | README 쌍의 **내용** 미게이트 | `doc-integrity.test.ts:280-284` 가 절 수·링크만 |
| B-76 | 취약점 신고 경로 없음 | `SECURITY.md` 부재 |
| B-79 | 리뷰 발견 ↔ 백로그 전수 대조 미실시 | 이번 감사는 **백로그↔코드**만 했다 |
| B-13 | 치명 반박 자기종결 미집행 | `GOVERNANCE.md:23-24` 가 문장 |
| B-57 | 중첩 `.gitignore` 가 eslint 에 안 보임 | `.gitignore:10` `test/docker/.keys/` |
| B-58 | 리뷰 파일명이 라운드 전수 집합을 못 만듦 | `reviews/` 이름 규칙 테스트 없음 |
| B-59 | 스펙·시그니처 ↔ 코드 전면 대조 미실시 | 이번 감사는 백로그 항목만 |

## 게이트 실재 확인 (DONE 주장 5건 — 전부 진짜)

- **B-32** `argPattern` 계약 — `allowlist.test.ts:106-132` 이 `a|ab`×`ab` 와
  `.source`·`.flags` 를 건다
- **B-52** `Operation` 3단 동결 — `assemble.test.ts:178-213` 이 `isFrozen` + 대입 throw
- **B-85** `fail()` detail 화이트리스트 — `pipeline.test.ts:1504-1548`
- **B-102** README 가 있는 경로를 부정하지 못함 — `doc-integrity.test.ts:306-334` (자기검사 포함)
- **B-107** 불변조건 10개 GOVERNANCE↔CLAUDE — `doc-integrity.test.ts:391-422` (자기 변이 포함)

## 반영

| 발견 | 조치 |
|---|---|
| 조사 방법이 B-93 을 가린다 | `CLAUDE.md` 의 지시 문장을 고친다 — **새 항목** |
| B-91 · B-55 | `DONE` 으로 닫는다 |
| 나머지 19 | 후속 작업 목록의 입력. 라운드62~65 의 결과와 합쳐 재파악한다 |

    COUNTS: examined 22 of 22 open items.
    VERDICT: BACKLOG-STALE — two OPEN items already landed
