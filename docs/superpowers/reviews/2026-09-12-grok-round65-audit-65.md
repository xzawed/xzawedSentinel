# 라운드65 — 전면 감사 5/5: MCP 표면·오류 봉투 (불변조건 7·10)

- **대상**: `register.ts` · `tool-types.ts` · `tools/{exec,exec-shell,list-hosts}.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `effort: high` · 세션 `01a093e0`
- **묻는 것**: 툴이 **게이트를 안 타고** 실행에 닿을 수 있는가 · 모델이 조종하는 것이
  **stdout 이나 오류 봉투 밖으로** 나갈 수 있는가

**판정: `SURFACE-HOLDS`.** 이번 감사에서 **유일하게 구조가 버틴 라운드**다.
LOW 하나만 나왔고 그것도 **주석이 주장하는 성질을 안 지키는** 형태였다.

## 버틴 것 — 근거와 함께

- **핸들러는 `policy.mode` 에서만 나온다.** `ToolDef` 는 4필드이고 `handler` 가 없다
  (실측: 여섯 툴 전부 `["name","description","inputSchema","policy"]`). 캐스트로 모드를
  밀어 넣으면 `server.ts` 의 `never` 분기가 **`registerTool` 전에 던진다** — 컴파일
  절반과 **런타임 절반**이 둘 다 있다. 레퍼런스가 여기서 무게이트 RCE 가 됐다
- **`kind` 는 코드가 정한다.** argv 툴에 `{kind:'shell', script:…}` 를 밀면
  `ZodError unrecognized_keys`, 셸 툴에 `argv` 를 밀어도 같다
- **타입 혼동 전부 거부**: `argv` 를 문자열·중첩 배열·구멍 있는 배열·`{0,length}` 로,
  `script`/`host` 를 배열·숫자로, `timeoutMs` 를 `"5000"`·`1.5` 로 — 전부 `invalid_type`
- **JSON `__proto__` 는 자기 키라 `.strict()` 가 안 막지만 `intent.kind` 는 `exec` 그대로다**
- **오류 봉투를 벗어나지 못한다**: `null`·문자열·`{code:'ALLOW'}`·가짜 `Error.code` 전부
  `{isError:true, structuredContent:{code}}` (가짜 코드는 `UNKNOWN` 으로 접힌다)
- **이 경로에 `console.log`/`process.stdout.write` 가 없다**
- **`packages/core` 에 MCP import 0건** — 불변조건 7 성립

## F1 · 오류 텍스트가 기만 코드포인트를 그대로 나른다 · LOW · conf 95 — 반영

`errorToMcpResult` 의 주석은 *"`core` 의 `forMessage` 가 이미 상한을 걸지만 … 여기가
마지막 관문이라 한 번 더 건다"* 라고 적고 **길이만** 다시 걸었다.

그런데 **이 자리에 오는 메시지가 전부 `forMessage` 를 거친 것이 아니다** — `ZodError` 는
거치지 않고, 그 메시지는 거부된 **키 이름**을 담으며 키 이름은 호출자가 고른다.
실측: 여분 키 `"\u202eallow"` 를 보내면 U+202E 가 `content[].text` 로 그대로 나갔다.

이 텍스트는 **모델 컨텍스트로 나가는 마지막 표면**이다. `file-inventory.ts` 의
`DECEPTIVE` 주석이 BiDi·zero-width·C1 의 위험을 이미 적어 두었다.

**고침**: `forMessage(message)` 를 태운다 — **정의를 다시 만들지 않는다**(두 번째 해석기).
mutation 1/1 사멸.

    VERDICT: SURFACE-HOLDS — gates hold; dirty error text stays wrapped
