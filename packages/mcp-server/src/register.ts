import { z } from 'zod'
import { SentinelError, forMessage, type PipelineResult } from '@sentinel-ssh/core'
import type { ToolDef } from './tool-types.js'
import { execTool } from './tools/exec.js'
import { execShellTool } from './tools/exec-shell.js'
import { listHostsTool } from './tools/list-hosts.js'
import { TUNNEL_TOOLS } from './tools/tunnel.js'

export type { PolicyMeta, ToolDef } from './tool-types.js'

/** A단계의 MCP 툴 표면 전부. **툴 개수가 곧 공격 표면이다.** */
export const ALL_TOOLS: readonly ToolDef[] = [execTool, execShellTool, listHostsTool, ...TUNNEL_TOOLS]

/**
 * 스펙 §6-5 의 `structuredContent` 필드 집합 — **12필드**.
 *
 * `core` 의 `StructuredResult` 와 **같은 집합**이어야 한다. 갈리면 모델이 보는 계약과
 * 실제 값이 어긋나고, 그것을 잡아 줄 것이 없다 — 그래서 테스트가 두 키 집합을 대조한다.
 */
export const PipelineOutputSchema = z.object({
  hostId: z.string(),
  wireHash: z.string(),
  decision: z.string(),
  exitCode: z.number().nullable(),
  exitSignal: z.string().nullable(),
  coreDumped: z.boolean(),
  truncated: z.boolean(),
  bytesRaw: z.number(),
  bytesReturned: z.number(),
  taintId: z.string().nullable(),
  timedOut: z.boolean(),
  auditIncomplete: z.boolean(),
})

/** 오류 응답의 구조화 필드. **코드를 기계가 집을 수 있어야 한다.** */
export const ErrorOutputSchema = z.object({ code: z.string() })

export type McpToolResult = {
  readonly structuredContent: Record<string, unknown>
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  readonly isError: boolean
}

/** 모델에게 가는 오류 문자열의 상한. 진단은 감사가 갖는다. */
const MAX_ERROR_TEXT = 500

/**
 * **`PipelineResult` → MCP 응답 (B-35).** `core` 는 MCP 를 모르므로(불변조건 7) 이
 * 경계가 변환의 유일한 자리다.
 *
 * **`isError` 규칙 (스펙 §8).** 헷갈리기 쉬운 자리라 근거를 적는다:
 *
 * | 상황 | isError | 이유 |
 * |---|---|---|
 * | `exitCode !== 0` | false | 명령 실패는 **정상 결과**다. `grep` 이 못 찾은 것은 오류가 아니다 |
 * | `truncated` · `coreDumped` | false | 결과는 유효하다. 봉투 속성이 이미 말한다 |
 * | `timedOut` | **true** | 결과가 불완전하다 |
 * | `auditIncomplete` | **true** | **결말 없는 `begin` 이 남았다** |
 *
 * 마지막 줄이 계획과 다르다. 계획은 `auditIncomplete → false · 구조화 필드로만 알린다`
 * 였는데, 라운드39 R39-04 를 실측해 보니 그러면 이렇게 된다:
 *
 *     체인에 남은 것                begin
 *     structured.auditIncomplete   true
 *       ⇒ 모델이 보는 isError       false
 *       ⇒ 봉투 텍스트가 불완전을 말하는가  false
 *
 * 감사에 결말이 없는 실행이 모델에게 **깨끗한 성공**으로 보인다. 불변조건 1 의 후반이
 * MCP 경계에서 사라진다. 그래서 `isError` 를 세우고 **텍스트에도 한 줄을 붙인다** —
 * 구조화 필드는 모델이 읽는다는 보장이 없다.
 */
export function toMcpResult(r: PipelineResult): McpToolResult {
  const s = r.structured
  const notes: string[] = []
  if (s.timedOut) notes.push('[불완전] 실행이 시간 상한에 걸렸다 — 출력이 끝까지 오지 않았다.')
  if (s.auditIncomplete) {
    notes.push('[불완전] 이 실행의 증적이 온전하지 않다 — 감사에 결말이 기록되지 않았다.')
  }
  const text = notes.length === 0 ? r.text : `${notes.join('\n')}\n${r.text}`
  return {
    structuredContent: { ...s },
    content: [{ type: 'text', text }],
    isError: s.timedOut || s.auditIncomplete,
  }
}

/**
 * 예외 → MCP 오류 응답.
 *
 * **코드를 구조화 필드로 싣는다.** 계획 스니펫은 `[${code}] ${String(e)}` 텍스트 한 줄만
 * 돌려줬고, 그러면 호출자가 코드를 집으려면 정규식으로 파싱해야 한다 — 스펙 §8 이 코드로
 * 등급을 가르는데 기계가 읽을 자리가 없었다(라운드39 R39-03).
 *
 * **`detail` 은 싣지 않는다.** 그것은 감사의 것이다(B-85 가 경고한 싱크).
 *
 * ⚠ **위생도 여기서 한 번 더 건다 (라운드65 F1).** 초판 주석은 *"`core` 의 `forMessage`
 * 가 이미 상한을 걸지만 … 한 번 더 건다"* 라고 적고 **길이만** 다시 걸었다. 그런데
 * 이 자리에 오는 메시지가 전부 `forMessage` 를 거친 것이 아니다 — **`ZodError` 는
 * 거치지 않는다.** 그 메시지는 거부된 **키 이름**을 담고, 키 이름은 호출자가 고른다.
 * 실측: 여분 키 `"‮allow"` 를 보내면 U+202E 가 `content[].text` 로 그대로 나갔다.
 *
 * 이 텍스트는 **모델 컨텍스트로 나가는 마지막 표면**이다. `forMessage` 를 그대로
 * 쓴다 — 정의를 여기서 다시 만들면 이 저장소가 반복해 싸운 두 번째 해석기가 된다.
 */
export function errorToMcpResult(e: unknown): McpToolResult & { structuredContent: { code: string } } {
  const code = e instanceof SentinelError ? e.code : 'UNKNOWN'
  const message = e instanceof Error ? e.message : String(e)
  const text = `[${code}] ${forMessage(message)}`.slice(0, MAX_ERROR_TEXT)
  return { structuredContent: { code }, content: [{ type: 'text', text }], isError: true }
}
