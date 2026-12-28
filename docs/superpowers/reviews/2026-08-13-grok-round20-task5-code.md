# 라운드 20 — Task 5 구현 코드 적대 검증 (Grok)

> **대상** `packages/core/src/policy/{rules,allowlist}.ts` (실물 코드) · `packages/core/test/allowlist.test.ts`
> **시점** 2026-08-13 · 구현 커밋 `697c4ac` 직후
> **수단** Grok Build 2회 — **착수 전** 스니펫 공격(T5-01~12) + **구현 후** 실물 공격(R20-01~08)
> \+ 저자 전건 실측 재현 + mutation 22종
> **결과** 사전 12건 · 사후 8건 · **치명 0** · Grok 판정 "Task 6 착수 불가" → 수정 후 해소
>
> 550 tests (구현 전 380). mutation 22종 전부 사멸.
>
> ⚠ **본문 소실**(2026-12-28 덧붙임) — T5-09 · T5-11 · R20-04 는 여기에도 저장소의 이력에도 본문이 없다. 복원하지 못한다([B-44](../backlog.md)).

---

## 0. 이 라운드가 다른 점 — Grok 을 착수 **전에** 붙였다

기존 라운드는 전부 구현 후였다. 이번엔 **타이핑하기 전에** 계획 스니펫을 공격시켰다.
스니펫이 곧 코드가 되는 미착수 태스크에서는 그쪽이 싸다.

두 번 다 값이 있었고 **성격이 달랐다**:

| | 사전(T5) | 사후(R20) |
|---|---|---|
| 잡은 것 | 계약 위반 · 목록 누락 · **테스트 공백** | 정의역 밖 입력 · 크래시 · 타입 구멍 |
| 최고 심각도 | MAJOR (경고 침묵) | **HIGH (크래시 · 와일드카드)** |
| 놓친 것 | 정의역 밖 입력 전부 | — |

**사전 검증이 사후를 대체하지 못한다.** 스니펫에는 `{}` 를 넘기는 호출자가 없었고,
`{anyOne:false}` 같은 값도 없었다 — 그건 실물에 타입 캐스트가 생긴 뒤에야 보였다.

---

## 1. 사후 발견 — HIGH 3건 (전부 저자 실측 재현)

### R20-05 · 알 수 없는 규칙 종류가 크래시한다 — `HIGH` · 확신 99

네 종류를 전부 놓치면 `rule as { pathUnder: string }` 로 떨어져 `path.posix.normalize(undefined)`
가 던진다. **그것도 인자가 절대 경로일 때만** 던져서 인자에 따라 크래시 여부가 갈렸다.

```
matchArgRule({}, '/etc/x')   → TypeError: The "path" argument must be of type string
matchArgRule({}, 'foo')      → false          ← 상대 경로면 조용히 거부
matchAllowRule({argv0:'cat', args:[{}]}, ['cat','/etc/passwd']) → 같은 TypeError
```

스키마가 `{}` 를 부팅에서 거부하므로 A단계에서는 도달하지 않는다. **그런데 전역 가드를
`matchArgRule` 안으로 옮긴 이유가 정확히 "부팅을 타지 않는 호출자"** 였다(T5-10).
그 호출자에게 크래시를 주는 것은 같은 함수가 내세우는 fail-closed 와 정반대다.

**처리** 네 종류를 다 놓치면 `false`. `pathUnder` 도 `typeof` 검사를 통과해야 한다.

### R20-06 · 키의 존재만 보고 값을 무시한다 — `HIGH` · 확신 97

```
matchArgRule({anyOne:false}, '; rm -rf /')      → true    ← 와일드카드
matchArgRule({argPattern:undefined}, 'undefined') → true  ← ^(?:undefined)$ 로 컴파일된다
```

`Object.hasOwn` 으로 프로토타입 오염(T5-03)은 막았는데, **값을 안 보는 두 번째 구멍**이
남아 있었다. `{anyOne:false}` 는 운영자가 "이 슬롯은 와일드카드가 아니다" 라고 쓴 것처럼
읽히는데 코드는 정반대로 해석한다.

**처리** `anyOne === true` 요구. `arg`·`argPattern` 은 `typeof === 'string'` 요구.

### R20-07 · 희소 배열 분기가 테스트로 잠겨 있지 않다 — `HIGH` · 확신 94

`head === undefined` / `arg === undefined` 분기는 조밀한 `string[]` 에서 도달하지 않는다.
**지워도 117건이 전부 초록이었고**, 지우면 `Buffer.byteLength(undefined)` 가 던진다.

**처리** 희소 argv·구멍 있는 args 를 "던지지 않고 false" 로 못 박는 테스트 2건.

---

## 2. 사후 발견 — MEDIUM

### R20-01 · 영원히 매칭되지 않는 규칙이 부팅을 통과한다

전역 가드가 `..` 와 4096 초과를 규칙 종류와 무관하게 먼저 거부하므로,
`{"arg": ".."}` 나 4097바이트 `arg` 로 쓴 규칙은 **등록은 되는데 절대 발동하지 않는다.**
경고도 없다. 운영자는 "왜 승인을 물어보지" 라고 생각하게 된다.

B-31 이 `pathUnder` 의 NUL·고립 서로게이트에서 세운 원칙 그대로다 —
**조용히 죽은 규칙보다 부팅 오류가 낫다.**

