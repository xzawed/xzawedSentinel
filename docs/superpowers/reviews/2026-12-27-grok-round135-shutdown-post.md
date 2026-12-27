# 라운드135 — 끝날 때 닫고 기록한다 (사후)

- **대상**: [B-174] 구현 — `mcp-server/src/cli.ts` 의 신호 · 전송 종료, `tunnel/registry.ts` 의 `closeAll`, `ssh/collect.ts` 의 유예 타이머
- **수단**: Grok Build (`sandbox: read-only`) · 축 하나: 정상 종료인데 `end` 나 `tunnel.close` 가 빠지거나 프로세스가 안 끝나는 순서가 남는가
- **전제**: [라운드108](2026-12-26-grok-round108-full-audit-followup-order.md) 의 B-174 줄
- **판정**: 진행 중
