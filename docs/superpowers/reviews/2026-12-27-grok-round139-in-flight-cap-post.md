# 라운드139 — 동시에 다루는 명령과 터널의 상한 (사후)

- **대상**: `in-flight.ts` · `pipeline.ts` 의 `runPipeline` · `server.ts` 의 `openTunnelInSlot`([B-182])
- **수단**: Grok Build (`sandbox: read-only`) · 축 하나: 자리가 새어 서버가 영영 거절하거나, 상한을 넘어 도는 길이 있는가
- **판정**: 지적 없음 — MERGE: YES. 읽기만 했고 시험은 돌리지 않았다. 확인과 잡기 사이에 `await` 가 없는 것 · 명령의 `finally` 하나 · 터널의 모든 닫힘이 `finish` 를 지나는 것 · 두 번 놓아도 한 번만 세는 것을 확인했다
