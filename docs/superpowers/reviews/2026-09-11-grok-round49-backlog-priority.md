# 라운드49 — 잔여 백로그 전체의 우선순위 적대 검증

- **대상**: `docs/superpowers/backlog.md` 의 미해결 항목 전수 + Claude 가 제안한 이행 순서
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `grok-4.6` · 세션 `01a08c67`
- **시점**: 1-B 착지 직후 · 1-T 착수 전
- **묻는 것**: 순서가 틀렸는가 · 숨은 선행조건이 있는가 · 낮게 매긴 것 중 위험한 것이 있는가

이 라운드는 **코드가 아니라 순서를 공격**했다. 대상이 구현이 아니라 판단이므로
축도 다르다 — 오배치 · 숨은 선행조건 · 이미 닫힌 항목 · 로드맵 충돌 · 초록 뒤 mutant.

## 착수 전 실측 (Claude, 호스트)

라운드 프롬프트에 넣어 재보고를 막은 것들이다.

    npm run check            RED — lint 9,472 errors → test 단계에 도달조차 못 한다
    npx vitest run unit      1166 passed · 1 failed · 2 skipped

빨강의 원인은 제품이 아니다. 추적되지 않는(`??`) `src/` · `tests/` 두 디렉터리가
**다른 프로젝트의 .NET/playwright 빌드 산출물**이다(`bin/` · `obj/` · `.csproj` 없음).
그것이 두 게이트를 동시에 넘어뜨린다:

    eslint                          9,472 errors (playwright 번들)
    repo-hygiene.test.ts C0 검사    5개 파일 (playwright .js)

**CI 는 초록이다** — 새로 클론하므로 그 디렉터리가 없다.

## 발견

### R49-A1 · B-89 가 T3 은 너무 낮다 · HIGH · conf 92 — **재현됨**

`exec.ts:115` 가 호스트키 미등록 시 이렇게 말한다:

    호스트 키가 등록되어 있지 않다. sentinel-ssh trust add <host> 로 등록하라: <지문>

`list-hosts.ts:53` 도 같은 문장을 모델에게 준다. 그런데 `cli.ts:32-38` 은 **인자가 하나라도
있으면** `[미구현]` 을 stderr 로 찍고 `exit(2)` 다.

**불변조건 2(호스트키 미등록 = 하드 실패)의 유일한 복구 경로가 존재하지 않는 명령이다.**
하드 실패 자체는 설계대로지만, 제품이 스스로 가리키는 탈출구가 없으면 운영자는 막힌다.
`docs/operator-guide.md:116` 은 정직하게 "아직 없다" 고 적지만 **오류 문자열은 그 문장을
모른다** — 그리고 운영자가 실제로 읽는 것은 오류 쪽이다.

1-T 터널도 같은 verifier 를 타므로 이 구멍은 슬라이스가 늘수록 넓어진다.

판정: **T1 로 올린다.**

### R49-A2 · GrantScope 가 자원을 표현하지 못한다 — 1-T 의 숨은 선행조건 · CRITICAL · conf 90 — **재현됨**

`packages/core/src/approve/grant.ts:4-11` 실물:

    export type GrantScope = {
      readonly tenantId: string
      readonly principalId: string
      readonly hostId: string
      readonly sourceKind: 'exec'      // ← 리터럴 하나뿐
      readonly policyEpoch: string
      readonly inventoryEpoch: string
    }

GOVERNANCE §5 는 1-T 의 승인 대상이 명령이 아니라 **자원**(`hostId:remotePort · 기간`)이라고
적는데, **착지한 타입에 `remotePort` 가 없고 `sourceKind` 는 `'exec'` 리터럴이다.**

그러므로 1-T 는 둘 중 하나다 — 터널을 이 타입에 얹으면 `df -h` 세션 grant 가 **같은 호스트의
포트 개방을 탄다**(불변조건 4 가 금지한 자동 허용이 관측상 성립). 별도 저장소를 만들면
**승인 시스템이 둘**이 된다.

**백로그에 ID 가 없다.** 1-T 설계가 착수 전에 풀어야 할 소유자 결정이다. → [B-111]

### R49-A3 · B-85 는 이미 닫혔고 B-87 은 불변조건 잔여가 아니다 · HIGH · conf 95 — **재현됨**

**B-85**: 백로그 본문이 "지금은 **테스트로만** 막혀 있다" 고 적는다. 거짓이다.
`packages/core/src/pipeline.ts:129-171` 에 **제품 코드**로 있다 —
`DETAIL_KEYS`(`chain|event|issues|vettedFor|executingOn`) + `whitelistDetail()` 이
`fail()` 앞에서 무는다. 전달 화이트리스트가 백로그가 "유력하다" 고 적은 바로 그 방식으로
착지해 있었다. → `DONE`

**B-87**: 백로그가 스스로 실측 3회를 적는다 — 게이트 하나만 지우면 초록, 둘 다 지우면 빨강.
그리고 `pipeline.test.ts:841-868` 이 계약(미지원 셸이면 실행 없음 · `begin` 없음 ·
`security` 흔적)을 이미 못 박는다. 심층 방어를 남길지 지울지는 **판단**이지 불변조건
잔여가 아니다. → T4 로 강등

