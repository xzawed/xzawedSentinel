# 라운드122 — 연결 실패의 문장이 참인가 (1축 · 구현 후)

- **날짜**: 2026-12-27
- **축**: 단 하나 — **"연결 실패마다 참인 문장이 나가고, 원격이 고른 글자는 그 문장에 들지 않는가"**
- **대상**: B-194 · `packages/core/src/ssh/connect-reason.ts` 와 부르는 쪽 · `packages/mcp-server/src/server.ts` 의 신뢰 조회
- **수단**: `grok_build_delegate` · `sandbox: read-only`
- **판정**: `VERDICT: failures are described truthfully - NO`

## 발견과 처분

| # | Grok 의 지적 | 재현 | 처분 |
|---|---|---|---|
| 1 | (높음) 신뢰 저장소를 읽지 못해도 `ssh_list_hosts` 가 `missing` 이라고 한다 — 등록하라는 뜻이 되는데, 실행은 「등록하지 말고 저장소를 고쳐라」 고 한다 | 뜬 뒤에 파일을 `{` 로 바꾸니 `missing` | **고쳤다.** `unreadable` 을 따로 두고 도구 설명과 가이드에 할 일을 적었다 |
| 2 | (중간) 깨진 패킷도 「SSH 서버가 아니거나 알고리즘이 없다」 로 나간다 | ssh2 의 `handshake` 단계는 형식이 깨진 KEXINIT 도 싣는다 | **고쳤다.** 셋째 까닭을 문장에 넣었다 |
| 3 | (중간) 시한 초과는 주소와 방화벽만 탓한다 | ssh2 의 `readyTimeout` 은 로그인이 끝날 때까지 잰다 | **고쳤다.** 「로그인까지」 라고 말하고, 서버가 멈춘 경우를 더했다 |

원격이 고른 글자가 문장에 드는 길은 찾지 못했다고 답했다.
