import type { ApprovalAnswer } from '@sentinel-ssh/core'
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server'

/** `elicitInput` 의 실패를 답으로 옮긴다. SDK 는 승인된 답이 양식과 맞지 않으면 이 코드로 던진다. */
export const unavailable = (e: unknown): ApprovalAnswer =>
  e instanceof ProtocolError && e.code === Number(ProtocolErrorCode.InvalidParams)
    ? { kind: 'unavailable', why: 'form' }
    : { kind: 'unavailable' }
