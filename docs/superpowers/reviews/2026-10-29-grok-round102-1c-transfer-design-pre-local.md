# 라운드102 — 전송 설계 사전: 로컬 경로와 천장 (1축)

- **날짜**: 2026-10-29
- **축**: 단 하나 — **"설계 §4(로컬 입력 규칙 · `localRoot` 부팅 판정 · 천장의 경로 규칙과 정체 규칙)와 §3-4(다운로드는
  새 파일만)가 승인 accept 에도 천장을 닫는가 — 미리 깔린 링크와 **경주** 둘 다에 — 그리고 §4-5 의 「일반 범위의 경주는
  이식 가능한 Node 로 닫을 수 없다」 가 맞는가"**
- **대상**: 설계 초안(브랜치 `1c-transfer-design`) §3-2 · §3-4 · §4 · 결정 메모 결정 3 · `config/load.ts` `configPath` ·
  `state-permissions.ts` `stateDirOf` · `ssh/exec.ts` `resolveAuth`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 새 세션 · Windows 호스트에서 node 로 잰다(정션·하드 링크는 권한 없이 선다)
- **기준선**: 라운드101(원격 순서와 기록)과 독립이다

## 판정

(위임 뒤 채운다)
