import { SentinelError } from '../errors.js'
import { forMessage } from '../inventory/file-inventory.js'
import type { GrantHolder, GrantPerson, GrantStore } from './grant.js'

/**
 * 한 요청에 묶인 사람의 거부. **묻기 전에** 묶는다 — 답이 그 요청이 끝난 뒤에 올 수 있고, 그때는 어느 호스트의 어느 명령이었는지 물어볼
 * 곳이 없다(B-164).
 *
 * 질문이 끝난 뒤에 온 거부면 어떻게 끝났는지를 준다. 창은 똑같이 닫고, 물었던 호스트의 이름을 말한다 — 그 답은 다른 호스트를 부르는
 * 요청에 실려 올 수 있다. `'used'` 면 앞의 것이 돌았을 수 있다는 말을 더한다. `'timeout'`(만료)과 `'unasked'`(답 없이 중단)는 아무것도
 * 돌지 않은 것이다.
 */
export type Refuse = (after?: 'timeout' | 'used' | 'unasked') => SentinelError

const closedOn = (host: string): string => ` — ${host}에 열려 있던 세션 창도 닫았다. 다음 명령부터 다시 묻는다`
const EVERY_HOST = ' — 모든 호스트에 열려 있던 세션 창을 닫았다. 다음 명령부터 다시 묻는다'
const AFTER_USED =
  ' — 앞서 온 답이 승인이었으면 그것은 돌았거나 돌고 있을 수 있고 이 거부가 멈추지 않는다. 열린 터널은 ssh_tunnel_close 로 닫는다'

/**
 * **사람의 거부는 열린 exec 창을 닫는다 (B-196 · 불변조건 4).** 명령 · 터널 · 전송이 같다 — 창이 열려 있으면 거부당한 일을 다른 명령으로
 * 묻지 않고 할 수 있다. 거부하는 자리는 모두 이 파일을 지난다.
 *
 * 닫다가 던져도 거부는 거부로 남는다. 대신 못 닫았다는 것을 감사가 말한다(`detail.windowsClosed`).
 */
function closing(
  message: string,
  note: string,
  close: () => number,
  said: { readonly approval?: 'used' | 'unasked'; readonly askedHost?: string } = {},
): SentinelError {
  let windowsClosed: number | 'failed'
  try {
    windowsClosed = close()
  } catch {
    windowsClosed = 'failed'
  }
  const detail = { ...said, ...(windowsClosed === 0 ? {} : { windowsClosed }) }
  return new SentinelError(
    'APPROVAL_DENIED',
    windowsClosed === 0 || windowsClosed === 'failed' ? message : `${message}${note}`,
    Object.keys(detail).length === 0 ? undefined : detail,
  )
}

/**
 * 요청 하나의 거부를 묶는다. 부르는 자리에서 클로저를 만들지 않는다 — 묶인 거부는 답을 기다리는 동안과 그 뒤에도 기억되고, 그 자리의
 * 클로저는 업로드 버퍼까지 붙잡을 수 있다.
 *
 * ⚠ `who.hostId` 는 호스트 설정의 id 다 — 창이 그것으로 열린다. `allowOpen` 의 표기는 다른 유니코드 정규형일 수 있다.
 */
export function denial(message: string, grants: Pick<GrantStore, 'decline'> | undefined, who: GrantHolder, request?: string): Refuse {
  return (after) =>
    closing(
      after === 'used' ? `${message}${AFTER_USED}` : message,
      closedOn(after === undefined ? '이 호스트' : `물었던 호스트 ${forMessage(who.hostId)} `),
      () => grants?.decline(who, request) ?? 0,
      after === undefined ? {} : { ...(after === 'used' ? { approval: after } : {}), askedHost: who.hostId },
    )
}

/**
 * 서버가 모르는 질문의 거부 — 재시작 전의 화면이거나 잊을 만큼 오래된 것이다. 어느 호스트의 무엇을 거부했는지 몰라 그 사람의 창을 모두
 * 닫는다. 거부한 명령을 기억하지는 못한다.
 */
export function deniedUnasked(grants: Pick<GrantStore, 'declineAll'> | undefined, who: GrantPerson): SentinelError {
  return closing(
    '거부를 받았지만 어느 질문의 답인지 모른다 — 이 요청으로는 아무것도 실행하지 않았고, 앞의 요청이 돌았는지는 알 수 없다',
    EVERY_HOST,
    () => grants?.declineAll(who) ?? 0,
    { approval: 'unasked' },
  )
}
