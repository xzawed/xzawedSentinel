import type { AuditSink } from '../audit/chain.js'
import { whitelistDetail } from '../audit/detail.js'
import type { SentinelError } from '../errors.js'
import { forAuditDetail } from '../inventory/file-inventory.js'

/** 오류의 `detail` 에서 옮기는 키. */
const ANSWER_DETAIL_KEYS: ReadonlySet<string> = new Set(['approval', 'askedHost', 'windowsClosed'])

export type RefusedAnswer = {
  readonly tenantId: string
  readonly principalId: string
  readonly tool: string
  /** **답을 실어 온 요청이 말한 값**이다. 설정의 id 가 아니고, 물었던 요청의 것도 아니다 — 그것은 거부가 `askedHost` 로 싣는다. */
  readonly host: unknown
}

/**
 * **파이프라인 밖에서 거절한 답의 흔적 (B-164).** 승인 답이 질문과 따로 오면 그것을 받을 파이프라인이 없을 수 있다 — 만료됐거나,
 * 이미 쓴 답이거나, 물은 적이 없다. 다른 실행 전 거부와 같은 지위다: 최선 노력이고, 못 적어도 거부를 가리지 않는다.
 *
 * 인자는 툴과 호스트만 싣는다. 스크립트와 env 는 비밀을 나를 수 있다(B-33).
 */
export function recordAnswerRefusal(audit: AuditSink, who: RefusedAnswer, e: SentinelError): void {
  try {
    audit.append(who.tenantId, {
      type: 'security',
      principalId: who.principalId,
      tenantId: who.tenantId,
      code: e.code,
      detail: {
        op: 'approval.answer',
        tool: who.tool,
        ...(typeof who.host === 'string' ? { host: forAuditDetail(who.host, 128) } : {}),
        ...whitelistDetail(e.detail, ANSWER_DETAIL_KEYS),
      },
    })
  } catch {
    // 이 답으로는 아무것도 실행되지 않았다. 이 실패가 거부의 까닭을 가리면 안 된다.
  }
}
