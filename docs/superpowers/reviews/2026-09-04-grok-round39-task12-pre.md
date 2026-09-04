# 라운드39 — Task 12 사전 적대 검증 (계획 스니펫)

**대상** `docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md` **353~654행** (302줄).
미착수 태스크이므로 **스니펫이 곧 다음에 타이핑될 코드**다.

**수단** Grok(`grok_build_delegate`, `read-only`, 기본 모델 `grok-4.6` — 1회에 붙었다).
B-86 의 "두 번 실패하면 `grok-4.5`" 규칙은 발동하지 않았다. 라운드38의 용량 포화는
그날의 상태였고 지금은 회복돼 있다.

**판정** — `VERDICT: can Task 12 be typed from these snippets as-is — NO because handlers,
boot catch, list mapper unwritten`

전건을 직접 재현했다. **7건 중 넷은 확인, 하나는 절반만 옳고, 하나는 대부분 틀렸다.**

---

## 위임 전에 내가 먼저 실측한 것 (SDK 축)

계획이 스스로 "버전 민감 — RED에서 확인할 것" 이라고 적어 둔 축이다. Grok 에게는
재보고하지 말라고 명시했다. 스크래치 디렉터리에 실제로 설치해서 쟀다
(`npm install --ignore-scripts @modelcontextprotocol/server@2.0.0 zod@^4.2.0`).

| 계획의 주장 | 실측 |
|---|---|
| `@modelcontextprotocol/server@^2.0.0` | **맞다.** 실존하고 `2.0.0` 이 최신. deps 는 `zod ^4.2.0`·`@modelcontextprotocol/core@2.0.0` — **B-68 해소** |
| `serveStdio` | 루트가 아니라 **`@modelcontextprotocol/server/stdio`** 서브패스에 있다. 루트 89개 export 중 없다 |
| `registerTool` | 모듈 export 가 **아니다** — `McpServer` 의 **메서드**다 |
| `inputSchema: z.ZodRawShape` | 그 오버로드가 **`@deprecated`** 다: *"Wrap with `z.object({...})` instead."* 비폐기 오버로드는 `StandardSchemaWithJSON` 을 받는다 |
| `ctx.signal` | **없다.** 시그널은 **`ctx.mcpReq.signal`** 이다(`BaseContext.mcpReq.signal: AbortSignal`) |
| `MAX_TIMEOUT_MS`(1,740,000)를 "호스트 기본값이 이미 쓴다" | 맞다 — 그런데 `config/schema.ts:246` 의 **모듈 private** 이고 export 되지 않는다. 계획은 리터럴을 **손으로 다시 적는다** |
| "Expected: 8 tests PASS" | **10개**다(`it(` 실측) |
| `ALL_TOOLS` | **두 번 선언**된다(Step 3 빈 배열 · Step 4 채운 것) — 같은 파일 재선언 |
| `PipelineResult`·`SentinelError` | 스니펫이 **import 없이** 쓴다 |
| B-7 순환(`register.ts` ↔ `tools/exec.ts`) | 계획이 "선제 분리" 를 지시해 놓고 **스니펫은 분리하지 않았다** |

zod 는 `4.5.4` 가 설치됐고 `z.record(k, v)`·`z.record(v)` **둘 다** 동작한다 —
계획의 2인자 형태는 문제없다.

---

## Grok 의 7건 — 전건 재현

### R39-01 · `local-only` 가 비밀을 그대로 실어 나른다 · HIGH · **확인**

Grok: `list-hosts.ts` 는 산문뿐이고 인벤토리→공개 필드 매퍼가 없다.

```
list() 원소의 키          ["id","hostname","port","user","auth","shellFamily","defaultTimeoutMs","maxOutputBytes"]
identityFile 문자열이 결과에 있는가   true
키 경로가 결과에 있는가              true
  ⇒ 그대로 모델에 실으면            키 경로가 나간다
```

`inventory.list()` 는 **`HostConfig` 전체**를 돌려준다. `auth: {kind:'key', identityFile:
'/home/deploy/.ssh/id_ed25519'}` 가 그대로 들어 있다. 계획은 "반환은 …만" 이라고 **산문으로만**
적었고 그 투영을 하는 코드가 없다. 산문에 있는 지시는 복사되는 코드에 안 들어간다 —
라운드19 R19-03 이 이미 같은 이유로 터졌다. **B-38 이 여기서 실물로 확인됐다.**

### R39-02 · 등록 루프가 게이트 핸들러를 강제하지 않는다 · HIGH · **확인**

```
registerPipelineTool 의 본체가 있는가   false
  이름이 언급되기는 하는가              true
list-hosts.ts 의 코드 블록이 있는가     false
server.ts 의 코드 블록이 있는가         false
cli.ts 의 코드 블록이 있는가            false
ALL_TOOLS 선언 횟수                  2
```

