# 라운드129 — 역슬래시를 따옴표 밖으로 내는 인용 (사후)

- **대상**: [B-192] 구현 — `packages/core/src/wire/quote.ts` · `policy/allowlist.ts` · `config/schema.ts` · `policy/engine.ts`
- **수단**: Grok Build (`sandbox: read-only`) · 축 하나: 줄바꿈이 든 인자나 역슬래시가 든 인자가 승인 없이 다른 명령이 되는 길이 남았는가
- **전제**: [라운드128](2026-12-27-grok-round128-quote-pre.md)
- **판정**: 진행 중
