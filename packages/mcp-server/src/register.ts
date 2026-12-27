import { STDIO_DEFAULT_MAX_BUFFER_SIZE } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { SentinelError, forAuditDetail, forMessage, type PipelineResult, type TransferResult } from '@sentinel-ssh/core'
import type { ToolDef } from './tool-types.js'
import { execTool } from './tools/exec.js'
import { downloadTool } from './tools/download.js'
import { execShellTool } from './tools/exec-shell.js'
import { listHostsTool } from './tools/list-hosts.js'
import { TUNNEL_TOOLS } from './tools/tunnel.js'
import { uploadTool } from './tools/upload.js'

export type { PolicyMeta, ToolDef } from './tool-types.js'

/** A단계의 MCP 툴 표면 전부. **툴 개수가 곧 공격 표면이다.** */
export const ALL_TOOLS: readonly ToolDef[] = [execTool, execShellTool, listHostsTool, ...TUNNEL_TOOLS, uploadTool, downloadTool]

/**
 * 스펙 §6-5 의 `structuredContent` 필드 집합.
 *
 * `core` 의 `StructuredResult` 에 `text` 를 더한 집합이어야 한다. 갈리면 모델이 보는 계약과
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
  bytesRawStdout: z.number(),
  bytesReturnedStdout: z.number(),
  bytesRawStderr: z.number(),
  bytesReturnedStderr: z.number(),
  taintId: z.string().nullable(),
  timedOut: z.boolean(),
  noExitStatus: z.boolean(),
  outputCut: z.boolean(),
  auditIncomplete: z.boolean(),
  text: z.string(),
})

/** 오류 코드가 실리는 `_meta` 열쇠. **코드를 기계가 집을 수 있어야 한다**(R39-03) — 본문을 파싱시키지 않는다. */
export const ERROR_CODE_META = 'sentinel-ssh/code'

type Text = readonly { readonly type: 'text'; readonly text: string }[]
/**
 * **본문에 적은 말은 `structuredContent` 에도 있어야 한다 (B-208).** 그것이 있으면 본문을 버리는 클라이언트가 있다(Claude Code 2.1.358
 * 실측) — 명령의 출력과 봉투가 그렇게 사라졌다. 본문만 읽는 클라이언트도 있어 본문도 남긴다. 예외는 `ROOM` 에 있다.
 */
export type McpToolResult = {
  readonly structuredContent: Record<string, unknown>
  readonly content: Text
  readonly isError: boolean
}
/**
 * **오류에는 `structuredContent` 가 없다 (B-187).** 있으면 광고한 `outputSchema` 를 어기고, 공식 SDK 1.x 클라이언트는
 * 오류에도 그 스키마를 대어 본문째 버린다 — 사람의 거부가 「스키마 오류」 로 모델에게 간다(실측 1.26.0).
 */
export type McpErrorResult = {
  readonly _meta: Readonly<Record<string, string>>
  readonly content: Text
  readonly isError: true
}

/** 모델에게 가는 오류 문자열의 상한. 진단은 감사가 갖는다. */
const MAX_ERROR_TEXT = 500
/** 우리가 쓴 문장의 길이. 이름의 상한(64)을 쓰면 무엇을 해야 하는지가 잘려 나간다(B-171 F76). */
const SENTENCE_MAX = 300
/** 운영자가 찾아가 치울 이름. 자르면 찾을 수 없다. */
const LEFT_MAX = 4096
/**
 * 출력에 쓸 수 있는 한 줄의 크기. SDK 의 클라이언트는 이 상한을 넘는 줄에 **연결을 끊는다** — 명령은 이미 돌았고 그 뒤의 호출도 전부
 * 실패한다. 뺀 것은 나머지 필드와 결말의 문장, 그리고 같은 읽기(64 KiB)에 딸려 온 다음 응답의 자리다 — 클라이언트는 줄이 아니라 버퍼를 센다. 기본 상한(`maxOutputBytes`)의 출력은 두 번 실어도 여기 닿지 않는다.
 */
