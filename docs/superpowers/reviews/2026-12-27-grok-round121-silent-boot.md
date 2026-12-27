# 라운드121 — 적힌 설정과 다른 설정으로 뜨는 길이 남았는가 (1축 · 구현 후)

- **날짜**: 2026-12-27
- **축**: 단 하나 — **"파일에 적힌 것과 서버가 든 것이 다른데 조용히 뜨거나, 멀쩡한 설정을 거부하는 길이 있는가"**
- **대상**: B-171 · B-197 · `packages/core/src/config/source.ts` · `load.ts` · `schema.ts` · `packages/core/src/policy/allowlist.ts` · `packages/mcp-server/src/server.ts` · `trust-cli.ts` · `cli.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only`

첫 실행은 900초 시한에 걸렸고, 같은 세션을 「보고만 하라」 로 이어 답을 받았다.

- **판정**: `VERDICT: config is loaded as written or refused - NO`

## 발견과 처분

| # | Grok 의 지적 | 재현 | 처분 |
|---|---|---|---|
| 1 | (높음) Windows 에서 `/keys/id` · `\\keys\\id` 가 `isAbsolute` 를 지난다 — 드라이브가 없어 서버를 띄운 드라이브에 따라 다른 파일이다. 홈도 같다 | `path.win32.parse` 의 루트가 한 글자다 | **고쳤다.** 드라이브나 UNC 까지 있어야 받는다(`isFixedPath`). POSIX 경로를 Windows 에서 쓰던 시험 여덟 줄도 고쳤다 |

문제가 없다고 답한 것: 겹친 키 탐지(빈 이름 · `__proto__` · 200겹 · 이스케이프된 이름) · 실제로 쓰이는 호스트 이름과 IPv6 · UNC 와 슬래시 경로 ·
`line` 과 `close` 의 순서 · 새 `[설정]` 줄의 이스케이프. 더 깊은 중첩과 바깥의 stderr 소비자는 확인하지 못했다고 밝혔다.

## 변이

서른하나를 복제본에서 걸어 스물아홉이 죽었고, 살아남은 둘(값을 키로 셈 · 플래그만 준 `trust add`)은 시험을 더해 죽였다.