**처리** `schema.ts` 에 `deadRuleIssue()`. 판정 근거(`hasDotDotSegment` ·
`MAX_AUTO_ALLOW_ARG_BYTES`)를 `policy/rules.ts` 에서 **가져다 쓴다** — 부팅이
"죽었다" 고 판정하는 기준과 매칭이 실제로 거부하는 기준이 같은 함수여야 한다.
그래서 `hasDotDotSegment` 를 `allowlist.ts` 에서 `rules.ts` 로 옮겼다(잎 모듈이라 순환 없음).

### R20-02 · R20-03 · 실제 배포본 바이너리가 경고를 빠져나간다

초판 `isRiskyArgv0` 은 basename 직접 일치 또는 **끝의 버전 숫자만** 떼서 재검사했다.
숫자 뒤에 무엇이든 붙으면 전부 침묵했다 — 실측 14종:

```
python3.13t (free-threaded)  python3.12d (debug)  python3.8m (pymalloc)
php8.2-cgi   gawk-5.3.0   bash-static   pypy3   pypy3.10   lua5.4
ipython3     csh   tcsh   mksh   rbash
```

**매칭은 그대로 발동한다.** 즉 가장 위험한 형태에서 경고만 조용해진다.

**처리** 선행 알파벳 접두로 한 번 더 본다(`/^[A-Za-z]+/`). 이름 전체가 알파벳이면
접두 = 원본이므로 **새로 걸리는 것이 없다** — 오탐이 늘지 않는다는 근거가 그것이고
`envsubst`·`sshd`·`findmnt`·`zipinfo`·`makeinfo` 로 실측 확인했다.
`csh`·`tcsh`·`mksh`·`rbash`·`pypy`·`ipython`·`lua` 를 목록에 추가.

### R20-08 · 판정 순서와 경고 문구가 잠겨 있지 않다

길이 테스트가 `anyOne` 만 써서, 가드를 쪼개 exact `{arg}` 만 4096 검사를 건너뛰게
만들어도 전부 초록이었다. 판별 순서(다중 키에서 `arg` 가 이긴다)도 미고정.

**처리** exact-long → false · 다중 키 순서 · 경고 문구 3요소를 못 박는 테스트.

---

## 3. Grok 이 확인하고 그대로 둔 것

사전·사후 양쪽에서 공격했으나 무너지지 않은 것들이다. **이 목록이 없으면 무엇이 검증됐는지
알 수 없다** — 공허한 초록을 피하려고 적는다.

- **auto-allow 우회 없음.** 스펙 예시 allowlist 에 대해 경로(`/bin/df`·`./df`) · 대소문자 ·
  NFC/NFD · ZWJ(U+200B) · RTL override(U+202E) · 키릴 호모글리프(`ԁf`) 전부 fail-closed.
- **B-32 순서** — bare 선컴파일 → `^(?:p)$`. wrap-only 면 `x)|(.*)|(?:y` 가
  `rm -rf /` 를 연다(재확인).
- **4096 은 UTF-8 바이트** — `.length` 로 재는 mutant 는 한글 테스트가 죽인다.
- **POSIX `..` 가드** — `..\x`(백슬래시) · U+2024/U+FF0E(점 유사문자) · `%2f` 는
  Linux 에서 탈출이 아니다(파일명 글자이거나 디코드되지 않는다). 심링크는 문자열 접두가
  모르는 설계 한계 그대로.
- **형제 접두 거부** (`/var/logsecret/x`) · **정확 소비**(`anyRest` 부재) ·
  **cwd/env 존재 시 스킵** · **shell 은 언제나 거부**.

---

## 4. mutation 22종 — 전부 사멸

테스트가 실제로 무는지 실측했다. 초록은 증거가 아니고 **죽은 mutant 가 증거**다.

| 사전(T5) 13종 | 사후(R20) 9종 |
|---|---|
| 끝 슬래시 검사 제거 · hasOwn→in · `u` 제거 · dotAll 추가 · fail-closed 규칙검사 제거 · RISKY 목록 축소 · 전역가드 밖으로 · truthy cwd · argv0 가드 제거 · bare 선컴파일 제거 · byteLength→.length · DOT_DOT 에 `/g` · basename 제거 | 미지 종류 fail-closed 제거 · pathUnder 타입검사 제거 · anyOne 값검사 제거 · argPattern 타입검사 제거 · arg 타입검사 제거 · 알파접두 판정 제거 · 죽은규칙 argv0 검사 제거 · 길이조건 제거 (+1 SKIP: 치환 패턴 불일치) |

특히 **RISKY_ARGV0 목록 축소**가 초판에서 살아남았다 — 기존 테스트가 `timeout` 하나만
봐서 목록을 `['timeout']` 로 줄여도 초록이었다. 나머지 이름들이 주석과 같은 지위였다.
`it.each` 로 목록 전체를 잠갔다.

---

## 5. 판정

Grok 의 최종 판정은 **"Task 6 착수 불가, R20-05 를 먼저 고쳐라"** 였다.
R20-01·02·03·05·06·07·08 을 전부 반영하고 mutation 으로 확인했으므로 **해소됐다.**

**남은 것 — 이 라운드가 닫지 않은 것:**

- 교대 중복 ReDoS 잔여(`(a|aa)+`) — B-6 `DONE-PARTIAL` 그대로. 매칭에 시간 예산 없음.
- 심링크 — `pathUnder` 는 문자열 접두이며 `realpath` 를 보지 않는다. 설계 한계(스펙 §9).
- 실셸 검증 0건 — Task 13 이 유일한 경로. `test:integration` 은 지금 EXIT=1(fail-closed).
