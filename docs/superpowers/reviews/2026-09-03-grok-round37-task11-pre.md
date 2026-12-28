# 라운드37 — Task 11 사전 검증 (파이프라인 — 단일 진입점)

> **껍데기를 위임 전에 만든다**(`/grok-round` §2). 본문은 응답 회수 · 직접 재현 뒤에 채운다.
>
> ⚠ **본문 소실**(2026-12-28 덧붙임) — 채워지지 않았다. 발견 셋(R37-01~03)은 `packages/core/test/pipeline.test.ts` 의 머리말에만 있다([B-44](../backlog.md)).

## 대상

계획의 **Task 11 절 — 330~889행(560행)**. A단계에서 가장 무거운 자리다.

**사전 Grok 이 필수인 셋(7·9·11) 중 셋째.** 근거는 이것이 **불변조건 1이 실제로 집행되는
지점**이고 `inventory.resolve()` 를 호출하는 **유일한 파일**이라는 것이다.

산출 예정물: `packages/core/src/pipeline.ts` · `src/index.ts` · `test/pipeline.test.ts`.

## 이 태스크의 특수 사정 — 스니펫이 착지분과 갈렸다

Task 11 은 Task 2~10 **전부**를 소비한다. 그런데 그 열 개가 라운드28~36을 거치며 바뀌었고
계획 스니펫은 그것을 담고 있지 않다. 저자가 실측한 갈림(재보고 금지):

| 스니펫 | 착지한 실물 |
|---|---|
| `vet(op, {…})` 2인자 | `vet(op: Operation, host: ResolvedHost, input: VetInput)` **3인자** |
| `vetRecordOf(vetted)` 1인자 | `vetRecordOf(op, host)` **2인자** — 호스트 결합 검사가 목적 |
| `audit.begin` 에 `wireText` | Task 9 가 **제거**. `sourceKind`·`argvCanonical`·`script`·`cwd`·`envKeys`·`wireHash` |
| `taint.recent(3)` 이 문자열 | `TaintRef.source` 가 **구조체**(`TaintSource`) |
| `approver.request({wireText})` | B-33 싱크 ① — 같은 이유로 구조체여야 한다 |

`HostConfig` 는 `shellFamily`·`defaultTimeoutMs`·`maxOutputBytes` 를 실제로 갖는다(실측).

## B-35 — 착수 전 결정. 스펙 자기모순을 실측으로 풀었다

계획이 "착수 전에 확정하고 이 자리에 적으라" 고 요구한 둘:

**① 어디서 변환하는가** — `packages/mcp-server/src/register.ts`. 불변조건 7(`core` 의 MCP
의존 금지)이 정하므로 판단할 여지가 없다. Task 11 은 `PipelineResult` 로 끝난다.

**② `StructuredResult` 가 몇 필드인가** — 스펙이 갈려 있다(실측):

- §6-5 `structuredContent 필드 (전 원격 툴 공통)` — **12필드**
- §7-1 흐름도 — **5필드**

그런데 스펙 §11(1131행)이 "구현 상수 10종 미지정" 의 해소 지점을
**"§6-5 상수 표 + `structuredContent` 필드 집합 고정"** 이라고 스스로 지목한다.
즉 **§6-5 가 규범이고 §7-1 은 흐름도 안의 축약**이다 — 사용자 결정이 아니라 유도된다.
**12필드로 간다.** §7-1 표기는 축약임을 명시하도록 고친다.

## 수단

`grok_build_delegate` · `read-only` · **공격 축 셋**.

## 저자가 먼저 실측한 것 (재보고 금지)

- `npm run check` 초록 · 19 파일 · 907 passed + 2 skipped
- 위 표의 시그니처 갈림 다섯과 B-35 의 두 결정.