`ToolDef` 에 `handler` 를 두지 않은 것은 옳은 설계다 — 툴이 핸들러를 직접 들면 게이트를
우회할 자리가 생긴다. 그런데 **그 대신 만들기로 한 함수의 본체가 없다.** 이름만 있다.
`local-only` 분기도, 모드 유니온을 `never` 로 닫는 코드도 없다. 파일 셋(`list-hosts`·
`server`·`cli`)이 통째로 산문이다.

### R39-03 · `errorToMcpResult` · HIGH → **절반만 옳다**

Grok 은 둘을 묶어 주장했다. **갈라서 재현했더니 하나는 틀렸다.**

**틀린 절반 — "길이 상한이 없다".** 모델이 조종할 수 있는 네 경로 전부에 5000자를 밀어
넣고 쟀다:

```
없는 호스트 (모델이 host 를 정한다)      code=HOST_NOT_FOUND       길이 113 · 5000자 반향=false
거대한 argv (allowlist 미스)           code=APPROVAL_UNAVAILABLE  길이  82 · 5000자 반향=false
거대한 env 키                          code=APPROVAL_UNAVAILABLE  길이  82 · 5000자 반향=false
NUL 인자 (인용기 거부)                  code=UNQUOTABLE_ARG        길이  60 · 5000자 반향=false
```

전부 **60~113자**다. `core` 의 `forMessage()` 가 이미 상한을 건다. 5000자는 되돌아오지
않는다. **저자 반박.**

**옳은 절반 — 오류 응답에 `structuredContent` 가 없다.** 실측 `'structuredContent' in out
=== false`. 성공 응답은 12필드를 구조화해 주는데 **오류는 텍스트 한 줄뿐**이라, 호출자가
코드를 집으려면 `[CODE] …` 를 정규식으로 파싱해야 한다. 스펙 §8 이 코드로 등급을 가르는데
기계가 읽을 자리가 없다.

### R39-04 · `isError` 가 `timedOut` 뿐 · MEDIUM → **확인, 그리고 Grok 이 말한 것보다 나쁘다**

```
체인에 남은 것                  begin              ← end 쓰기가 거절됐다
structured.auditIncomplete   true
  ⇒ 모델이 보는 isError        false
  ⇒ 봉투 텍스트가 불완전을 말하는가  false
coreDumped 실행의 isError      false
truncated 실행의 isError       false
```

**결말 없는 `begin` 을 남긴 실행이 모델에게는 깨끗한 성공으로 보인다.** 구조화 필드에
`auditIncomplete: true` 가 있긴 하지만 `isError` 도 `false` 고 **봉투 텍스트에도 한 마디가
없다.** 불변조건 1 의 후반이 MCP 경계에서 보이지 않게 된다. 계획의 `isError` 표는
`auditIncomplete → false · 구조화 필드로만 알린다` 라고 스스로 정해 놓았는데, 그 필드를
모델이 읽는다는 보장이 없다.

### R39-05 · 부팅의 `exit(1)` 그물 · HIGH → **확인, 단 근거 하나는 비현실적**

Grok 은 `configPath` 가 그물 밖이라고 했다. 던지기는 한다:

```
정상                    반환 "C:\Users\x\.sentinel-ssh\config.json"
homedir 가 빈 문자열      반환 ".sentinel-ssh\config.json"
homedir 가 undefined    ❌ TypeError: The "path" argument must be of type string
env 가 undefined        ❌ TypeError: Cannot read properties of undefined
```

**그러나 실배선에서 `process.env` 와 `os.homedir()` 는 undefined 가 되지 않는다** —
이 두 입력은 도달하지 않는다. 그 근거는 약하다.

**남는 실질은 이것이다**: `process.exit(1)` 이 1단계에만 걸려 있고 **2~6단계(경고 출력 ·
팩토리 조립 · principal · 등록 · `serveStdio`)에는 종료 배선이 없다.** 신뢰 저장소 권한
검사·감사 파일 열기·어댑터 조립은 전부 던질 수 있는 I/O 다. 거기서 던지면 **불변조건 9 가
말하는 fail-closed 가 아니라 그냥 스택트레이스**다. stdout 가드도 없다(불변조건 10).

### R39-06 · `extract` 캐스트 · HIGH → **대부분 틀렸다. core 가 이미 막는다**

Grok 이 넷을 주장했다. 셋이 재현되지 않았다:

```
argv: ['']              거부 (APPROVAL_UNAVAILABLE) · 실행됨=false
argv: ['', 'x']         거부 (APPROVAL_UNAVAILABLE) · 실행됨=false
cwd: ''                 거부 (UNQUOTABLE_ARG)       · 실행됨=false
env: {__proto__, PATH}  거부 (INVALID_ENV_KEY)      · 실행됨=false
```

