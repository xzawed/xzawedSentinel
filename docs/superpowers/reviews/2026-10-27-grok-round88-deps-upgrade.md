# 라운드88 — 의존 상향이 경계가 기대는 동작을 바꾸는가 (1축)

- **날짜**: 2026-10-27
- **축**: 단 하나 — **"zod 4.4.3 → 4.6.7 · MCP SDK 2.0.0 → 2.3.1 이 설정 fail-closed · 툴 인자
  검증 · 승인(elicitation) 이 기대는 동작을 바꾸는가"**
- **대상**: lockfile 갱신(커밋 0df63de) ↔ 호출부 `packages/core/src/config/schema.ts` ·
  `ssh/trust-store.ts` · `packages/mcp-server/src/{register,tool-types,server,cli}.ts` · `tools/*.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · 세션 `32eb58d8-d154-4d79-a9d6-30aecc486b02`
  · 옛 버전은 `npm pack` 으로 `scratchpad/old-deps/`(gitignore)에 풀어 나란히 대조
- **기준선**: 새 버전에서 `npm run check` 1632 passed · `npm run test:integration` 95 passed
- **왜 필수인가**: zod 는 불변조건 9(설정 fail-closed)의 집행자이고 모델이 보내는 툴 인자를
  검증한다. 의존 상향은 우리 코드를 안 바꿔도 **경계 아래의 동작**을 바꾼다.

## 판정

> `VERDICT: the upgrade is SAFE for our boundaries`

넷 다 LOW 이고 **어느 것도 잘못된 설정 · 툴 인자 · 승인 아닌 elicitation 을 통과시키지
않는다.** 하나(Z1)는 오히려 조여졌다.

## 결과 — 전건 호스트에서 재현함 (§5)

옛 zod(`scratchpad/old-deps/zod-4.4.3/package/index.js`)와 새 zod 를 한 스크립트에서 불렀다:

    [old] Z1 SUCCESS
    [new] Z1 unrecognized_keys@:Unrecognized key: "__proto__"
    [old] Z2 invalid_union@:Invalid input
    [new] Z2 unrecognized_keys@:Unrecognized key: "extra"
    [old] Z3 unrecognized_keys@:Unrecognized key: "extra"
    [new] Z3 unrecognized_keys@:Unrecognized key: "extra" | custom@:superRefine ran

### Z1 · strict 객체가 자기 소유 `__proto__` 를 이제 거부한다 · LOW(조여짐) · 재현됨

`JSON.parse` 는 `__proto__` 를 **자기 소유 키**로 만든다. 4.4.3 의 strict 검사는 그 키를
건너뛰었다 — 설정 JSON 에 `"__proto__": {…}` 가 있어도 부팅이 통과했다(출력 객체에는 안
실리므로 해는 없었지만 "모르는 키는 거부한다" 의 예외였다). 4.6.7 은 `unrecognized_keys`.
닿는 곳: `ConfigSchema` · `TrustEntrySchema` · 모든 툴 `inputSchema`(전부 `.strict()`).
**시험이 없다** — `config.test.ts` 의 여분 키 시험은 `extra` 만 본다. [B-64] 는 `ENV_KEY`
경계의 `__proto__` 를 따로 막았다.

### Z2 · strict 유니언의 여분 키가 다른 코드로 보고된다 · LOW(진단) · 재현됨

`ArgRuleSchema` 의 `{arg, extra}` 가 `invalid_union / Invalid input` 대신 `unrecognized_keys`
로 나온다 — 운영자에게는 **더 나은** 문장이다. 파싱은 여전히 실패한다. 그 문안을 단언하는
시험은 없다.

### Z3 · 여분 키 뒤에도 `superRefine` 이 돈다 · LOW(진단) · 재현됨

`ConfigSchema.strict().superRefine(…)` 이 이제 여분 키 이슈 뒤에도 돌아, 부팅 stderr 에
사용자 정의 이슈가 더 붙을 수 있다(`bootFailureDetail` 은 열 건까지). 필드 수준의 중단
이슈 뒤에는 여전히 건너뛴다. 부팅은 여전히 실패한다.

### M1 · stdio 가 stdin EOF 에서 닫힌다 · LOW(수명주기) · 재현됨

    old stdio.mjs   _stdin.on("data") · _stdin.on("error")
    new stdio.mjs   + _stdin.on("end", _onstdinclose) · _stdin.on("close", _onstdinclose)

진행 중인 `elicitInput` 은 예외로 끝나고, 그것은 `elicit.ts` · `tunnel-elicit.ts` 에서
거부/물을 수 없음으로 떨어진다 — **불변조건 3(승인 불가 = DENY) 방향**이다. 기본 요청
타임아웃은 둘 다 60초로 같다. stdin EOF 중 elicitation 을 시험하는 것은 없다.

## 무너지지 않은 것 (Grok 확인)

- `.strict()` 는 보통의 모르는 키를 여전히 거부하고, `toJSONSchema` 는 여전히
  `additionalProperties: false` 를 낸다.
- `refine`·`superRefine` 은 필드 수준 중단 이슈 뒤에 여전히 건너뛰고, `too_small` 뒤에는
  여전히 돈다.
- `parseConfig` · 신뢰 저장소가 쓰는 `path`·`message` 형태가 여분 키 · `min` · `startsWith` ·
  `literal` · 정규식 · `discriminatedUnion` 에서 같다.
- `z.literal` · `startsWith('/')` · `.min` · `.default` · `z.record(string, string)` 의 파싱 결과가
  두 버전에서 같다(이중 import 대조).
- `registerTool` 은 우리 `z.object(…).strict()` 를 그대로 넘기고, `tools/call` 은 여전히
  `~standard.validate` 로 검증한다. `maxToolInputElements` 기본값은 비어 있다.
- `elicitInput` 은 `enum` + `enumNames` 를 받고, 결과는 여전히 `accept|decline|cancel`,
  accept 내용은 여전히 AJV 로 검사된다. 프로토콜 버전과 elicitation 스키마가 2.0.0 과 같다.

## 저자 반박

없다. 넷 다 재현됐고 결함이 아니라 **동작 변화의 기록**이다 — 시험으로 잠글지는 판단이다.

## 후속 (2026-10-28, 라운드89 의 순서 셋째)

**Z1 을 시험으로 잠갔다.** "모르는 키는 부팅 거부" 는 예외가 없어야 하는 약속인데 그 조여짐이
우리 코드가 아니라 의존의 동작이라, 되돌림을 막는 것은 시험뿐이다. 세 표면 모두 **유효한 입력을
통제군으로 먼저 통과시키고** 거기에 own `__proto__` 만 더했다:

    config.test.ts     최상위 · 호스트 항목 — 사유 문자열까지(": Unrecognized key: \"__proto__\"")
    host-key.test.ts   손상 표에 한 줄 + 통제군(같은 엔트리에서 __proto__ 만 빼면 읽힌다)
    register.test.ts   툴 여섯 전부 — 사유 코드가 unrecognized_keys 하나

**의존 mutant 로 RED 를 봤다** — `npm pack zod@4.4.3` 을 gitignore 된 자리에 풀고 `node_modules/zod`
를 잠시 바꿔 끼웠다(되돌림은 `finally` · 버전 대조):

    swapped zod 4.6.7 → 4.4.3
      새 시험 9 failed | 나머지 352 passed (통제군 포함)
    restored zod 4.6.7 (ok)

새 시험 아홉이 **정확히** 두 버전을 가르는 자리이고, 통제군은 두 버전 모두에서 초록이다(공모 없음).
Z2·Z3·M1 은 잠그지 않는다 — Z2·Z3 은 진단 문안이고, M1 은 라운드89 에서 저자 반박이 받아들여졌다
(리스너는 SDK 코드이고 거부 매핑은 이미 `approver.test.ts:112` · `tunnel-approver.test.ts:136` 이 죽인다).
