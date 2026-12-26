# 라운드110 — 상대 하나의 잘못으로 서버가 죽는 자리가 남았는가 (1축 · 구현 후)

- **날짜**: 2026-12-26
- **축**: 단 하나 — **"원격 · 클라이언트 · 디스크 가운데 하나가 이 프로세스를 죽이거나 멈추게 할 수 있는 자리가 남았는가"**
- **대상**: B-165 · `collect.ts` 의 `latchExit` · `tunnel/registry.ts` 의 `finish` · 세 연결의 압축 · `stdio.ts` 의 오류 전달 · `cli.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only`
