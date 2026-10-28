# 라운드94 — 세 PR 뒤의 다음 한 걸음: [B-152] 와 1-C 계획 (1축)

- **날짜**: 2026-10-28
- **축**: 단 하나 — **"라운드89 의 순서(N3 → 가이드 대조 → N1 → 1-C 계획)를 다 돈 지금, 새로 생긴
  [B-152] 를 어디에 두는가 — 그리고 그 접근은 무엇인가"**
- **대상**: PR #108(N3 · 라운드90) · #109(가이드 대조 · 라운드91~93 · B-149~152) · #110(N1) 이 올라간 상태.
  `packages/core/src/config/permissions.ts` · `policy/allowlist.ts`(`riskyArgv0Warnings`) ·
  `packages/mcp-server/src/server.ts` 부팅 · 스펙 §6-3 · §9-8 · 백로그 [B-101] · [B-152]
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 라운드89 세션 `702d671e-bc7d-4728-94a8-f194980b551e`
  을 이어서(순서 맥락을 가진 세션이다)
- **기준선**: 브랜치 `b152-boot-warnings`(= #109 위) · `npm run check` 초록 (1651 passed · 3 skipped)
- **동기**: `CLAUDE.md` — 다음 한 걸음을 혼자 고르지 않는다. [B-152] 는 라운드89 가 순서를 정할 때
  없던 항목이다.

## 판정

> `VERDICT: next is B-152; then 1-C plan`

## 결과 — 재현함

### Q1 · 다음은 [B-152] 다 · Grok

스펙과 가이드가 말하는 경고가 실제로는 안 돈다 — 그리고 배선은 부팅 호출 하나와 시험이다.
1-C 계획은 그 거짓을 고치지 않고 **부팅 경로를 더 늘린다**. [B-19] 는 `cli-smoke` 가 이미
`writeSync(1)` 바이트를 보고, 리터럴 린트는 계산된 fd 를 못 잡으므로 `DONE-PARTIAL` 로 남는다.
[B-59] 의 나머지는 남은 말뭉치 전체다.

### Q2 · 접근 — 재현함

    git grep -n "checkStatePermissions\|riskyArgv0Warnings" -- 'packages/*/src/**/*.ts' …   제품 호출 0
    cli.ts:35-38   runTrust 가 bootConfig 뒤 createFileTrustStore 를 스스로 연다 — main 을 안 거친다
    trust-store.ts:160   ENOENT 는 빈 저장소다
    permissions.ts:48    POSIX 에서 mode 가 없으면 판정하지 않는다(undefined)

Grok 의 처방을 그대로 따랐다: 대상은 §6-3 의 셋(설정 파일 아님) · 두 진입점이 **한 헬퍼** · 없는
파일에서 던지거나 재려고 만들면 경고가 부팅 실패로 바뀐다 · **Windows 는 경로 판정이라 없는 파일도
본다**(아니면 첫 부팅이 영영 경고하지 않는다) · stderr 만 · `reportBootFailure`(종료)를 타지 않는다 ·
짧은 문안을 **교체**한다(둘 다 두면 경고가 두 번 — 그 잔존이 mutant 다) · 가이드 §5 를 같은 변경에서.
**새 소유자 결정은 아니다** — N3 과 같은 스펙 구현이다. 상태 파일 표면이라 사후 라운드를 붙인다.

### Q3 · 구조 게이트 — 두지 않는다 · Grok (저자 동의)

"배선은 서버 몫이라고 적힌 export 에 호출자가 있는가" 는 **주석이 손목록**이다 — 그 문장이 없는
함수는 안 보인다. 원시 토큰 검색도 틀린다(`load.ts:67-69` 가 두 함수 이름을 적어 배선된 것처럼
보인다). `export function` 전수에서 정의 파일과 `index.ts` 를 빼니 `zeroSrcCallers=9` — 같은 파일
호출과 시험 대역이라 이 결함이 아니다. 정직한 형태는 [B-152] 가 이미 적은 시험이다 — `main` 과
`runTrust` 를 구동해 함수의 문안이 stderr 에 있고 종료하지 않는지. **다음 미배선 함수는 못 본다** —
그것을 가르는 유도 집합이 예외 목록 없이는 없다.

## 반영 — TDD

    RED    boot.test 2 failed — 옛 짧은 문안만 · 상태 파일 경고 ''
    구현   state-permissions.ts(StateFs 주입 · realStateFs · stateDirOf · stateFileWarnings)
           main 과 runTrust 가 부른다 · riskyArgv0Warnings 를 core 가 export · 짧은 문안 삭제
    GREEN  boot · state-permissions 81 passed | 1 skipped(POSIX 실물 — 이 호스트는 Windows)
           cli-smoke 8 passed(trust 경로 — 이 호스트는 프로필 밖 축, CI 는 0644 축)