`JSON.parse('{"__proto__":"x"}')` 가 자기 속성을 만드는 것은 맞다(실측 `true`) — 그런데
`assemble` 의 env 키 검사가 그것을 거부한다. `['']` 는 allowlist 를 못 맞춰 **에스컬레이션**
되고(불변조건 4 대로다) 실행되지 않는다. `cwd: ''` 는 인용기가 거부한다.
**타입 캐스트가 느슨한 것은 사실이나, 그 뒤에 검증이 있다.** 저자 반박.

**옳은 하나 — `timeoutMs` 상한(B-24).** 이것은 재현됐고 심각하다:

```
timeoutMs 2^31 이 어댑터까지 가는가    2147483648
  ⇒ core 가 스스로 상한을 거는가       아니다 — MCP 스키마가 유일한 방어
  setTimeout 이 그 값을 어떻게 다루는가  1
  (TimeoutOverflowWarning: 2147483648 does not fit into a 32-bit signed integer.
   Timeout duration was set to 1.)
```

`intent.timeoutMs` 는 **어디서도 상한이 걸리지 않는다.** 호스트의 `defaultTimeoutMs` 만
스키마가 `MAX_TIMEOUT_MS` 로 막고 있다. 거대한 값을 넣으면 타임아웃이 길어지는 게 아니라
**1ms 로 접혀 모든 명령이 즉시 `timedOut`** 이 된다 — 정반대로 동작한다. 그리고 방어가
MCP 층의 zod 하나뿐이라, B단계에서 다른 전송이 붙으면 그날 열린다.

### R39-07 · 10개 테스트가 이 태스크의 게이트를 하나도 안 고정한다 · HIGH · **확인**

```
it( 개수            10
계획이 주장하는 개수   8
```

계획의 10개가 보는 것: 모드 유니온 · exec=pipeline · list=local-only · 툴 2개 ·
`host_key` 부재 · 이름 규약 · 이름 유일 · extract 세 개.

**전부 `ToolDef` 의 *선언*이다.** 아무도 안 보는 것: 등록된 핸들러의 본체 ·
`toMcpResult`/`isError` · `errorToMcpResult` · 설정 실패의 `exit(1)` · stdout 청정 ·
principal 의 출처 · list-hosts 가 싣는 필드 · description 의 env 경고 ·
`kind`/`script` 주입 · 등록 루프의 배타성.

라운드38이 파이프라인에서 배운 것과 **정확히 같은 모양**이다 — 선언은 못 박혀 있고
그 선언이 실제로 집행되는지는 아무도 안 본다.

---

## 반영 방침

계획은 미착수이므로 `.claude/rules/doc-discipline.md` 대로 **스니펫을 고친 코드로 교체**한다
(착지분처럼 경고만 다는 것이 아니다).

1. **SDK 축** — `z.object()` 로 감싸 비폐기 오버로드를 쓴다. `serveStdio` 는 `/stdio` 에서
   가져온다. 시그널은 `ctx.mcpReq.signal`.
2. **B-24** — `MAX_TIMEOUT_MS` 를 core 에서 **export** 하고, MCP 스키마가 그것을 재사용한다.
   그리고 **core 가 스스로 상한을 건다** — MCP 스키마 하나에 기대지 않는다. 정의는 하나다.
3. **B-38** — `list-hosts` 는 화이트리스트 투영을 **코드로** 갖는다. 산문 금지.
4. **R39-02** — `registerPipelineTool` 을 실물로 쓰고, 모드 유니온을 `never` 로 닫는다.
5. **R39-04** — `isError` 규칙을 다시 정한다. 결말이 불완전한 실행을 모델이 성공으로 읽지
   않게 한다.
6. **R39-03(옳은 절반)** — 오류 응답에도 구조화 필드를 싣는다.
7. **R39-05** — 부팅 전체를 한 그물에 넣고 실패는 `exit(1)`. stdout 가드를 건다.
8. **R39-07** — 테스트는 *선언*이 아니라 *집행*을 본다.

## 저자 반박 (재현되지 않아 반영하지 않음)

- **R39-03 의 "길이 상한 없음"** — 네 경로 전부 60~113자. `forMessage` 가 이미 막는다.
- **R39-06 의 `argv:['']` · `cwd:''` · `env:{__proto__}`** — 셋 다 core 가 거부한다.
  실행에 도달하지 않는다.
- **R39-05 의 `configPath` 던짐** — `process.env`·`os.homedir()` 는 실배선에서 undefined 가
  아니다. 도달하지 않는 입력이다.
