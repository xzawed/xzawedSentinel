import { forMessage, unavailableError, type ApprovalAnswer, type UnansweredWhy } from '@sentinel-ssh/core'
import { ProtocolError, SdkError, SdkErrorCode } from '@modelcontextprotocol/server'

/** 화면을 띄운 쪽이 답 대신 던지는 까닭. SDK 의 오류와 달리 무엇이 없었는지를 스스로 안다 — `parking.ts` 가 던진다(B-164). */
export class Unanswered extends Error {
  constructor(readonly why: UnansweredWhy) {
    super(unavailableError({ why }).message)
  }
}

type Unavailable = ApprovalAnswer & { readonly kind: 'unavailable' }

/**
 * `elicitInput` 의 실패를 답으로 옮긴다. 둘 다 SDK 가 겹쳐 쓰는 자리라 하나씩 더 봐야 갈린다. SDK 가 바뀌면
 * `stdio.test.ts` 가 진짜 SDK 로 알린다.
 *
 *   - 양식과 맞지 않는 승인과, 질문 자체를 거절한 클라이언트가 같은 코드다 — 문장이 가른다.
 *   - 시한 만료와 취소가 같은 코드(`REQUEST_TIMEOUT`)다 — 시그널이 가른다.
 */
const unavailable = (e: unknown, signal: AbortSignal): Unavailable => {
  if (e instanceof Unanswered) return { kind: 'unavailable', why: e.why }
  if (e instanceof ProtocolError && e.message.includes('Elicitation response content')) return { kind: 'unavailable', why: 'form' }
  if (e instanceof SdkError && e.code === SdkErrorCode.RequestTimeout && !signal.aborted) return { kind: 'unavailable', why: 'timeout' }
  return { kind: 'unavailable' }
}

/**
 * 위의 답을 주면서 까닭을 **운영자에게만** 알린다 — 모델에게는 나가지 않는다. **한 줄만** 낸다: 오류 객체를 통째로 찍으면
 * 거부마다 스택이 쌓여, stderr 를 읽지 않는 클라이언트에서 파이프가 차고 서버 전체가 멈춘다(B-165 F343).
 */
export const toldUnavailable = (
  e: unknown,
  signal: AbortSignal,
  warn: (message: string) => void,
  what: '실행하지' | '전송하지' | '터널을 열지',
): Unavailable => {
  const answer = unavailable(e, signal)
  if (!signal.aborted) {
    const why = answer.why === 'timeout' || e instanceof Unanswered ? unavailableError(answer).message : forMessage(e instanceof Error ? e.message : String(e))
    warn(`승인을 받을 수 없어 ${what} 않았다: ${why}`)
  }
  return answer
}
