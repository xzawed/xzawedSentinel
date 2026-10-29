# 라운드104 — 1-C PR A 사후: 경주와 링크 아래의 로컬 천장 (1축)

- **날짜**: 2026-10-29
- **축**: 단 하나 — **"착지한 로컬 천장(`transfer/local.ts`)이 승인 accept 에도, 미리 깔린 링크와 경주 둘 다에 닫히는가 —
  업로드의 정체 규칙 · 다운로드의 생성 뒤 스캔 · 없는 키 자리 검사 · 찾은 항목 제거 가드 · Windows 정션 · 8.3 · 대소문자"**
- **대상**: 브랜치 `1c-transfer-a` 커밋 `17eecb1` — `packages/core/src/transfer/local.ts`(776줄) · `transfer/paths.ts`(182) ·
  `transfer/win32-names.ts`(34) · 시험 `packages/core/test/transfer-local.test.ts`(1288) · `test/helpers/fake-local-fs.ts`(399) ·
  [전송 설계](../specs/2026-10-29-slice1c-transfer-design.md) §3-2 · §3-4 · §4-4 · §4-5 · 백로그 B-162
- **수단**: `grok_build_delegate` · `sandbox: read-only` · Windows 호스트
- **기준선**: 라운드102(설계 사전 — 로컬 경로와 천장)는 설계 문장을 공격했다. 이 라운드는 그 설계가 코드로 착지한 뒤의
  사후 라운드다. 착지 전 다섯 번의 검토(태스크 셋 · 브랜치 · 마무리 재검토)가 찾은 것은 반영됐고 남은 것은 B-162 에 있다.
