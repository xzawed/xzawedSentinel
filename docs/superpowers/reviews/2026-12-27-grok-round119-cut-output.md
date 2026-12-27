# 라운드119 — 잘린 출력을 온전하다고 하는 길이 남았는가 (1축 · 구현 후)

- **날짜**: 2026-12-27
- **축**: 단 하나 — **"원격 명령의 출력이 다 오지 않았는데 결과나 감사가 온전하다고 말하거나, 온전한데 잘렸다고 말하는 길이 있는가"**
- **대상**: B-191 · `packages/core/src/ssh/exec.ts` · `packages/core/src/ssh/collect.ts` · `packages/core/src/pipeline.ts` · `packages/mcp-server/src/register.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `223007a5-0cdd-4f5d-adce-3f036cd9cb3e`(28턴)

> `VERDICT: completeness is reported truthfully - YES`

반박할 길을 찾지 못했다. 짚어 본 자리와 답은 이렇다.

| 자리 | 답 |
|---|---|
| exec 응답이 오기 전에 끊김 | 성공 본문이 없다. 오류와 `auditIncomplete` 로 나간다 |
| EOF 나 CLOSE 가 끊김과 같은 읽기에 옴 | 채널 상태가 먼저 `open` 을 벗어나므로 잘렸다고 하지 않는다 |
| 소켓 오류와 깨끗한 FIN | 둘 다 채널을 정리하기 전의 상태를 본다 |
| 재협상에서 호스트키가 거절됨 | EOF 가 없었으면 잘렸다고 하고, 있었으면 하지 않는다 |
| 상한에 걸린 출력과 겹침 | `truncated` 와 따로 실린다 |

`noExitStatus` 와 겹치면 본문에는 그쪽 문장만 나온다. 그 문장이 더 센 말(명령이 끝났는지 모른다)이고 구조화 결과에는 둘 다 있으므로 그대로 둔다.

## 저자 실측

- 진짜 ssh2 서버로 종료 코드를 보낸 뒤 출력 도중 소켓을 끊어 재현했다. 고치기 전에는 정상 종료 0 이었다.
- 방어를 하나씩 지운 변이 아홉이 모두 죽는다.
