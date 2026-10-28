# 라운드92 — 운영자 가이드 §4~§7 의 주장이 코드에서 참인가 (1축)

- **날짜**: 2026-10-28
- **축**: 단 하나 — **"`docs/operator-guide.md` 184-328행(§4 Claude Code 에 붙이기 · §5 상태 파일 ·
  §6 터널 · §6-1 할 수 있는 것 · §7 부팅 실패)의 사실 주장이 지금 코드에서 참인가"**
- **대상**: `docs/operator-guide.md` 184-328행 ↔ `packages/mcp-server/src/{server,cli,register}.ts` ·
  `tools/*.ts` · `approver/*.ts` · `packages/core/src/{audit,tunnel,config}/*` · `examples/tunnel.config.json`
- **수단**: `grok_build_delegate` · `sandbox: read-only`
- **기준선**: `main` d1b57e5 · `npm run check` 초록 (1642 passed · 3 skipped · exit 0)
- **왜 이 라운드인가**: 라운드91 과 같은 축의 후반부다 — 328행을 한 위임에 넣으면 900초를 넘긴다.
- **세션**: `be0fe2bc-6c4a-40c2-8476-03ca74f98f01` — 라운드91 이 반 토막으로도 죽었으므로 프롬프트에
  **"명령 ~25개 뒤 보고"** 를 걸었다. 한 번에 살았다.
- **저자의 독립 판독(위임 전, Grok 에게 주지 않음)**: 라운드91 의 스펙 대조 중 `checkStatePermissions`
  의 `src` 호출자가 0 인 것을 저자가 먼저 봤고, 가이드 219-220 의 "경고까지만 한다" 가 거짓일 것으로
  적어 뒀다. **Grok 이 같은 결론에 독립적으로 닿았다**(G-1).

## 판정

> `VERDICT: 5 false statements in lines 184-328`

다섯 중 셋은 이미 알려진 것(192 · 302 · 322 — 재보고 금지로 줬는데 합계에는 넣었다)이고 **새로 둘**이다.
둘 다 재현됐고, 둘 다 **문서 오류가 아니라 이음매 결함**이었다 — 시험된 순수 함수가 부팅에 안 쓰인다.

## 결과 — 전건 직접 재현함 (§5)

