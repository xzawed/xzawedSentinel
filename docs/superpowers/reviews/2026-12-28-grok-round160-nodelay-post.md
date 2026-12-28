# 라운드160 — 작은 패킷을 기다리지 않게 하면서 바이트 · 순서 · 닫힘이 달라졌는가 (사후)

- **대상**: [B-216] — `packages/core/src/ssh/client.ts` 의 `setNoDelay` 와 `packages/core/src/tunnel/net-server.ts` 의 `onConnection`
- **수단**: **Grok 이 아니다.** 고치지 않은 Claude 검토자와 병합하는 쪽의 통독 · 변이 · 실측. Grok 을 쓸 수 없는 동안의 자체 검토를 소유자가 승인했다
- **판정**: (검토 뒤에 적는다)
- **남은 것**: 2026-12-31 22:20 뒤에 병합된 코드로 Grok 라운드를 돌리고 아래에 적는다. 축은 이 제목 하나다
