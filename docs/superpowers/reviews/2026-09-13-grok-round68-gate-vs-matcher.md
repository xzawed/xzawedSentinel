# 라운드68 — B-128 의 **게이트 vs 매처** 축 (불변조건 9)

- **대상**: `packages/core/src/config/schema.ts`(520행) · `packages/core/src/policy/rules.ts`(111행)
- **수단**: `grok_build_delegate` · `sandbox: read-only` · **1축**
- **시점**: 라운드63 이 900초에 죽어 못 문 축 둘 중 **남은 하나**다([B-128]).
  부팅 그물 축은 [라운드67](2026-09-13-grok-round67-boot-net.md) 이 닫았다.
- **묻는 것**: 게이트(`schema.ts`)는 **받는데** 매처(`rules.ts`)는 **다르게 보는** 설정이
  존재하는가. `rules.ts` 가 잎 모듈인 이유가 그 대칭인데 **전수로 재 본 적이 없다.**

<!-- 본문은 응답 회수 후 채운다 (grok-round §2: 껍데기를 위임 전에 만든다) -->
