import type { ApprovalAnswer } from '@sentinel-ssh/core'
import { ProtocolError, SdkError, SdkErrorCode } from '@modelcontextprotocol/server'

/**
 * `elicitInput` 의 실패를 답으로 옮긴다. 둘 다 SDK 가 겹쳐 쓰는 자리라 하나씩 더 봐야 갈린다. SDK 가 바뀌면
 * `stdio.test.ts` 가 진짜 SDK 로 알린다.
 *
 *   - 양식과 맞지 않는 승인과, 질문 자체를 거절한 클라이언트가 같은 코드다 — 문장이 가른다.
 *   - 시한 만료와 취소가 같은 코드(`REQUEST_TIMEOUT`)다 — 시그널이 가른다.
 */
export const unavailable = (e: unknown, signal: AbortSignal): ApprovalAnswer & { readonly kind: 'unavailable' } => {
  if (e instanceof ProtocolError && e.message.includes('Elicitation response content')) return { kind: 'unavailable', why: 'form' }
  if (e instanceof SdkError && e.code === SdkErrorCode.RequestTimeout && !signal.aborted) return { kind: 'unavailable', why: 'timeout' }
  return { kind: 'unavailable' }
}
