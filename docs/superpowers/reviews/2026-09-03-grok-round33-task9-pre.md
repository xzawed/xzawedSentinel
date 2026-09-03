# 라운드33 — Task 9 사전 검증 (감사 해시 체인)

> **껍데기를 위임 전에 만든다**(`/grok-round` §2). 본문은 응답 회수 · 직접 재현 뒤에 채운다.

## 대상

계획의 **Task 9 절 — 293~810행(518행)**. 미착수이므로 스니펫이 곧 다음에 타이핑될 코드다.

**사전 Grok 이 필수인 셋(7·9·11) 중 둘째**다. 근거는 보안 불변조건 1 — `audit.begin` 기록
실패는 툴 거부이고, **무감사 실행은 없다.** 감사가 거짓을 말하면 나머지 아홉 개 불변조건의
증거가 사라진다.

산출 예정물: `packages/core/src/audit/redact.ts` · `audit/chain.ts` · `test/audit.test.ts`.

## 수단

`grok_build_delegate` · `read-only` · **공격 축 셋**.
라운드30이 넷으로 벌렸다가 900초 타임아웃을 실측했고 라운드31·32가 셋·하나로 회수했다.

## 저자가 먼저 실측한 것 (재보고 금지)

- `npm run check` 초록 · 17 파일 · 797 passed + 1 skipped
- **`file()` 이 `path.basename(t)` 로 중화한다** — 라운드29가 신뢰 저장소에서 잡은 것과
  **같은 자리**다(`../evil` 이 거부되지 않고 `evil.jsonl` 로 바뀌어 두 테넌트가 한 감사
  파일을 공유한다). Task 7 이 `isValidTenantId` 를 단일 술어로 세웠으므로 그것을 쓴다.
- 스니펫이 `forMessage` 를 부르는데 그 함수는 `inventory/file-inventory.ts` 의 모듈
  private 다 — 계획이 이미 경고한 클래스이고 `tsc` 가 문다.
- `tailOf` 가 `verifyChain(rows)` 를 **앵커 없이** 부른다 — B-46 이 그것으로는 꼬리
  절단·파일 통째 삭제를 못 잡는다고 이미 적었다.
- **B-33 이 이 태스크의 핵심 결함**이고 `begin` 이 `wireText` 를 그대로 싣는 것이 그 실체다.

**판정** `VERDICT: type these snippets as-is — NO because tenant unbound, cache forks, redact holes`

## 발견 — 전건 직접 재현 (계획 스니펫을 전사해 node 로)

### R33-01 | 해시가 파티션 키를 안 묶는다 | HIGH | conf 95

`append(tenantId, event)` 의 `tenantId` 를 **파일 이름으로만** 쓰고, 해시에 들어가는
`tenantId` 는 이벤트가 들고 온 값이다.

```
해시가 덮는 필드    decision,hostId,inventoryEpoch,policyEpoch,prevHash,
                 principalId,seq,tenantId,ts,type,wireHash,wireText
other.jsonl 에 쓴 레코드의 tenantId   local        ← 파일과 주장이 갈린다
a.jsonl → copied.jsonl 검증          {"ok":true}   ← 재해시 없이 통과
end 레코드에 tenantId 가 있는가        false        ← 아무 체인에나 꽂힌다
```

즉 레코드가 **어느 체인에 속하는지**가 해시로 고정되지 않았다.

### R33-02 | warm tail 캐시가 파일과 갈린다 | HIGH | conf 95

```
절단 뒤 append 가 성공하는가        true (seq 2 를 빈 파일에)
  파일 검증                      {"ok":false,"brokenAt":1,"reason":"seq"}
서버+CLI 순차 기록 후 seq 열        1,2,2
  검증                          {"ok":false,"brokenAt":3,"reason":"seq"}
```

Task 12 가 서버와 CLI 를 같은 디렉터리에 놓는다 — 가정이 아니라 **예정된 구성**이다.

### R33-03 | `redact` 의 구멍 셋 | HIGH | conf 95

```
__proto__ 입력 후 own 키         ok            ← 나머지가 사라졌다
  r.polluted (상속)              true
  Object.prototype 전역 오염      false         ← 과장하지 않는다
DAG(같은 객체 두 번) 의 b          "[circular]"  ← 순환이 아닌데
Buffer 값                       {"k":{"0":104,"1":117,…}}  ← 평문 그대로
해시 입력에 비밀이 있는가            false
⚠ 저장 바이트에 비밀이 있는가        true          ← 해시가 안 덮는 바이트가 파일에 남는다
```

마지막이 가장 나쁘다. 해시는 `canonicalJson`, 저장은 `JSON.stringify` 였고 `toJSON` 이
둘을 갈라놨다.

## RECOMMENDATION — `begin` 이 무엇을 남길 것인가 (B-33)

Grok 의 판단을 그대로 채택했다. 요지 셋:

- **`wireHash` 하나로는 부족하다.** 원본 intent 가 없는 감사자는 그 해시로 아무것도
  복원하지 못한다. 다만 불변조건 8의 집행점은 **동결된 `Operation` 과 어댑터**이지
  디스크의 해시가 아니므로, 로그는 "커밋먼트 + 사람이 읽을 재료" 면 된다.
- **`argvCanonical` 하나로도 부족하다.** `kind:'shell'` 은 argv 가 비어 있고
  **스크립트가 곧 와이어**다 — argv 만 남기면 명령이 통째로 증발한다.
- **`argvCanonical` 도 샌다.** `curl -H 'Authorization: Bearer …'` ·
  `psql postgresql://u:hunter2@…`. 이것은 감사 설계로 못 막는다 — **툴 스키마가 비밀을
  `env` 로만 받게 미는 것**이 처방이고, IR 비용으로 문서화한다.

남기는 것: `sourceKind` · `argvCanonical`(exec) · `script`(shell) · `cwd` ·
`envKeys`(이름만) · `wireHash` · `decision` · epochs.
금지: **env 값 · raw `wireText`.**

`sourceKind` 가 초판에 없었다는 것도 Grok 이 짚었다 — exec 과 shell 이 같은 `wire.text`
를 가질 수 있으므로 구분이 레코드에 있어야 한다.

## HELD

- 재해시 없는 중간 삭제·재배열·접두 삭제는 `prevHash` + `seq` + `hashOf` 에 걸린다
- 재해시 없이 필드를 더하면 `rest` 에 들어가 탐지된다
- `appendFileSync` 성공 후 프로세스 사망 → 새 싱크가 파일을 읽어 seq 가 이어진다
- 찢긴 마지막 줄은 파싱에서 `AUDIT_WRITE_FAILED`(fail-closed)
- `Object.prototype` 전역 오염은 이 스니펫에서 일어나지 않는다

## 예정 테스트 개수

`it(` 16개인데 계획 Step 4 는 `Expected: 15 tests PASS` 라고 적는다. B-33 추가 후 미갱신이다.
그리고 파일 싱크 테스트는 **2개뿐**이라 손상·tail 캐시·0600·경로·다중 writer·`fsync`·
`read()` verify·EACCES≠ENOENT·찢긴 줄·warm truncate 가 **전부 커버 0** 이었다.

## 반영

RED(모듈 없음) 확인 → 최소 구현 → GREEN. **797 → 842 passed.**
mutation 13종 중 11종 즉시 사멸, 생존 둘은 라운드34 문서에 처리를 적었다.
