# 라운드140 — SFTP 어댑터와 공유 연결 배선 (사후)

- **대상**: `ssh/connect.ts` · `ssh/sftp.ts` · `ssh/tunnel-connect.ts` · `ssh/client.ts`([B-177] 의 Task 4~6)
- **수단**: Grok Build (`sandbox: read-only`) · 축 하나: 연결 이음매와 정리의 대칭 — 남는 연결 · 임시 파일 · 틀린 결말이 있는가
- **판정**: 지적 없음 — MERGE: YES. 읽기만 했고 시험은 돌리지 않았으며 ssh2 의 소스는 보지 못했다. 꺼내기 전 터널 배선과의 대조 · 타이머와 취소 리스너의 정리 · `tempLeft` 와 `placed` 의 조건 · 호스트키 거절이 그냥 끊김보다 먼저 읽히는 것을 확인했다
