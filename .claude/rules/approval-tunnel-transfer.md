---
paths:
  - "packages/core/src/approve/**"
  - "packages/core/src/tunnel/**"
  - "packages/core/src/transfer/**"
  - "packages/core/src/ssh/{connect,sftp,tunnel-connect}.ts"
  - "packages/mcp-server/src/{parking,register,server,stdio}.ts"
  - "packages/mcp-server/src/{approver,tools}/**"
---

# 승인 · 터널 · 전송 — 게이트가 각각 다른 경로를 막는다

불변조건 1 · 4 의 문안은 `GOVERNANCE.md` §2 가, 설계의 까닭은 각 스펙이 갖는다. 여기는 **고치기 전에 알아야 하는 것**만 적는다.

## 승인 화면 — 화면 ≠ 실제가 최대 위험이다

사람이 읽는 표면이라 시험이 초록이어도 뜻이 갈린다. 여덟 눈이 한 번 놓쳤다([B-110]). 화면의 문장을 바꾸면 그 문장이 말하는
동작(무엇이 창을 타는가 · 무엇이 남는가)을 코드에서 다시 확인한다.

## 터널 — 승인하는 것은 명령이 아니라 자원이다

대상은 `(hostId, remoteHost, remotePort)` 다. 불변조건 8 은 적용되지 않는다(`GOVERNANCE.md` §5).

| 게이트 | 막는 것 | 시험 |
|---|---|---|
| 1 | exec 의 승인이 터널을 탄다 | `grant.test.ts` |
| 2 | 요청의 dst 가 그대로 `forwardOut` 에 간다 | `tunnel-open.test.ts` |
| 3 | 등록 우회로 1 · 2 를 건너뛴다 | `tunnel-tool.test.ts` |
| 4 | 이음매 — 승인 · 연결 · 수명 | `tunnel-wiring.test.ts` |

⚠ **1~3 은 전부 이음매의 정의역 밖이다.** 호스트키 검증 · `sweep` 을 부르는 자 · 반환 잠금 · 창 회수는 부품을 아무리 시험해도
안 보인다.

⚠ **바이트 수가 유일한 증적이다**(설계 §2-1) — 틀려도 받쳐 줄 필드가 없다. 계수나 수명을 건드리면 `tunnel-open.test.ts` 의
왕복 · 역압 단언을 같이 본다.

## 전송 — 매번 묻고 세션 창이 없다

| 게이트 | 막는 것 | 시험 |
|---|---|---|
| 1 | 기록에 실패했는데 원격에 닿는다 | `transfer-loopback.test.ts` |
| 2 | 바꿔치기 · 선언한 한계 | `test/integration/transfer.test.ts` — Docker 라 `npm run check` 밖이다 |
| 3 | 로컬 천장 | `transfer-local.test.ts` |
| 4 | 승인을 기다리는 동안 바뀐 파일 | `transfer-loopback.test.ts` · `transfer-run.test.ts` |

원격 경로의 재해석 창 · 천장 밖의 로컬 경주 · 로컬 천장의 한계 다섯은 **닫지 않고 선언했다**(`GOVERNANCE.md` §2-2).
