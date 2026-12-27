# 라운드124 — 상한을 넘은 출력이 참을 말하는가 (1축 · 구현 후)

- **날짜**: 2026-12-27
- **축**: 단 하나 — **"모델이 받은 출력은 원격이 낸 그대로이거나, 무엇이 빠졌는지 정확히 말하는가"**
- **대상**: B-193 · `packages/core/src/ssh/kept-output.ts` · `collect.ts` · `packages/core/src/pipeline.ts` · `output/envelope.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only`
- **판정**: `VERDICT: output is faithful or says what is missing - NO`

## 발견과 처분

| # | Grok 의 지적 | 확인 | 처분 |
|---|---|---|---|
| 1 | (중간) UTF-8 이 아닌 바이트가 아무 말 없이 U+FFFD 로 바뀐다 | 맞다. `ff fe` 를 내면 `truncated="false"` 인 채 다른 글자가 온다. 이 변경 전부터 그랬다 | **고쳤다.** 표시 줄이 어느 스트림인지까지 말한다 |
| 2 | (낮음) 두 스트림이 다 길면 받는 동안의 메모리는 상한의 두 배다 | 맞다 | **의도한 동작이다.** 다 받아 봐야 나눌 수 있다. 돌려주는 바이트는 상한을 지킨다 |

앞뒤를 남기는 버퍼가 원격의 출력과 어긋나는 경우와, 원격이 우리 표시 줄이나 닫는 표시를 흉내 내는 길은 찾지 못했다고 답했다.
