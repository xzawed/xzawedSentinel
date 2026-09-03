# 라운드38 — Task 11 사후 적대 검증 (파이프라인 실물)

**대상** `packages/core/src/pipeline.ts` (약 380줄) · `packages/core/src/index.ts` ·
`packages/core/test/pipeline.test.ts`

**수단** Grok(`grok_build_delegate`, `read-only`) 단일 축 —
**"테스트가 구현의 실수를 정상 동작으로 고정하고 있는가."**

**사전 라운드** 37(계획 스니펫, 판정 `NO`) — 4건 전건 실측 재현 후 반영.

**Claude 자체 mutation** 8/8 사멸 (아래).

*(본문은 응답 회수 후 채운다)*