**이것이 B-39 와 같은 클래스다**(1-B 가 `display.ts` 로 닫았는데 백로그 헤딩은 OPEN).
문서↔실물 갈림이 **T1 두 칸을 허수로 채우고 있었다.**

### R49-A4 · 1-T 앞에 부채 30개는 틀렸다 · HIGH · conf 88 — **수용**

GOVERNANCE §5 는 1-T 가 **다음**인 이유를 적는다: 승인자가 없으면 터널은 항상 거부이거나
무승인 개방뿐이다. **1-B 가 그 전제를 닫았다.** 부채 30개를 앞세우는 것은 로드맵을
백로그 청소로 바꾸는 것이고, 소유자가 1-T 를 필요하다고 밝힌 사실(B-108)을 뒤로 민다.

터널은 와이어 바이트가 없어 **불변조건 8 의 정의역 밖**이다(§5). 그러므로 exec 인용기
축(B-100 · B-21 · B-9 · B-8 · B-90)은 1-T 의 신뢰 모델을 **하나도 고치지 않는다.**

**1-T 코드 전에 반드시 닫을 것 — 셋뿐이다:**

    B-111       Grant 자원 범위 (A2) — 소유자 설계 결정
    B-41        C1 구조 가드가 packages/core 고정. 1-T 가 mcp-server 에 포트 매처를 넣으면
                제2 해석기가 파일 열거 단계에서 안 보인다. 나중에 넓히면 오라클이 새 파서를
                "정상" 으로 고정한다
    B-104+B-37  1-T 는 포트 allowlist 를 스키마에 넣는다. 같은 parseConfig → main catch 이고
                지금은 detail.issues 가 버려진다 — 새 스키마 실패가 침묵한다

**1-T 와 병렬 또는 이후로 미뤄도 되는 것**: B-94 · B-95 · B-87 · T2 전부 · B-57 · T4 문서
게이트 · B-6(터널에 argv 가 없다). B-89 는 운영 경로라 병렬 가능. B-83 은 1-T 전용
전제는 아니나 터널이 `open`/`close` 를 **같은 체인에 쌓기 전에** 닫는 편이 싸다.

### R49-A5 · 실행 이후 catch 의 결과 필드를 아무도 단언하지 않는다 · HIGH · conf 93 — **재현됨**

B-94 의 자리다. `pipeline.ts:581-593` 의 catch 가 주석 "결과 필드는 모르므로 비운다" 와 함께
`bytesRaw:0 · truncated:false · timedOut:false` 를 하드코딩하는데, `rawResult` 는 **같은
스코프에 살아 있다.**

Grok 이 지목한 mutant 를 **직접 걸어 돌렸다**:

    packages/core/src/pipeline.ts:585-588
    -  bytesRaw: 0,          →  bytesRaw: 99,
    -  timedOut: false,      →  timedOut: true,

실측 결과 — **살아남았다:**

    mutant 적용 전   1166 passed · 1 failed(repo-hygiene, 무관) · 2 skipped
    mutant 적용 후   1166 passed · 1 failed(repo-hygiene, 무관) · 2 skipped

즉 감사 `end` 가 **실행된 명령에 대해 "타임아웃 · 99바이트" 라고 거짓을 적어도** 1,166건이
전부 초록이다. 불변조건 1 의 **짝짓기는 유지되고 내용이 거짓**이다 — 이 저장소가 반복해서
겪은 형태(B-92 · B-96 · B-99)의 다섯 번째다.

**그러므로 순서가 있다**: 필드 값을 잠그는 단언을 먼저 넣지 않고 B-94 를 고치면,
고친 줄이 다시 죽어도 아무도 울지 않는다.

## 무너지지 않은 것

- **T0 재해석 시도**. Claude 의 초안은 "열거기를 파일시스템이 아니라 git 에서 유도한다" 였다.
  Grok 이 반박했고 **재현으로 Grok 이 옳았다**: `repo-hygiene.test.ts:34-42` 의 `walk()` 는
  의도적인 파일시스템 순회이고, 그 정의역은 "`git add -A` 가 커밋할 수 있는 것" 이다.
  stray 디렉터리는 **gitignore 되지 않았으므로 실제로 커밋될 수 있다** — 즉 게이트는
  **오작동이 아니라 정상 작동**이다. 고칠 것은 열거기가 아니라 작업 트리다.
  B-57 의 `includeIgnoreFile` 처방도 이 빨강에는 듣지 않는다(gitignore 에 없다).
- 불변조건 8 이 터널에 적용되지 않는다는 §5 의 판정 — 공격했으나 유지.
- `whitelistDetail` 의 키 집합(A3) — 세 방향 테스트가 mutant 를 죽인다.

## 반영

| ID | 조치 |
|---|---|
| B-85 | `DONE` — 제품 코드에 이미 있다(`pipeline.ts:129-171`) |
| B-39 | `DONE` — 1-B `display.ts` 가 닫았다 |
| B-87 | T1 → T4 강등. 판단 항목 |
| B-89 | T3 → T1 승격. 불변조건 2 복구 경로 |
| B-111 | **신규** — Grant 자원 범위. 1-T 선행 · 소유자 결정 |
| B-94 | 값 단언 선행 후 수정 |

## 판정

    ORDER VERDICT: B-83, B-104+B-37, B-41, B-89, B-94
    1-T may start before them: NO