const ROOM = STDIO_DEFAULT_MAX_BUFFER_SIZE - 128 * 1024
const ONLY_IN_BODY = '[알림] 출력이 커서 두 번 싣지 못했다 — content 에만 있다. 명령은 돌았다. 출력을 못 봤으면 그것을 줄이거나 원격의 파일로 돌린다.'
const NO_ROOM = '[불완전] 출력이 한 번에 보낼 수 있는 크기를 넘어 버렸다. 명령은 돌았다. 출력을 줄이거나 원격의 파일로 돌린다.'
const NO_ENDING = '[불완전] 이 실행의 증적이 온전하지 않다 — 감사에 결말이 기록되지 않았다.'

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
 * | `noExitStatus` | **true** | 도중에 끊겼다 — 끝났는지 모른다 (B-167) |
 * | `outputCut` | **true** | 출력이 오는 도중 끊겼다 — 종료 코드가 0 이어도 뒤가 없다 (B-191) |
 * | 출력이 한 줄에 안 실림 | **true** | 결과에 출력이 없다 (B-208) |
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
  if (s.timedOut) {
    // 까닭은 적지 않는다. 자식이 출력을 물고 있을 수도, 기다리기를 멈추며 채널을 닫아서 끝났을 수도 있다.
    const over = s.exitCode !== null || s.exitSignal !== null
    notes.push(
      `[불완전] 시간 상한에 걸려 기다리기를 멈췄다 — ${over ? '명령은 끝났지만 출력을 다 받지 못했을 수 있다' : '원격 명령은 계속 돌고 있을 수 있다'}.`,
    )
  }
  if (s.noExitStatus) {
    notes.push('[불완전] 종료 상태 없이 연결이 닫혔다 — 명령이 끝났는지 알 수 없다. 계속 돌고 있을 수 있다.')
  } else if (s.outputCut) {
    notes.push('[불완전] 출력이 오는 도중 연결이 끊겼다 — 명령은 끝났지만 뒤쪽 출력을 받지 못했다.')
  }
  if (s.auditIncomplete) {
    notes.push(NO_ENDING)
  }
  /**
   * **어떻게 끝났는지도 본문이 말한다 (B-188).** 봉투는 출력만 담아서, 본문만 읽는 모델에게는 `exit 7` 과 `exit 0` 이
   * 같은 글이었다(실측). 봉투 **밖**에 적는다 — 원격의 말이 아니라 우리의 말이다. 신호 이름은 수집기가 걸렀다.
   */
  if (s.exitSignal !== null) notes.push(`[종료] 신호 ${s.exitSignal}${s.coreDumped ? ' · 코어 덤프' : ''}`)
  else if (s.exitCode !== null && s.exitCode !== 0) notes.push(`[종료] 종료 코드 ${String(s.exitCode)}`)
  const size = Buffer.byteLength(JSON.stringify(r.text))
  const lost = size > ROOM
  const say = (body: string): string => [...notes, body].join('\n')
  const text = say(lost ? NO_ROOM : r.text)
  return {
    structuredContent: { ...s, text: !lost && size * 2 > ROOM ? say(ONLY_IN_BODY) : text },
    content: [{ type: 'text', text }],
    isError: s.timedOut || s.noExitStatus || s.outputCut || s.auditIncomplete || lost,
  }
}

/**
 * 전송 결과 → MCP 응답. 첫 줄은 **한 일**만 말한다 — 확인하지 않은 것을 확인했다고 읽히면 모델이 그 바이트를 믿는다
 * (GOVERNANCE §2-2). 결과의 이름들도 `core` 의 것을 그대로 쓴다.
 */
export function toTransferResult(r: TransferResult): McpToolResult {
  const did =
    r.direction === 'upload'
      ? 'posix-rename 이 성공했다 — 그 이름 뒤의 바이트는 확인하지 않았다'
      : '로컬에 새 파일을 만들었다 — 원격에서 온 바이트이고 봉투가 보지 않았다'
  const note = r.auditIncomplete ? `${NO_ENDING}\n${did}` : did
  return {
    structuredContent: { ...r, note },
    content: [{ type: 'text', text: `${note}\n${JSON.stringify(r, null, 2)}` }],
    isError: r.auditIncomplete,
  }
}

