import { SentinelError } from './errors.js'

/**
 * 한꺼번에 다루는 명령의 수. 승인을 기다리는 것도 든다 — 설정이 아니라 상수다.
 *
 * 명령마다 새 연결이고 sshd 는 인증 전 연결이 10개면 다음 것부터 까닭 없이 끊기 시작한다(`MaxStartups` 기본값
 * `10:30:100`). 그보다 많이 받으면 분명한 거절 대신 원인 모를 연결 실패가 된다. 메모리도 여기서 묶인다 — 명령 하나가
 * 받는 동안 쥐는 출력은 `maxOutputBytes` 의 두 배까지라, 그 설정이 최대(10 MiB)여도 합이 200 MiB 다.
 */
export const MAX_COMMANDS_IN_FLIGHT = 10

/**
 * 열려 있거나 여는 중인 터널의 수. 쓰는 것이 사람이라 한 사람이 함께 쓰는 접속을 넉넉히 덮으면 된다. 터널은 승인 창이
 * 끝날 때까지 SSH 연결 하나와 로컬 포트 하나를 쥔다.
 */
export const MAX_TUNNELS = 8

export interface Slots {
  /**
   * 자리 하나를 잡고 놓는 함수를 준다. 없으면 `TOO_MANY_IN_FLIGHT` 를 던진다 — 줄을 세우지 않는다. 기다리게 하면
   * 모델은 멈춘 까닭을 모른다. 놓는 함수는 여러 번 불러도 한 번만 센다.
   */
  take(): () => void
}

/** `refusal` 은 모델이 읽는 문장이다 — 무엇이 찼고 어떻게 하면 비는지. 프로세스에 하나씩 만들어 나눠 쓴다. */
export function createSlots(max: number, refusal: string): Slots {
  const held = new Set<symbol>()
  return {
    take() {
      if (held.size >= max) throw new SentinelError('TOO_MANY_IN_FLIGHT', refusal)
      const slot = Symbol()
      held.add(slot)
      return () => void held.delete(slot)
    },
  }
}
