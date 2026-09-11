# 라운드58 — 1-T 배선(Task 7b) 착지분 사후 검증

- **대상**: `packages/mcp-server/src/server.ts` 의 터널 배선(약 200줄) ·
  `packages/mcp-server/test/tunnel-wiring.test.ts`(433줄)
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `effort: high` · 세션 `01a09138`
- **시점**: 구현 **후**. 라운드55·56이 배선 **전**에 요구한 것을 전부 건 뒤
- **묻는 것**: 현재 13건을 전부 초록으로 두는 mutant 가 있는가

**판정: `NOT-SAFE — grant expiry and revoke untested`.** 그리고 **여섯 중 여섯이 실제로
살아남았다**(전건 재현). 라운드57과 같은 결말이다 — **구현은 옳았고 오라클이 없었다.**

## 발견 — 전건 실측

`npx vitest run --project unit packages/mcp-server/` 를 mutant 마다 돌렸다.
치환은 대상 문자열이 없으면 **실패로 끝나게** 했다(`tdd-evidence`) — 실제로 M6 이 한 번
그렇게 끝나서 줄 단위 치환으로 다시 걸었다.

| ID | mutant (한 줄) | Grok | **실측** |
|---|---|---|---|
| M1 | `grants.find(scope, nowMs)` → `find(scope, 0)` | 생존 | **생존 ✓** |
| M2 | `openTunnel` catch 의 `undoMint()` 삭제 | 생존 | **생존 ✓** |
| M3 | `registry.add` catch 의 `undoMint()` 삭제 | 생존 | **생존 ✓** |
| M4 | `tunnelId` 를 grant id 로 | 생존 | **생존 ✓** |
| M5 | 레지스트리 `close` 의 `conn.end()` 삭제 | 생존 | **생존 ✓** |
| M6 | 부팅 `warn` 을 `process.stdout.write` 로 | 생존 | **생존 ✓** |

### M6 · CRITICAL — `localPort` 가 **와이어**로 나가도 18건이 초록이었다

착지 테스트는 **MCP 결과**만 직렬화해 봤다(`not.toContain('51024')` 류). 그런데 배선의
`warn` 은 **부팅이** 만들고, 거기서 `io.stderr` 를 `process.stdout.write` 로 바꾸면

- 설계 §5-1(포트는 사람 표면에만)과
- 불변조건 10(stdout 청정)이

**동시에** 깨지는데 아무 테스트도 울지 않는다. 그리고 stdio MCP 의 와이어가 stdout 이므로
**그 포트를 읽는 것이 정확히 모델**이다 — §5-1 이 막으려던 그 대상이다.

⚠ **`installStdoutGuard` 는 이것을 못 막는다.** 그것은 `console.log`·`info`·`debug` 를
stderr 로 돌릴 뿐이고 `process.stdout.write` 는 **일부러 열어 둔다**("전송이 그것을
쓴다", `server.ts`). 즉 이 구멍은 기존 방어의 **정의역 밖**이었다.

반영한 테스트는 진짜 `process.stdout.write` 를 감시하고 `main` 을 구동해 **실 리스너**로
연다. 그 테스트 자신이 `no-restricted-properties` 에 걸리므로 — **규칙을 감시하는 코드가
규칙에 걸리는 자리**다 — `installStdoutGuard` 가 `no-console` 에 대해 선 것과 같은 논거로
범위를 좁혀 예외를 달았다.

### M1 — 세션 창이 영원해진다

`find(scope, nowMs)` 를 `find(scope, 0)` 으로 바꿔도 초록이었다. 착지 테스트 중 **시계를
TTL 너머로 옮긴 뒤 다시 여는** 것이 하나도 없었다. 사람이 준 5분이 무한이 된다.

### M2 · M3 — `undoMint()` 가 `once` 로만 시험돼 공허했다

착지 테스트는 **연결 실패**(그 경로는 `session` 으로 쟀다)와 **`add` 실패**(그 경로는
`once` 로 쟀다)만 봤다. `once` 는 `mintedId` 가 애초에 없으므로 그 단언은 `undoMint` 에
대해 **아무것도 말하지 않는다.** 감사 append 실패 경로는 아예 비어 있었다.

라운드56이 짚은 사고(실패 뒤 재시도가 승인 화면을 건너뜀)의 **다른 발화점 둘**이다.

### M4 — 두 번째 open 이 첫 리스너를 고아로 만든다

`tunnelId` 를 grant id 로 바꾸면 같은 자원의 두 번째 open 이 `live.set` 으로 같은 키를
덮는다. 첫 리스너와 SSH 는 **목록에도 sweep 에도 안 보이는데 바이트는 흐른다.**
착지 테스트는 두 번째 open 에 대해 `askedCount === 0` 만 봤다.

### M5 — 닫아도 SSH 세션이 남는다

레지스트리에 넘기는 `close` 콜백에서 `conn.end()` 를 지워도 초록이었다. `ended()` 를
보는 단언이 **실패 경로에만** 있었다.

## 무너지지 않은 것

Grok 이 공격했으나 못 뚫은 것:

- **천장** — `resolve` 가 elicit 앞이라는 것(미등재 → `TUNNEL_NOT_ALLOWED` + `askedCount === 0`)
- `tunnelEpoch` 를 빼거나 scope 를 느슨하게 하면 세션 재사용 테스트가 죽는다
- MCP 결과에 `{...opened}` 를 펼치는 것 · decline · elicitation 실패 · `once` 미민트 ·
  연결 실패 시 회수 · `add` 실패 시 리스너·SSH 정리 · 없는 id 로 close · sweep 미스케줄
- `close`/`list` 의 `as` 캐스트가 Zod 를 건너뛰지만, **한 줄로는** 초록을 유지하면서
  `closeNow` 의 소유자 검사를 못 우회한다

Grok 이 저장소에 쓰지 않았다(`filesChanged: []`) — 여섯째 연속.

## 반영

여섯 전부 테스트로 메웠다. **구현 변경 0줄**이고, 재측정에서 **6/6 사멸**했다.

| ID | 더한 단언 |
|---|---|
| M1 | 창이 만료되면 다시 묻는다 — 조회가 시각을 본다 |
| M2 | 감사 append 가 실패해도 방금 민트한 grant 를 되돌린다 |
| M3 | `registry.add` 가 던져도 방금 민트한 grant 를 되돌린다 |
| M4 | 같은 자원을 두 번 열면 터널이 둘이다 — id 가 겹치지 않는다 |
| M5 | 닫으면 SSH 연결도 끊는다 |
| M6 | 부팅이 만든 `warn` 이 stdout 을 건드리지 않는다 (`main` 구동 · 실 리스너) |

## 판정

    VERDICT: NOT-SAFE — grant expiry and revoke untested   (Grok, 반영 전)
    → 반영 후 재측정: 6/6 사멸. `npm run check` 초록 (1326 통과 · 2 스킵).

**두 라운드 연속 같은 결말이다** — 부품도 배선도 옳았는데 **게이트가 앞만 보고 있었다.**
이 저장소가 "초록은 증거가 아니다" 를 적어 둔 이유이고, 사후 라운드가 사전 라운드를
대체하지 못하는 이유이기도 하다.