/**
 * 예외 → MCP 오류 응답.
 *
 * **코드를 `_meta` 로 싣는다.** 계획 스니펫은 `[${code}] ${String(e)}` 텍스트 한 줄만
 * 돌려줬고, 그러면 호출자가 코드를 집으려면 정규식으로 파싱해야 한다 — 스펙 §8 이 코드로
 * 등급을 가르는데 기계가 읽을 자리가 없었다(라운드39 R39-03).
 *
 * **`detail` 은 싣지 않는다.** 그것은 감사의 것이다(B-85 가 경고한 싱크).
 *
 * ⚠ **위생도 여기서 한 번 더 건다 (라운드65 F1).** 초판 주석은 *"`core` 의 `forMessage`
 * 가 이미 상한을 걸지만 … 한 번 더 건다"* 라고 적고 **길이만** 다시 걸었다. 그런데
 * 이 자리에 오는 메시지가 전부 `forMessage` 를 거친 것이 아니다 — **`ZodError` 는
 * 거치지 않는다.** 그 메시지는 거부된 **키 이름**을 담고, 키 이름은 호출자가 고른다.
 * 실측: 여분 키 `"\u202eallow"` 를 보내면 U+202E 가 `content[].text` 로 그대로 나갔다.
 *
 * 이 텍스트는 **모델 컨텍스트로 나가는 마지막 표면**이다. `forMessage` 를 그대로
 * 쓴다 — 정의를 여기서 다시 만들면 이 저장소가 반복해 싸운 두 번째 해석기가 된다.
 */
/**
 * **운영자가 지금 알아야 하는 실패 (B-137 · 라운드73).**
 *
 * 실측(2026-09-13): 감사가 죽은 상태로 `ssh_exec` 을 부르면 **모델은 전부 보고
 * 운영자는 아무것도 못 봤다** — `io.stderr` 도 `process.stderr` 도 비어 있었다.
 * 라운드73 이 그 형태가 감사만이 아님을 보였다: `HOST_KEY_MISMATCH` 도 같았다.
 * **불변조건 2 의 하드 실패**, 즉 중간자일 수 있는 사건이 그렇게 침묵했다.
 *
 * 실행은 거부되므로 **fail-open 이 아니다.** 깨지는 것은 **조치 가능성**이다.
 *
 * ⚠ **집합을 좁게 잡는다.** `POLICY_DENIED` 처럼 제품이 **제 일을 한** 실패까지
 * 찍으면 운영자 로그가 그것으로 덮이고, 그때 진짜 신호가 묻힌다. 여기 있는 것은
 * 전부 **사람이 손을 대야 풀리는** 것이다:
 *
 * | 코드 | 운영자가 할 일 |
 * |---|---|
 * | `HOST_KEY_MISMATCH` | 중간자를 의심하고 키를 확인한다 (불변조건 2) |
 * | `HOST_KEY_UNKNOWN` | 저장소는 멀쩡하고 이 호스트가 없다 — `trust add` 한다 |
 * | `TRUST_STORE_UNREADABLE` | **고칠 것은 파일이다** — `trust add` 를 하지 않는다 |
 * | `HOST_KEY_MALFORMED` | 해석 불가한 키가 왔다 — 중간자를 의심한다 (재시도가 아니다) |
 * | `AUDIT_WRITE_FAILED` | 감사가 죽었다 — 권한·용량을 고친다 (불변조건 1) |
 * | `CONFIG_INVALID` | 부팅 뒤에 났다면 설정 파일이 바뀐 것이다 (불변조건 9) |
 * | `NOT_VETTED` · `INTERNAL` | 불변조건이 깨졌다 — 버그다 |
 * | `SSH_CONNECT_FAILED` | 에이전트·키·주소·방화벽 — 전부 사람이 고친다 |
 * | `SFTP_UNSUPPORTED` | 그 서버의 sshd 에 SFTP 나 `posix-rename` 이 없다 — 켜거나 그 호스트로는 전송하지 않는다 |
 *
 * 코드 하나가 둘로 갈리는 것은 여기 넣지 않는다. 천장 거부(`PATH_PROTECTED`)는 대개 모델이 다른 이름을 고르면 되고,
 * 운영자만 고칠 수 있는 것에는 `core` 가 `detail.operator` 를 싣는다 — 통보기가 그것을 함께 본다.
 *
 * ⚠ **`SSH_CONNECT_FAILED` 는 라운드73 이 지목했는데 그때 안 넣었다** — 리뷰 표에는
 * "채택" 이라고 적고 집합에는 안 넣었다(라운드74 가 실측으로 잡았다). 그래서 연결
 * 실패는 그 라운드 뒤에도 운영자에게 침묵했다. **표에 적는 것과 코드에 넣는 것은
 * 다른 일이다.**
 */
