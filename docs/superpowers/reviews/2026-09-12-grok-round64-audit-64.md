# 라운드64 — 전면 감사 4/5: 감사 체인 (불변조건 1 출력 쪽)

- **대상**: `packages/core/src/audit/chain.ts` · `redact.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `effort: high` · 세션 `01a093ce`
- **묻는 것**: **체인이 거짓말하게 만들 수 있는가** — 레코드를 고치거나 지우거나 순서를
  바꾸거나 다른 테넌트에 붙이면서 `verifyChain` 이 여전히 `ok` 인가

**판정: `BREAKS`.** 넷 중 둘을 고쳤고 둘은 열어 둔다.

## F1 · 검증이 **파스 트리**를 해싱한다 · MEDIUM · conf 95 — 반영

`hashOf` 는 `canonicalJson(파싱 결과)` 를 해싱하므로, **줄 바이트가 달라도 파싱 결과만
같으면** 통과한다. 실측:

    저장된 줄   {"code":"EVIL","code":"PROBE", …}
    파싱 결과   code === 'PROBE'
    verify      ok: true

파일을 **직접 읽는 쪽**(grep · SIEM · 사람)은 `EVIL` 을 본다 — 같은 파일이 두 가지를
말하는데 검증은 초록이다. 여분 공백 · 키 순서 · `\uXXXX` 이스케이프도 같은 경로다.

⚠ **R33-03 이 *"저장 바이트 = 해시 바이트"* 라고 적으며 닫았다고 한 구멍의 남은 절반**이다 —
그때는 **쓰는 쪽**만 하나로 만들었고 **읽는 쪽**은 안 걸었다.

**고침**: `readRaw` 가 `l !== serialize(row)` 를 fail-closed 로 건다. mutation 1/1 사멸.

## F4 · `verifyChain` 의 `tenantId` 가 선택이었다 · LOW · conf 95 — 반영

파티션 결합 검사가 `tenantId !== undefined` 일 때만 돌았다. 복사한 `local.jsonl` 을
`other.jsonl` 로 두고 `verifyChain(rows)` 를 부르면 `ok` 다.

⚠ **생산 호출부 셋은 전부 넘기고 있었다 — 테스트만 생략했다.** 즉 "안 쓰이는 경로" 가
아니라 **다음 호출자를 기다리는 경로**다. R33-01 이 해시에 파티션 키를 묶은 의미가
검증 쪽에서 사라진다.

**고침**: 필수 인자로 바꿨다. `deps`·`TunnelRuntime` 과 같은 논거다.

## F2 · 앵커가 체인과 같은 디렉터리에 있다 · HIGH · conf 95 — **열어 둔다**

`jsonl` 과 앵커를 **둘 다** 쓸 수 있는 자가 일관된 위조 이력을 설치할 수 있고, 둘 다
지우면 **첫 부팅처럼 보인다**(`{ok:true}`). B-46 이 "체인 밖 파일" 로 착지했다고 적었지만
그것은 **다른 파일**이지 **다른 위치**가 아니다.

⚠ **이것은 결함이라기보다 범위 문제다.** 상태 디렉터리에 쓸 수 있는 공격자를 어디까지
막을 것인가는 **위협 모델 결정**이고, 오프호스트 앵커·키 MAC 은 소유자 판단이 필요하다.
지어내지 않고 [B-131] 로 연다.

## F3 · 웜 캐시가 같은 크기 중간 수정을 통과시킨다 · MEDIUM · conf 95 — **열어 둔다**

`append` 는 **크기 + 마지막 줄**만 본다. 중간 줄을 같은 크기로 바꾸면 캐시가 맞다고
판정해 append 가 계속된다. ⚠ **다만 `verifyChain` 은 그것을 잡고**(`brokenAt:1,
reason:'hash'`) 부팅이 `verify` 를 부른다 — 창은 **부팅 사이의 런타임**이다. → [B-131]

## 무너지지 않은 것

- 파싱된 필드 한 글자 수정 → `hash` 실패 · 레코드 삭제/순서 변경 → `seq`/`prevHash` 실패
- 잘린 마지막 줄 → `ok:false` 이고 `append` 가 `AUDIT_WRITE_FAILED`
- `redact` 가 `hashOf` **앞**에 돈다 — 해시가 덮지 않는 바이트가 생기지 않는다
- `canonicalJson` 의 undefined-drop · `[undefined]≡[null]` · `-0≡0` 은 파싱 뒤 **서로 다른
  저장 레코드를 만들지 못한다**
- 싱크의 `verify` 는 테넌트 불일치를 잡는다 · 메모리 여분 필드는 해시 실패

    VERDICT: BREAKS — stored bytes and whole-file rewrites still verify   (Grok, 반영 전)
    → 반영 후: F1·F4 해소. F2·F3 은 [B-131] 이 갖는다.
