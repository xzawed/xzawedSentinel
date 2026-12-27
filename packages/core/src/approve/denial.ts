import { SentinelError } from '../errors.js'
import type { GrantHolder, GrantStore } from './grant.js'

/**
 * **사람의 거부는 그 호스트의 열린 exec 창을 닫는다 (B-196 · 불변조건 4).** 명령 · 터널 · 전송이 같다 — 창이 열려 있으면
 * 거부당한 일을 다른 명령으로 묻지 않고 할 수 있다. 거부하는 자리는 모두 이것을 부른다.
 *
 * 닫다가 던져도 거부는 거부로 남는다. 대신 못 닫았다는 것을 감사가 말한다(`detail.windowsClosed`).
 *
 * ⚠ `who.hostId` 는 호스트 설정의 id 다 — 창이 그것으로 열린다. `allowOpen` 의 표기는 다른 유니코드 정규형일 수 있다.
 */
export function deniedByHuman(
  message: string,
  grants: Pick<GrantStore, 'decline'> | undefined,
  who: GrantHolder,
  request?: string,
): SentinelError {
  let windowsClosed: number | 'failed'
  try {
    windowsClosed = grants?.decline(who, request) ?? 0
  } catch {
    windowsClosed = 'failed'
  }
  if (windowsClosed === 0) return new SentinelError('APPROVAL_DENIED', message)
  const note =
    windowsClosed === 'failed' ? '' : ' — 이 호스트에 열려 있던 세션 창도 닫았다. 다음 명령부터 다시 묻는다'
  return new SentinelError('APPROVAL_DENIED', `${message}${note}`, { windowsClosed })
}