export const OPERATOR_VISIBLE_CODES: ReadonlySet<string> = new Set([
  'HOST_KEY_MISMATCH',
  'HOST_KEY_UNKNOWN',
  // B-130 · 라운드79. **집합과 위 표를 같이 고친다** — 라운드74 가 표만 고쳤다.
  'TRUST_STORE_UNREADABLE',
  'HOST_KEY_MALFORMED',
  'AUDIT_WRITE_FAILED',
  'CONFIG_INVALID',
  'NOT_VETTED',
  'INTERNAL',
  'SSH_CONNECT_FAILED',
  'SFTP_UNSUPPORTED',
])

/**
 * **같은 사유를 반복해 찍지 않는다.** 모델은 같은 요청을 수십 번 보낼 수 있고,
 * 매번 찍으면 운영자 로그가 덮인다 — **죽은 로그는 곧 꺼진다.**
 *
 * 억제 키는 `코드 + 호스트`다. 호스트가 다르면 다른 사건이다 — 한 호스트의
 * 불일치가 다른 호스트의 불일치를 가리면 안 된다. `operator` 도 같은 까닭으로 키에 든다 —
 * 코드가 같아도 고칠 것이 다르다. 남은 파일의 이름도 든다 — 하나씩 치워야 하는데 묶으면 둘째 이름을 아무도 말하지 않는다.
 * 이름마다 실제로 남은 파일이 하나 있고 전송마다 사람이 승인하므로, 모델이 이것으로 로그를 덮지 못한다.
 *
 * ⚠ **억제는 프로세스 수명이다.** 재시작하면 다시 한 번 찍는다. 그것이 의도다 —
 * 운영자가 서버를 다시 띄웠다는 것은 문제를 보러 왔다는 뜻이다.
 */
export function createFailureNotifier(warn: (message: string) => void): (e: unknown, hostId?: string) => void {
  const seen = new Set<string>()
  return (e, hostId) => {
    if (!(e instanceof SentinelError)) return
    const operator = e.detail?.['operator']
    if (!OPERATOR_VISIBLE_CODES.has(e.code) && typeof operator !== 'string') return
    const where = hostId ?? '?'
    const key = JSON.stringify([e.code, where, operator, e.detail?.['localLeft']])
    if (seen.has(key)) return
    /**
     * **`detail` 을 여기서는 싣는다.** 모델에게 가는 응답과 달리(B-85) 이쪽은
     * 운영자의 터미널이고, 지문 없이 "다르다" 만 보면 할 수 있는 것이 없다.
     * 다만 **정제는 거친다** — 원격이 고른 바이트가 그대로 터미널에 닿으면 안 된다.
     */
    const extra = detailLine(e)
    warn(`[${e.code}] ${where}: ${forMessage(e.message, SENTENCE_MAX)}${extra}`)
    // 보낸 뒤에 적는다 — 실패한 통보를 보낸 것으로 치지 않는다(B-165 F344).
    seen.add(key)
  }
}

/** 운영자에게만 보이는 보조 정보 — 지문 · 라이브러리 원문 · 까닭의 이름 · 치울 것의 자리. */
function detailLine(e: SentinelError): string {
  const d = e.detail
  if (d === undefined) return ''
  const parts: string[] = []
  /**
   * `why` 는 라이브러리 원문이다 (B-139) — 모델 문안에서는 뺐지만 **운영자에게는
   * 그것이 실제 진단**이다. `forMessage` 가 제어문자와 길이를 막는다.
   */
  for (const k of ['known', 'offered', 'fingerprint', 'why', 'operator']) {
    const v = d[k]
    if (typeof v === 'string') parts.push(`${k}=${forMessage(v, SENTENCE_MAX)}`)
  }
  // 따옴표로 감싸면 Windows 경로의 `\` 가 두 겹이 된다. 운영자가 그대로 붙여 넣을 이름이다.
  const left = d['localLeft']
  if (typeof left === 'string') parts.push(`localLeft=${forAuditDetail(left, LEFT_MAX)}`)
  return parts.length === 0 ? '' : ` (${parts.join(' ')})`
}

export function errorToMcpResult(e: unknown): McpErrorResult {
  const code = e instanceof SentinelError ? e.code : 'UNKNOWN'
  const message = e instanceof Error ? e.message : String(e)
  const text = `[${code}] ${e instanceof SentinelError ? forMessage(message, SENTENCE_MAX) : forMessage(message)}`.slice(0, MAX_ERROR_TEXT)
  return { _meta: { [ERROR_CODE_META]: code }, content: [{ type: 'text', text }], isError: true }
}
