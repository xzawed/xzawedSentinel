# 라운드137 — 터널의 거부도 exec 창을 닫는다 (사후)

- **대상**: `approve/denial.ts` · `grant.ts` 의 `decline` · `server.ts` 의 터널 거부 · `tunnel/refusal.ts`([B-196])
- **수단**: Grok Build (`sandbox: read-only`) · 축 하나: 사람이 터널을 거부한 뒤에도 그 호스트의 명령이 옛 창으로 묻지 않고 도는가
- **전제**: 2026-12-27 소유자 결정(불변조건 4)
- **판정**: 진행 중
