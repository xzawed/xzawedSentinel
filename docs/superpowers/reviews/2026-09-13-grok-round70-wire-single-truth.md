# 라운드70 — 와이어 단일 진실의 **출력 쪽** (불변조건 8 · B-127 착수 전)

- **대상**: `packages/core/src/wire/assemble.ts`(237행) · `packages/core/src/policy/vet.ts`(176행) ·
  `packages/core/src/ssh/exec.ts` 의 전송 지점 · `packages/core/src/pipeline.ts` 의 감사 기록
- **수단**: `grok_build_delegate` · `sandbox: read-only` · **1축**
- **시점**: [B-127] 착수 **전**. 그 항목은 `vet` 이 `wire.hash` 를 `wire.text` 에 묶지
  않는다고 적는다. 고치기 전에 **묶어야 할 것이 정말 그 둘뿐인지** 먼저 묻는다 —
  `argvCanonical`·`sourceKind` 도 같은 레코드에 실린다.
- **묻는 것**: 정책·감사가 **본 값**과 `ssh2.exec` 에 **넘어가는 문자열**이 갈릴 수 있는가.
  불변조건 8 의 문장 그대로다.

⚠ **사전 라운드다.** 이 저장소는 "사전이 사후를 대체하지 못한다" 를 실측으로 안다
(Task 6: 사전 CRITICAL 1건 · 사후 HIGH 2건, 성격이 완전히 달랐다). 구현 후 별도로 돈다.

<!-- 본문은 응답 회수 후 채운다 (grok-round §2: 껍데기를 위임 전에 만든다) -->
