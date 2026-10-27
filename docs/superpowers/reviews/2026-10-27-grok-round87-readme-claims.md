# 라운드87 — README 두 벌의 새 상태 문장이 실물과 맞는가 (1축)

- **날짜**: 2026-10-27
- **축**: 단 하나 — **"라운드85 가 고쳐 쓴 README 문장 중 착지 코드와 다른 것이 있는가"**
- **대상**: `README.md` 「Status」·「How it works」 · `README.ko.md` 「상태」·「어떻게 동작하나」
  (커밋 1136de2) ↔ `packages/` 의 착지 코드
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `cfe5273a-8c2a-4b78-9b09-4fdcd1630daf`
- **기준선**: `npm run check` 1642 passed · 3 skipped · exit 0 (커밋 575874a)
- **왜 따로 두는가**: README 는 외부 표면의 기본값이고, 이 저장소는 그 표면이 실물과 갈린
  것을 세 번 겪었다([B-102] · [B-67] · [B-146]). 「화면 ≠ 실제」 가 최대 위험이다(1-B).

## 판정

> `VERDICT: README claims INACCURATE — E1, E2, E3`

**셋 다 저자가 이번에 새로 쓴 문장이다.** 낡은 거짓을 고치면서 새 과장을 셋 넣었다 —
문장 축은 기계가 못 세므로(WORKFLOW §2) 이 라운드가 유일한 대조였다.

## 결과 — 전건 직접 재현함 (§5)

### E1 · "anything else asks a human" 이 세션 창을 빠뜨린다 · OVERSTATED · 재현됨 → 고쳤다

`pipeline.ts` 의 grant 자격(`sourceKind === 'exec' && cwd === null && envKeys.length === 0`)이
살아 있는 창을 찾으면 승인자를 부르지 않는다. 표의 `ssh_exec` 행과 절 제목("waits for a
human")이 그 예외 없이 단정했다 — 바로 다음 문단이 예외를 적는데 그 행은 안 적었다.
처리: 행에 "unless a live session window already covers it", 제목은 "needs a human's approval".

### E2 · "stderr lists each failing rule" — 전부가 아니다 · OVERSTATED · 재현됨 → 고쳤다

    server.ts   const BOOT_ISSUE_MAX = 10
                issues.slice(0, BOOT_ISSUE_MAX).map((i) => forMessage(String(i)))
                … 그리고 N건 더
    file-inventory.ts   NAME_IN_MESSAGE_MAX = 64   (코드포인트 절단)

처리: "the first ten, each clipped for length, then a count of the rest".

### E3 · "The model only opens and closes tunnels" — 나열도 한다 · OVERSTATED · 재현됨 → 고쳤다

`ssh_tunnel_list` 가 등록돼 있다. 그리고 **로컬 포트는 모델에게 안 간다** — open 반환은
`tunnelId · hostId · remoteHost · remotePort · expiresAt` 이고 포트는 `rt.warn`(stderr)
으로만, list 는 `localPort` 가 없다(`server.ts` 「포트는 사람에게만」). 처리: "opens, lists,
and closes … no tool hands it the traffic or the local port".

## 무너지지 않은 것 (Grok 확인 · 저자가 근거 줄을 대조함)

- 툴 여섯 · stdio. `ssh_exec_shell` 은 자동 허용도 grant 탑승도 없다.
- 취소 · 거절 · elicitation 예외 · SDK 요청 타임아웃이 전부 거부로 끝난다(`elicit.ts` ·
  `pipeline.ts`). 물을 수 없으면 `APPROVAL_UNAVAILABLE` 로 갈라 적는다(`server.ts`).
- 세션 창 = `hostId` 하나 · 고정 기간(`GRANT_TTL_MS`) · `exec` 한정. 스크립트 · `cwd` ·
  `env` 는 항상 묻고, `denied` 는 grant 조회 전에 돌아간다.
- 터널 = 호스트 · 원격 호스트 · 원격 포트 · 기간으로 승인. `allowOpen` 미등재는 **묻기 전에**
  `TUNNEL_NOT_ALLOWED`. 체인에 `tunnel.open` · `tunnel.bound` · `tunnel.close` 와 바이트 수.
- 부팅에서 `audit.verify` 가 체인 전체를 한 번 걷는다. 파일 락 없음 · 서명 없음 · 외부
  타임스탬프 없음(`ts` 는 로컬 시계).
- `assemble` 이 `Operation` 과 `wire` 를 동결한다(2단). `vet` 이 WeakMap 의 유일한 writer ·
  ssh2 어댑터는 `vetted.wire.text` 를 그대로 넘긴다.
- 거부되는 설정 목록이 `schema.ts` 와 맞는다(죽은 `allowOpen` · 호스트 필드와 allowlist
  리터럴의 기만 문자 포함).
- 파이프라인 블록의 순서가 `runPipeline` 과 같다.

## 저자 반박

없다.