### G-1 · 219-220 · 「Windows 는 사용자 프로필 경로 확인과 경고까지만 한다」 · MED · 재현됨 → [B-152]

    git grep -n "checkStatePermissions" -- 'packages/*/src/**/*.ts' 'packages/*/src/*.ts'
      packages/core/src/config/permissions.ts:32:export function checkStatePermissions(
      packages/core/src/index.ts:46:export { checkStatePermissions } from './config/permissions.js'
      (호출 0)

스펙 §6-3(789-790)은 **요구**한다 — "부팅 시 파일이 사용자 프로필 경로 아래에 있는지만 확인하고,
그렇지 않으면 경고를 stderr 로 남긴다(종료하지는 않는다)". 함수는 시험되지만(`permissions.test.ts`)
부팅이 부르지 않는다. 그러므로 가이드는 스펙과 같았고 **코드가 스펙을 덜 구현**했다 — [B-148] 과 같은
판정이다. POSIX 의 group/other 비트 경고도 같은 함수라 함께 빠져 있다.

### G-2 · 324 · 위험 argv0 경고를 「그 규칙 하나로 임의 실행이 가능하다」 로 풀었다 · MED · 재현됨 → [B-151]·[B-152]

    server.ts:792-795   if (isRiskyArgv0(rule.argv0)) io.stderr(`[경고] auto-allow 에 위험한 argv0 가 있다: …`)
    allowlist.ts:161    riskyArgv0Warnings — "인자 슬롯이 느슨하면(anyOne · 넓은 argPattern)
                        allowlist 가 임의 실행 허가증이 된다" (시험됨 · 호출 0)

조건은 argv0 이름뿐이고 매칭은 argv 전체의 정확 일치다 — 인자가 고정된 `timeout 5 uptime` 규칙은
그 argv 만 허용한다. 가이드의 풀이는 과장이었고(→ [B-151] 에서 좁혔다), **정확한 문안은 이미 시험된
함수에 있는데 부팅이 자기 문안을 따로 찍는다**(→ [B-152]).

### 이미 알려진 셋 — Grok 이 이 트리에서 다시 확인

192(툴 여섯 — `register.ts:12` · `tools/tunnel.ts:60`) · 302(`--replace` 화면은 제시된 지문만 —
**이 트리는 `main` 기준이라 PR #108 이 아직 없다**) · 322(`detail.issues` 를 stderr 에 찍는다 —
`MAX0 issues=["tunnels.maxConcurrent: Too small: expected number to be >=1"]`).

## 무너지지 않은 것 (Grok 확인)

- 189 `bin` 이 `./dist/cli.js` · 197-201 `trust` 는 `ok`|`missing` · 예제의 `df -h` · 봉투 필드
- 207-217 상태 디렉터리 · 파일명 · 앵커가 체인 파일 밖(`chain.ts:381-383` · `:402-404`)
- 219 앞절 — POSIX 에서 새 상태 파일은 `0o600` + `chmodSync`(`trust-store.ts:202-205` · `chain.ts:410-411`)
- 228 `examples/tunnel.config.json` 이 받아진다(`max=8 grace=5000`)
- 232-247 터널 감사는 open · bound · close 의 바이트 수 · `tunnels` 없으면 거부 · `maxConcurrent` 하한 1
- 249-256 툴은 `cfg.tunnels` 와 무관하게 등록 · 미등재는 승인 **전에** `TUNNEL_NOT_ALLOWED` ·
  allowlist 밖 exec 는 `needs-approval`
- 260-266 세 필드 필수 · `remoteHost` 는 `===`(정규화 없음)
- 270-276 반환에 `localPort` 없음 · 포트는 stderr · `tunnel.bound` 가 포트를 싣는다
- 285-288 listen 뒤 open 이 반환되고 `forwardOut` 은 접속 콜백 · 거절 사유 1·2 만 문장을 바꾸고 나머지는 원문
- 298-314 셸은 auto-allow 아님 · 세션 탑승은 `exec` 만 · exec 의 elicitation 실패는 `APPROVAL_DENIED` ·
  터널만 `APPROVAL_UNAVAILABLE`
- 323 JSON 문법 오류는 `UNKNOWN` + 위치 · 325 패턴 규칙 경고는 종료하지 않는다(기본 프리셋 1개)
- 327 진단은 전부 stderr — `console.log`·`info`·`debug` 를 stderr 로 돌리고 stdout 은 전송에 남긴다

**UNVERIFIED(Grok)**: 283(`AllowTcpForwarding no` 가 흔하다 — 저장소 밖 사실) · 262(`permitopen any`
기본 — 코드 주석의 기록이고 피벗은 다시 안 돌렸다) · 278(로컬 셸의 포트 스캔 — 실행 안 함).

## 반영 — 이 라운드 몫

- 가이드 219-222 — 스펙의 약속과 **지금의 사실**을 둘 다 적고 [B-152] 를 가리킨다("지금은 어떤
  플랫폼에서도 권한·위치 경고가 나오지 않는다 — 직접 확인하라"). 배선은 [B-152] 의 몫이다 —
  상태 파일 권한 표면이라 이 문서 PR 에 섞지 않는다(라운드89 R1 과 같은 이유).
- 가이드 324 — 경고의 뜻을 「실패가 아니다 · 인자 슬롯이 느슨하면 임의 실행 허가증」 으로 좁혔다.

## 저자 판단

- **이 라운드의 값은 숫자가 아니라 부류다.** 두 발견 모두 [B-101](라운드44 — `argPatternRuleCount`
  가 아무도 부르지 않는 죽은 코드였고 스펙만 경고한다고 말했다)의 **재발**이다. 순수 함수로 떼어
  시험하는 이 저장소의 규율이, 배선을 따로 세지 않으면 "시험은 초록인데 기능은 없다" 를 만든다.
  "`배선은 서버·CLI 몫`" 이라고 주석에 적힌 core 함수에 `src` 호출자가 있는지는 기계가 셀 수 있다 —
  [B-152] 를 착수할 때 그 게이트를 같이 본다.
