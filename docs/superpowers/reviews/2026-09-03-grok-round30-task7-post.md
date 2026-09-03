# 라운드30 — Task 7 사후 검증 (실물 코드)

> **대상** 착지한 `ssh/key-blob.ts`(38) · `ssh/trust-store.ts`(217) · `ssh/host-verifier.ts`(137) ·
> `test/host-key.test.ts`(447).
> **질문 하나** — *테스트 오라클이 구현의 실수를 그대로 고정하고 있지 않은가.*
> **판정** `VERDICT: the tests are an honest oracle — NO because mismatch and isolation oracles are one-sided`

**사전이 사후를 대체하지 못한다.** 라운드29는 계획 스니펫의 계약 위반을 잡았고,
라운드30은 착지한 **테스트**를 잡았다. 성격이 완전히 달랐다.

## 첫 위임이 죽었다 — 기록해 둔다

축 넷에 하위 질문을 잔뜩 붙인 프롬프트가 **900초 타임아웃**으로 죽었다. 스킬이 적어 둔
실패 모드 그대로다("프롬프트가 넓으면 죽는다"). **축을 하나로 좁혀** 재시도해 회수했다.
사후 라운드의 핵심 질문은 원래 하나이므로, 이 자리에서 축을 넷으로 벌린 것이 설계 실수다.

## 발견 — mutant 5종 (전건 직접 적용해 재현)

Grok 이 지목한 다섯을 **전부 실제로 적용해** 돌렸다. 결과는 갈렸다.

| # | mutant | Grok 예측 | 실측 |
|---|---|---|---|
| M1 | `knownBlob.equals(key)` → `.length === .length` | 생존 | **1 failed — 사멸** |
| M2 | `keyOf` 에서 `hostname` 탈락 | 생존 | **생존** ✅ |
| M3 | `read()` 의 읽기 오류를 전부 빈 배열로 | 생존 | 12 failed — 사멸 |
| M4 | `KEY_TYPE` 에 `CR` 허용 | 생존 | **생존** ✅ |
| M5 | 파일 저장소 `get` 이 `'local'` 고정 | 생존 | 13 failed — 사멸 |

**Grok 은 5건 중 2건이 맞았다.** 그러나 틀린 셋 중 M3·M5 는 **엉뚱한 이유로 죽었다** —
`tenantId` 거부 테스트가 `read` 안의 `assertTenantId` 를 통해 잡았을 뿐, 각각이 노린
계약(읽기 불가 파일 ≠ 미등록 · 파일 저장소의 교차 테넌트)은 **여전히 무검증**이었다.
"죽었으니 됐다" 로 넘겼으면 두 계약이 검사받지 않는 채로 남았을 것이다.

M1 도 사멸이지만 지목 자체는 옳았다: 기존 mismatch 테스트가 18B 대 19B 라
**길이만 비교해도 통과**한다. 실제 ed25519 회전 키는 길이가 같으므로 그 mutant 는
현실의 키 회전을 통째로 놓친다 — 다른 테스트가 우연히 잡았을 뿐이다.

그래서 **다섯 자리를 전부 메웠다.**

- **M1** 같은 알고리즘·같은 길이·다른 바이트(`ssh-ed25519`+`XXXX`)를 mismatch 로 잡는다
- **M2** `hostId`·`port` 가 같고 `hostname` 만 다르면 별개 신뢰 — 그리고 반대 방향도
- **M3** 대상 경로를 디렉터리로 만들어 `EISDIR` 을 주입 → `HOST_KEY_UNKNOWN` ·
  `store-unavailable` 이지 `unknown` 이 아니다
- **M4** 손목록을 버리고 **C0 · DEL · C1 전 구간을 기계로 훑는다**. 손으로 고른 표본에
  CR 이 빠져 있었던 것이 이 mutant 의 실체다
- **M5** 파일 저장소에서 `put('local')` → `get('team-a')` 가 `undefined` 이고 파일이
  실제로 둘로 갈린다

재확인: **5종 전부 사멸**한다.

```
기준선                              745 passed | 1 skipped
M1 mismatch 를 길이 비교로            2 failed
M2 keyOf 에서 hostname 탈락          1 failed
M3 읽기 오류 전부 빈 목록              13 failed
M4 KEY_TYPE 에 CR 허용               2 failed
M5 파일 저장소 get 이 local 고정        13 failed
복원 후                              745 passed | 1 skipped
```

## 살아남은 것 — 사유와 함께 남긴다

`tdd-evidence.md` 가 요구하는 자리다. 감이 아니라 실측이다.

1. **`knownBlob.equals(key)` → `sha256Fingerprint(knownBlob) === fingerprint`** — 생존.
   **등가 mutant로 본다.** 구별하려면 SHA-256 충돌이 필요하다. 등가를 지탱하는 것은
   `sha256Fingerprint` 가 43자 전체를 낸다는 테스트이고, 그 테스트가 지문 절단 mutant 를
   죽인다. 판정을 지문으로 하지 말라는 **계약 자체는 주석으로만 산다.**
2. **같은 자리 + 지문 15자 절단 비교** — 생존. 48비트라 이론상 구별 가능하지만 충돌을
   찾는 비용이 2²⁴다. 유닛 테스트로 죽일 수 있는 mutant 가 아니다.
3. **`fs.fsyncSync(fd)` 삭제** — 생존. 크래시를 OS 수준에서 주입하지 않으면 관측 불가다.
   Task 13 Docker 하네스가 유일한 경로다.

## HELD — Grok 이 공격했으나 못 넘은 것

- 미등록 → `true`(TOFU) — "미등록은 하드 실패다" 가 막는다
- `put` 에서 `frozenCopy` 제거 — "호출자가 자기 객체를 바꿔도" 가 막는다
- `store.get` 만 try — 형상 깨진 `keyBlobBase64` → `store-unavailable` 이 막는다
- `host.id`/`hostname` 라이브 참조 — "생성 뒤 host 를 바꿔도" 가 막는다
- `[1,2,3]` 이 조용히 `unknown` — R29-04 `it.each` + `kind` 단언이 막는다
- `keyOf` 에서 `port` 탈락 — "포트가 다르면 별개 신뢰다" 가 막는다
- `../evil` basename 병합 — 테넌트 `it.each` + `error-codes` 표가 막는다

## 반영

**745 passed + 1 skipped · `npm run check` 초록.** 라운드30이 연 다섯을 메운 뒤
같은 mutant 를 다시 걸어 사멸을 확인했다(위 표).

이 라운드가 남긴 교훈 하나: **"mutant 가 죽었다" 는 "그 계약이 검사받는다" 가 아니다.**
M3·M5 는 죽었지만 각자의 계약은 비어 있었다. 죽은 이유를 보지 않으면 그 구분이 사라진다.
