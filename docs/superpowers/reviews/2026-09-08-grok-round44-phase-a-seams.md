# 라운드44 — A단계 전체 훑기 (태스크 경계를 가로지르는 이음매)

**왜 이 라운드인가.** 완료 게이트가 명시적으로 요구한다: 태스크별 사후 라운드는 끝났고
(30·32·34·36·38·40·42·43, 모두 같은 축 — *"테스트 오라클이 구현의 실수를 정상 동작으로
고정하고 있지 않은가"*), **남은 것은 태스크 경계를 가로지르는 것**이다. 각 태스크는
자기 안에서 옳지만, 이음매에서 서로 다른 것을 가정할 수 있다.

**대상** 이음매 9파일 1,905줄 — `pipeline.ts`(396) · `ssh/exec.ts`(254) · `ssh/collect.ts`(282) ·
`audit/chain.ts`(410) · `output/envelope.ts`(106) · `taint/session.ts`(72) ·
`mcp-server/server.ts`(257) · `tools/exec.ts`(72) · `tools/list-hosts.ts`(56)

**축 셋** — S1 감사 begin/end 짝짓기(불변조건 1) · S2 어댑터 결과가 감사·봉투까지 그대로
가는가(불변조건 8 출력 쪽) · S3 MCP 경계의 오류 매핑.

**수단** Grok(`grok_build_delegate`, `read-only`, 기본 모델). **1회에 붙었다** — 축을 셋으로
좁히고 출력 상한을 건 것이 [B-86] 을 피한 것으로 보인다.

**판정**

```
VERDICT: are the task seams sound enough to declare Phase A 치명 0건
      — YES because every post-begin throw still writes end, MCP mapping is total
        passthrough with no stack leak, and exitCode null vs 0 survives; residual
        HIGH is abort-during-collect recorded as a clean success
```

**4건 전부 재현됐다.** 그중 셋을 고쳤고 하나는 판단이 필요해 남긴다.
**가장 값진 것은 생존 mutant** — `truncated`↔`timedOut` 을 통째로 맞바꿔도 1,051건이 초록이었다.

---

## 확인 · 수정한 것

### S44-01 · 수집 중 abort 가 정상 성공으로 세탁된다 · HIGH

**라운드43이 닫은 것과 같은 클래스다** — 구별돼야 할 것이 정상으로 기록되는 것.

재현(`collectChannel` 직접):

```
① 수집 중 abort:   exitCode=null timedOut=false truncated=false  → resolve (던지지 않음)
② 타임아웃:        exitCode=null timedOut=true
③ exit 없이 close: exitCode=null timedOut=false
```

**①과 ③이 필드로 구별되지 않는다.** 그런데 **연결 전** abort 는 `ABORTED` 를 던진다
(`exec.ts` 의 `onAbort → fail`). 같은 취소가 **어디서 일어났느냐**로 감사가 "정상 종료" 와
"취소" 로 갈렸다. 파이프라인의 마지막 abort 확인은 `begin` **앞**이 마지막이므로(R37-01)
그 뒤의 취소는 아무도 보지 않는다.

**처리** `RawResult.aborted` 를 추가하고 `collectChannel` 의 `onAbort` 가 세운다.
파이프라인이 `exec` 직후 그것을 보고 `ABORTED` 를 던진다 → 기존 catch 가
`auditIncomplete:true` + `error:'ABORTED'` 로 `end` 를 남긴다. 연결 전 경로와 이음매가 하나가 된다.

**던지지 않고 필드로 알리는 이유**: R31-02 가 "abort 는 반드시 결말이 난다"(`close()` 가
던져도)를 계약으로 못 박았고, 그것을 깨면 Promise 가 영원히 대기하는 경로가 되살아난다.
판정은 파이프라인이 한다.

### S44-02 · `coreDumped` 가 감사에 없다 · MEDIUM

`structuredContent` 에는 실리고 `AuditEvent.end` 에는 필드 자체가 없었다 —
**모델은 코어덤프를 보는데 증적은 못 본다.** 두 싱크가 같은 실행을 다르게 기록한다.

**처리** `AuditEvent.end` 에 `coreDumped?: boolean` 을 넣고 파이프라인이 싣는다.

### S44-04 · `identityFile` ENOENT 가 개인키 경로를 모델에게 준다 · MEDIUM

재현:

```
code=SSH_CONNECT_FAILED
message=identityFile 을 읽을 수 없다: Error: ENOENT: no such file or directory,
        open 'C:\operators\secret-dir\id_ed25519_PRODUCTION'
경로가 들어 있는가: 예 — 유출
```

`errorToMcpResult` 는 `e.message` 를 그대로 텍스트로 만든다(상한만 건다). 즉 **운영자의
개인키 경로가 모델 컨텍스트로 나간다.** 운영자에게 필요한 것은 **왜 못 읽었는가**이지
경로가 아니다 — 경로는 자기 설정에 이미 있다.

**처리** errno 만 싣는다: `identityFile 을 읽을 수 없다 (ENOENT) — 설정의 auth.identityFile 을 확인하라`.

### 오라클 공백 · `truncated` ↔ `timedOut` · **Grok 이 낸 것 중 가장 값진 것**

파이프라인의 세 대입(감사 · structured · 봉투)에서 두 필드를 **통째로 맞바꿔도**
유닛 1,051건이 전부 초록이었다(실측). 기존 픽스처가 둘 다 `true` 로 두거나 키만 셌기 때문이다.
잘린 출력이 타임아웃으로, 타임아웃이 잘림으로 감사에 남아도 아무도 울지 않았다.

**처리** 두 값이 **다른** 조합을 양방향으로 거는 테스트를 추가했다.

---

## 남긴 것 — 판단이 필요하다

### S44-03 · 실행 이후 예외의 catch 가 **아는** 결과를 지운다 · MEDIUM · [B-94]

`adapter.exec` 이 성공한 뒤 `taint.next`·`makeEnvelope` 가 던지면 catch 가
`exitCode:null · bytesRaw:0 · timedOut:false · taintId:null` 을 **하드코딩**한다.
주석은 "결과 필드는 모르므로 비운다" 인데 **이 절반에 대해서는 거짓**이다 —
`rawResult` 가 스코프에 있다. 재현: `timedOut:true·truncated:true·bytesRawStdout:99` 를
돌려준 어댑터 뒤에 `taint.next` 를 던지게 하면 end 는 전부 0/false 로 남는다.

**고치지 않은 이유**: try 를 둘로 쪼개는 것은 불변조건 1의 짝짓기 경로를 건드리는
**제품 결정**이다. 실 도달 확률도 낮다(봉투 nonce 충돌 ~3.7e-60, `taint.next` 는 freeze+push).
[B-94] 로 등재한다.

### S44-02 잔여 · `bytesReturned` 가 본문 join 바이트를 안 센다 · LOW · [B-95]

stderr 가 비어 있지 않으면 본문은 `stdout + "\n" + stderr` 인데 `bytesReturned` 는
`stdout.length + stderr.length` 다 — 봉투가 **자기 본문 길이보다 1 작은 값**을 선언한다.
`bytesReturned` 가 "원격이 낸 바이트" 인지 "본문 길이" 인지는 스펙 판단이라 남긴다.

---

## 공격했으나 무너지지 않은 것 (HELD)

- **`begin` 뒤의 모든 throw 가 `end` 를 남긴다.** 어댑터 던짐 · 호스트키 거부 ·
  bare `TypeError` · 봉투 던짐 · taint 던짐 전부 `auditIncomplete` + `error` 로 짝지어졌다.
  `begin` 만 남고 끝나는 경로를 못 찾았다 — B-2 의 처리가 실제로 유지되고 있다.
- **`begin` **앞**의 abort 는 `begin` 을 아예 안 쓴다.** `security` 흔적만 남는다.
- **MCP 매핑은 전량 통과(passthrough)라 놓칠 `switch` 가 없다.** `e.code` 아니면 `'UNKNOWN'`.
  `TIMEOUT`·`TRANSFER_DISABLED`·`PATH_OUTSIDE_ROOT` 는 `packages/core/src` 에서
  **한 번도 생성되지 않는다**(A단계 범위 밖). 스택 프레임은 모델에 닿지 않는다.
- **`exitCode: 0` 과 `null` 이 두 싱크의 JSON 을 왕복해도 구별된다.**
- **`truncated`·`timedOut` 은 감사와 structured 사이에서 값이 갈리지 않는다**(둘 다 쓰일 때).
  봉투 XML 에 `timedOut` 이 없는 것은 표현 차이지 값 뒤집힘이 아니다.

---

## mutant 사멸 확인

| mutant | 결과 |
|---|---|
| 파이프라인의 abort 판정 제거 | **2 failed** |
| `collect` 가 `aborted` 를 안 세운다 | **2 failed** ※ |
| 감사 `end` 에서 `coreDumped` 제거 | **1 failed** |
| `truncated` ↔ `timedOut` 맞바꾸기 | **2 failed** |
| 경로를 다시 메시지에 싣기 | **1 failed** |

※ **처음엔 살아남았다.** 파이프라인 테스트가 페이크 어댑터로 `aborted:true` 를 주입하므로
**실제 수집기의 abort 경로를 아무도 보지 않았다.** `collect.test.ts` 에 그 자리를 만들고
오탐 가드(타임아웃·정상 종료는 `aborted` 가 아니다)를 함께 걸어 죽였다.
**Grok 이 낸 목록이 아니라 내 mutation 이 잡았다** — 새 방어에 mutation 을 거는 규칙이 실제로 물었다.
