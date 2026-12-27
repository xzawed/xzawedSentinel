import type { ApprovalAnswer } from '@sentinel-ssh/core'
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server'

/**
 * `elicitInput` 의 실패를 답으로 옮긴다. 양식과 맞지 않는 승인과, 질문 자체를 거절한 클라이언트가 같은 코드로 온다 —
 * 가르는 것은 SDK 의 문장뿐이다. 문장이 바뀌면 `stdio.test.ts` 가 진짜 SDK 로 알린다.
 */
export const unavailable = (e: unknown): ApprovalAnswer =>
  e instanceof ProtocolError && e.code === Number(ProtocolErrorCode.InvalidParams) &&
  e.message.includes('Elicitation response content')
    ? { kind: 'unavailable', why: 'form' }
    : { kind: 'unavailable' }
